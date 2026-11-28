import { existsSync, readFileSync } from "node:fs";
import config from "../../common/config.js";
import { formatCsv, readCsv } from "../../common/csv.js";
import { logger } from "../../common/logger.js";
import { writeTextFile } from "../../common/write_file.js";
import { writeJsonFile } from "../../common/write_json.js";
import { readSymbolsExchange } from "../../symbols-exchange/fetch_symbols_exchange.js";
import { googleAnalystRecommendationSource } from "./google_analyst_recommendation.js";
import {
  analystRecommendationDir,
  scrapeAnalystRecommendation,
} from "./scrape_analyst_recommendation.js";
import { parsePercent, parsePriceTarget } from "./validate_analyst_recommendations.js";
import {
  isTipRanksQuotaError,
  tipranksAnalystRecommendationSource,
} from "./tipranks_analyst_recommendation.js";
import { yahooAnalystRecommendationSource } from "./yahoo_analyst_recommendation.js";

export const ANALYST_RECOMMENDATION_SOURCES = [
  googleAnalystRecommendationSource,
  yahooAnalystRecommendationSource,
  tipranksAnalystRecommendationSource,
];

function requestedSourceNames(argv = process.argv.slice(2)) {
  const flag = argv.find((arg) => arg.startsWith("--source="));
  if (flag) {
    return flag
      .slice("--source=".length)
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
  }
  const fromConfig = config.analyst_recommendations?.source;
  if (!fromConfig) return null;
  return Array.isArray(fromConfig) ? fromConfig : [String(fromConfig)];
}

export function skipExistingAnalystRecommendations(argv = process.argv.slice(2)) {
  const flag = argv.find(
    (arg) => arg === "--skip-existing" || arg.startsWith("--skip-existing="),
  );
  if (flag === "--skip-existing" || flag === "--skip-existing=true") return true;
  if (flag === "--skip-existing=false") return false;
  return Boolean(config.analyst_recommendations?.skip_existing);
}

export function selectAnalystRecommendationSources(
  sources = ANALYST_RECOMMENDATION_SOURCES,
  sourceNames = requestedSourceNames(),
) {
  if (!sourceNames?.length) return sources;
  const selected = sources.filter((source) => sourceNames.includes(source.name));
  const unknown = sourceNames.filter(
    (name) => !sources.some((source) => source.name === name),
  );
  if (unknown.length > 0) {
    throw new Error(`Unknown analyst recommendation source(s): ${unknown.join(", ")}`);
  }
  return selected;
}

const ALL_SYMBOLS_CSV_COLUMNS = ["date", "ticker", "analyst", "percent", "projected_price"];
const PER_DATE_AND_SYMBOL_CSV_COLUMNS = [
  "date",
  "symbol",
  "average_projected",
  "std_projected",
  "analyst_projections_count",
  "projections",
];
const PER_DATE_AND_SYMBOL_VALUE_COLUMNS = PER_DATE_AND_SYMBOL_CSV_COLUMNS.filter(
  (column) => column !== "date" && column !== "symbol",
);
const AGGREGATION_WINDOW_DAYS = 7;
const JOINT_ANALYST_RECOMMENDATION_DIR = "data/analyst_recomendation";

function isoDate(date) {
  const [month, day, year] = date.split("/");
  return `${year}-${month}-${day}`;
}

function addUtcDays(iso, days) {
  const date = new Date(`${iso}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function sampleStd(values) {
  const avg = mean(values);
  const variance =
    values.reduce((sum, value) => sum + (value - avg) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function roundStat(value) {
  return Number(value.toFixed(4));
}

export function escapeAnalystName(name) {
  return String(name ?? "")
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replaceAll('"', "''")
    .replaceAll(",", ";");
}

export function formatProjections(listings) {
  return listings
    .map(({ analyst, percent }) => `${escapeAnalystName(analyst)}:${percent}`)
    .join("|");
}

export function flattenAllSymbols(all) {
  const rows = [];
  for (const [ticker, listings] of Object.entries(all)) {
    for (const { date, analyst, projected, price_target } of listings) {
      rows.push({
        date: isoDate(date),
        ticker,
        analyst,
        percent: projected === null ? null : parsePercent(projected),
        projected_price: parsePriceTarget(price_target),
      });
    }
  }
  return rows.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.ticker.localeCompare(b.ticker) ||
      a.analyst.localeCompare(b.analyst),
  );
}

function numericRows(all) {
  const rows = Array.isArray(all) ? all : flattenAllSymbols(all);
  return rows.filter(({ percent }) => percent != null && percent !== "");
}

function aggregateListings(date, symbol, listings) {
  const percents = listings.map(({ percent }) => percent);
  return {
    date,
    symbol,
    average_projected: roundStat(mean(percents)),
    std_projected: percents.length >= 2 ? roundStat(sampleStd(percents)) : null,
    analyst_projections_count: percents.length,
    projections: formatProjections(listings),
  };
}

export function flattenAllSymbolsPerDateAndSymbol(all) {
  const groups = new Map();
  for (const { date, ticker, analyst, percent } of numericRows(all)) {
    const key = `${date}\0${ticker}`;
    if (!groups.has(key)) groups.set(key, { date, symbol: ticker, listings: [] });
    groups.get(key).listings.push({ analyst, percent });
  }
  return [...groups.values()].map(({ date, symbol, listings }) =>
    aggregateListings(date, symbol, listings),
  );
}

export function flattenAllSymbolsPerDateAndSymbol7dAggregationWindow(all) {
  const bySymbol = new Map();
  const dates = new Set();
  for (const { date, ticker, analyst, percent } of numericRows(all)) {
    dates.add(date);
    if (!bySymbol.has(ticker)) bySymbol.set(ticker, []);
    bySymbol.get(ticker).push({ date, analyst, percent });
  }
  const sortedDates = [...dates].sort();
  const symbols = [...bySymbol.keys()].sort();
  for (const listings of bySymbol.values()) {
    listings.sort(
      (a, b) => a.date.localeCompare(b.date) || a.analyst.localeCompare(b.analyst),
    );
  }
  const rows = [];
  for (const date of sortedDates) {
    const windowStart = addUtcDays(date, 1 - AGGREGATION_WINDOW_DAYS);
    for (const symbol of symbols) {
      const listings = bySymbol
        .get(symbol)
        .filter((listing) => listing.date >= windowStart && listing.date <= date)
        .map(({ analyst, percent }) => ({ analyst, percent }));
      if (listings.length === 0) continue;
      rows.push(aggregateListings(date, symbol, listings));
    }
  }
  return rows;
}

const csvRow = (row) =>
  Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v ?? ""]));

export const allSymbolsCsv = (all) =>
  formatCsv(ALL_SYMBOLS_CSV_COLUMNS, flattenAllSymbols(all).map(csvRow));

export const allSymbolsPerDateAndSymbolCsv = (all) =>
  formatCsv(
    PER_DATE_AND_SYMBOL_CSV_COLUMNS,
    flattenAllSymbolsPerDateAndSymbol(all).map(csvRow),
  );

export const allSymbolsPerDateAndSymbol7dAggregationWindowCsv = (all) =>
  formatCsv(
    PER_DATE_AND_SYMBOL_CSV_COLUMNS,
    flattenAllSymbolsPerDateAndSymbol7dAggregationWindow(all).map(csvRow),
  );

export function jointSourceNames(
  allBySource,
  sources = ANALYST_RECOMMENDATION_SOURCES,
) {
  const present = new Set(Object.keys(allBySource));
  return sources.map((source) => source.name).filter((name) => present.has(name));
}

export function jointPerDateAndSymbolCsvColumns(sourceNames) {
  return [
    "date",
    "symbol",
    ...sourceNames.flatMap((name) =>
      PER_DATE_AND_SYMBOL_VALUE_COLUMNS.map((column) => `${name}_${column}`),
    ),
  ];
}

export function joinPerDateAndSymbolBySource(sourceRowsByName, sourceNames) {
  const names = sourceNames ?? Object.keys(sourceRowsByName);
  const joint = new Map();
  for (const name of names) {
    for (const row of sourceRowsByName[name] ?? []) {
      const key = `${row.date}\0${row.symbol}`;
      if (!joint.has(key)) joint.set(key, { date: row.date, symbol: row.symbol });
      const joined = joint.get(key);
      for (const column of PER_DATE_AND_SYMBOL_VALUE_COLUMNS) {
        joined[`${name}_${column}`] = row[column];
      }
    }
  }
  return [...joint.values()].sort(
    (a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol),
  );
}

function sourceRowsByName(allBySource, sourceNames, flatten) {
  return Object.fromEntries(
    sourceNames.map((name) => [name, flatten(allBySource[name] ?? [])]),
  );
}

function jointPerDateAndSymbolCsv(allBySource, flatten, sources) {
  const sourceNames = jointSourceNames(allBySource, sources);
  return formatCsv(
    jointPerDateAndSymbolCsvColumns(sourceNames),
    joinPerDateAndSymbolBySource(
      sourceRowsByName(allBySource, sourceNames, flatten),
      sourceNames,
    ).map(csvRow),
  );
}

export const joinAllSymbolsPerDateAndSymbolCsv = (
  allBySource,
  sources = ANALYST_RECOMMENDATION_SOURCES,
) =>
  jointPerDateAndSymbolCsv(allBySource, flattenAllSymbolsPerDateAndSymbol, sources);

export const joinAllSymbolsPerDateAndSymbol7dAggregationWindowCsv = (
  allBySource,
  sources = ANALYST_RECOMMENDATION_SOURCES,
) =>
  jointPerDateAndSymbolCsv(
    allBySource,
    flattenAllSymbolsPerDateAndSymbol7dAggregationWindow,
    sources,
  );

export function getFortune500Symbols() {
  return readCsv("data/fortune_500/symbols.csv").map((row) => row.Symbol);
}

// LIMIT=10 allows 1 failure. More than 10% fails the source.
export function analystRecommendationSymbolLimit(
  env = process.env,
  configured = config.analyst_recommendations.limit,
) {
  const raw = env.LIMIT;
  if (raw == null || raw === "") return configured;
  if (!/^\d+$/.test(String(raw))) {
    throw new Error(`LIMIT must be a non-negative integer, got ${raw}`);
  }
  return Number(raw);
}

export function analystRecommendationFailureExceeded(failed, attempted) {
  return attempted > 0 && failed * 10 > attempted;
}

export async function writeAggregatedAnalystRecommendations(dir, all) {
  await writeJsonFile(`${dir}/all_symbols.json`, flattenAllSymbols(all));
  await writeTextFile(`${dir}/all_symbols.csv`, allSymbolsCsv(all));
  await writeTextFile(
    `${dir}/all_symbols_per_date_and_symbol.csv`,
    allSymbolsPerDateAndSymbolCsv(all),
  );
  await writeTextFile(
    `${dir}/all_symbols_per_date_and_symbol_7d_aggregation_window.csv`,
    allSymbolsPerDateAndSymbol7dAggregationWindowCsv(all),
  );
}

function readAnalystRecommendationsJson(source, symbols) {
  const dir = analystRecommendationDir(source);
  const all = {};
  for (const symbol of symbols) {
    const jsonFile = `${dir}/${symbol}.json`;
    if (!existsSync(jsonFile)) continue;
    all[symbol] = JSON.parse(readFileSync(jsonFile, "utf8"));
  }
  return all;
}

export async function writeJointAnalystRecommendations(
  sources = ANALYST_RECOMMENDATION_SOURCES,
) {
  const symbols = getFortune500Symbols();
  const allBySource = {};
  for (const source of sources) {
    const all = readAnalystRecommendationsJson(source, symbols);
    if (Object.keys(all).length === 0) continue;
    allBySource[source.name] = all;
    await writeAggregatedAnalystRecommendations(analystRecommendationDir(source), all);
  }
  const dir = JOINT_ANALYST_RECOMMENDATION_DIR;
  await writeTextFile(
    `${dir}/all_symbols_per_date_and_symbol.csv`,
    joinAllSymbolsPerDateAndSymbolCsv(allBySource, sources),
  );
  await writeTextFile(
    `${dir}/all_symbols_per_date_and_symbol_7d_aggregation_window.csv`,
    joinAllSymbolsPerDateAndSymbol7dAggregationWindowCsv(allBySource, sources),
  );
}

export async function scrapeAnalystRecommendationSource(
  source,
  { symbols, exchanges },
  { skipExisting = skipExistingAnalystRecommendations() } = {},
) {
  const dir = analystRecommendationDir(source);
  const all = {};
  let attempted = 0;
  let failed = 0;
  for (const symbol of symbols) {
    logger.addContext({ source: source.name, symbol });
    const jsonFile = `${dir}/${symbol}.json`;
    if (skipExisting && existsSync(jsonFile)) {
      logger.info({ message: "skip existing json", fileName: jsonFile });
      all[symbol] = JSON.parse(readFileSync(jsonFile, "utf8"));
      continue;
    }
    attempted += 1;
    try {
      const listings = await scrapeAnalystRecommendation(
        source,
        source.urlFor(symbol, exchanges[symbol]),
        { operationName: `${source.name}_${symbol}` },
        { fileName: `${dir}/${symbol}.html` },
      );
      await writeJsonFile(jsonFile, listings);
      all[symbol] = listings;
    } catch (error) {
      failed += 1;
      logger.error({ message: "error", error });
      if (isTipRanksQuotaError(error)) throw error;
    }
  }
  if (analystRecommendationFailureExceeded(failed, attempted)) {
    throw new Error(
      `${source.name} failed ${failed} of ${attempted} symbols, above 10%`,
    );
  }
  return all;
}

export async function scrapeAnalystRecommendations(
  sources = ANALYST_RECOMMENDATION_SOURCES,
  options = {},
) {
  const symbols = getFortune500Symbols().slice(0, analystRecommendationSymbolLimit());
  const exchanges = readSymbolsExchange();
  const all = {};
  for (const source of sources) {
    all[source.name] = await scrapeAnalystRecommendationSource(
      source,
      { symbols, exchanges },
      options,
    );
  }
  await writeJointAnalystRecommendations();
  return all;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.slice(2).includes("--join-only")) {
    await writeJointAnalystRecommendations(selectAnalystRecommendationSources());
  } else {
    await scrapeAnalystRecommendations(selectAnalystRecommendationSources(), {
      skipExisting: skipExistingAnalystRecommendations(),
    });
  }
}

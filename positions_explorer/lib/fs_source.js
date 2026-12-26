import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Base sources only. The combined books repeat these rows.
export const BASE_SOURCES = ["yahoo", "google", "tipranks"];

const repo = (p) => fileURLToPath(new URL(`../../${p}`, import.meta.url));

// One record per line (LF or CRLF), "..." quoting with "" escapes. NULL and "" both read as "".
// The leading comma keeps every match non-empty, so a leading empty field isn't skipped.
export function parseCsv(text) {
  const [header, ...lines] = text.trimEnd().split(/\r?\n/).map((line) =>
    [...`,${line}`.matchAll(/,(?:"((?:[^"]|"")*)"|([^,]*))/g)]
      .map(([, quoted, plain]) => (quoted === undefined ? plain : quoted.replaceAll('""', '"'))));
  return lines.map((cells) => Object.fromEntries(header.map((h, i) => [h, cells[i]])));
}

const num = (s) => (s === "" ? null : Number(s));
// timestamptz text in any offset -> the America/New_York day, like POSITIONS_SQL.
const nyDate = (ts) => (ts === "" ? null : new Date(ts).toLocaleDateString("en-CA", { timeZone: "America/New_York" }));
const byKey = (key) => (a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);

export async function fsSource({
  stateDir = repo("data/state"),
  quotesCsv = repo("data/yahoo_quotes/all_symbols_per_date_and_symbol.csv"),
  profile = process.env.PROFILE,
} = {}) {
  if (!profile) throw new Error("PROFILE is not set");
  const read = async (file) => parseCsv(await readFile(file, "utf8"));
  const [quotes, positions, signals] = await Promise.all([
    read(quotesCsv), read(join(stateDir, "positions.csv")), read(join(stateDir, "raw_signals.csv")),
  ]);
  const bars = Map.groupBy(quotes, (q) => q.symbol);
  const books = Map.groupBy(positions.filter((p) => p.profile === profile), (p) => p.symbol);
  const targets = Map.groupBy(
    signals.filter((s) => BASE_SOURCES.includes(s.source) && s.projected_price !== ""),
    (s) => s.ticker,
  );
  return {
    symbols: async () => [...books.keys()].sort(),
    rows: async (symbol) => ({
      bars: (bars.get(symbol) ?? []).map((q) => ({ bar_date: q.date, close: Number(q.close) })),
      positions: (books.get(symbol) ?? [])
        .map((p) => ({
          buy_date: nyDate(p.buy_date),
          price: Number(p.price),
          lots: num(p.lots),
          sell_date: nyDate(p.sell_date),
          sell_price: num(p.sell_price),
          sell_reason: p.sell_reason === "" ? null : p.sell_reason,
        }))
        .sort(byKey("buy_date")),
      signals: (targets.get(symbol) ?? [])
        .map((s) => ({ date: s.date, projected_price: Number(s.projected_price), source: s.source, analyst: s.analyst }))
        .sort(byKey("date")),
    }),
  };
}

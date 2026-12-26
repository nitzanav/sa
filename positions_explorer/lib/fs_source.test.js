import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASE_SOURCES, fsSource, parseCsv } from "./fs_source.js";

const SIGNALS_HEADER = "source,date,ticker,analyst,percent,projected_price,created_at,updated_at";
const POSITIONS_HEADER = "id,profile,alert_id,signal_date,symbol,open,lots,buy_date,price,sell_date,sell_price,sell_reason,peak_price";

test("BASE_SOURCES lists the three base sources", () => {
  expect(BASE_SOURCES).toEqual(["yahoo", "google", "tipranks"]);
});

describe("parseCsv", () => {
  test("the header turns into keys", () => {
    expect(parseCsv("a,b\n1,2\n3,4\n")).toEqual([{ a: "1", b: "2" }, { a: "3", b: "4" }]);
  });

  test("a quoted analyst with a comma stays one field", () => {
    const [row] = parseCsv(`${SIGNALS_HEADER}\ngoogle,2026-09-24,GIS,"Matthew Smith, CFA",11.2,40,t1,t2\n`);
    expect(row.analyst).toBe("Matthew Smith, CFA");
    expect(Object.keys(row)).toHaveLength(8);
    expect(row.projected_price).toBe("40");
  });

  test('"" inside quotes is an escaped quote', () => {
    expect(parseCsv('a\n"a ""b"""\n')).toEqual([{ a: 'a "b"' }]);
  });

  test("empty leading, middle, and trailing fields are empty strings", () => {
    expect(parseCsv("a,b,c\n,x,\n")).toEqual([{ a: "", b: "x", c: "" }]);
    expect(parseCsv("a,b,c\nx,,y\n")).toEqual([{ a: "x", b: "", c: "y" }]);
  });

  test("a trailing newline adds no row", () => {
    expect(parseCsv("a\n1\n")).toHaveLength(1);
    expect(parseCsv("a\n1")).toHaveLength(1);
  });

  test("CRLF gives the same rows as LF", () => {
    const crlf = parseCsv("date,symbol,close\r\n2026-11-04,AAPL,200\r\n");
    expect(crlf).toEqual(parseCsv("date,symbol,close\n2026-11-04,AAPL,200\n"));
    expect(Object.keys(crlf[0]).at(-1)).toBe("close");
  });
});

// Writes the three CSVs into a fresh temp dir and opens an fsSource on them.
async function sourceWith({ quotes, positions, signals }) {
  const dir = await mkdtemp(join(tmpdir(), "fs_source-"));
  const quotesCsv = join(dir, "quotes.csv");
  await writeFile(quotesCsv, quotes);
  await writeFile(join(dir, "positions.csv"), positions);
  await writeFile(join(dir, "raw_signals.csv"), signals);
  return fsSource({ stateDir: dir, quotesCsv, profile: "default" });
}

const sig = (source, date, ticker, analyst, projected) =>
  `${source},${date},${ticker},${analyst},10,${projected},t1,t2`;

test("fsSource.rows returns the dbSource shape", async () => {
  const source = await sourceWith({
    // The downloader writes CRLF.
    quotes: "date,symbol,open,high,low,close\r\n"
      + "2026-11-04,AAPL,1,2,0,200\r\n"
      + "2026-11-05,AAPL,1,2,0,205.5\r\n"
      + "2026-11-05,MSFT,1,2,0,400\r\n",
    positions: `${POSITIONS_HEADER}\n`
      // id order differs from buy_date order; the open position has empty sell fields.
      + "2,default,1,2026-11-05,AAPL,205,1,2026-11-10 16:00:00.123456+02,205,2026-11-10 16:00:00.123456+02,210,target,210\n"
      + "1,default,1,2026-11-04,AAPL,200,1,2026-11-06 00:03:00+02,200,,,,\n"
      + "3,default,1,2026-11-04,MSFT,400,1,2026-11-08 12:00:00+02,400,,,,\n"
      + "4,other,1,2026-11-04,NVDA,100,1,2026-11-08 12:00:00+02,100,,,,\n",
    signals: `${SIGNALS_HEADER}\n`
      + `${sig("google", "2026-11-06", "AAPL", '"Smith, CFA"', 250)}\n`
      + `${sig("tipranks", "2026-11-04", "AAPL", "Jane Doe", 240)}\n`
      + `${sig("yahoo", "2026-11-04", "AAPL", "Zed", 241)}\n`
      + `${sig("yahoo_and_tipranks", "2026-11-04", "AAPL", "Jane Doe", 240)}\n`
      + `${sig("yahoo_and_google", "2026-11-06", "AAPL", "Smith", 250)}\n`
      + `${sig("yahoo", "2026-11-05", "AAPL", "NoTarget", "")}\n`
      + `${sig("yahoo", "2026-11-05", "MSFT", "Other", 500)}\n`,
  });
  expect(await source.rows("AAPL")).toEqual({
    bars: [
      { bar_date: "2026-11-04", close: 200 },
      { bar_date: "2026-11-05", close: 205.5 },
    ],
    positions: [
      // 00:03 at +02 is still the previous evening in New York.
      { buy_date: "2026-11-05", price: 200, lots: 1, sell_date: null, sell_price: null, sell_reason: null },
      { buy_date: "2026-11-10", price: 205, lots: 1, sell_date: "2026-11-10", sell_price: 210, sell_reason: "target" },
    ],
    signals: [
      { date: "2026-11-04", projected_price: 240, source: "tipranks", analyst: "Jane Doe" },
      { date: "2026-11-04", projected_price: 241, source: "yahoo", analyst: "Zed" },
      { date: "2026-11-06", projected_price: 250, source: "google", analyst: "Smith, CFA" },
    ],
  });
});

test("fsSource.symbols returns the distinct position symbols, sorted", async () => {
  const source = await sourceWith({
    quotes: "date,symbol,open,high,low,close\n",
    positions: `${POSITIONS_HEADER}\n`
      + "1,default,1,2026-11-04,MSFT,1,1,2026-11-06 12:00:00+02,1,,,,\n"
      + "2,default,1,2026-11-04,AAPL,1,1,2026-11-06 12:00:00+02,1,,,,\n"
      + "3,default,1,2026-11-04,AAPL,1,1,2026-11-07 12:00:00+02,1,,,,\n"
      + "4,other,1,2026-11-04,NVDA,1,1,2026-11-06 12:00:00+02,1,,,,\n",
    signals: `${SIGNALS_HEADER}\n`,
  });
  expect(await source.symbols()).toEqual(["AAPL", "MSFT"]);
});

test("fsSource.rows for an unknown symbol is empty", async () => {
  const source = await sourceWith({
    quotes: "date,symbol,open,high,low,close\n",
    positions: `${POSITIONS_HEADER}\n`,
    signals: `${SIGNALS_HEADER}\n`,
  });
  expect(await source.rows("ZZZZ")).toEqual({ bars: [], positions: [], signals: [] });
});

test("fsSource.symbols omits another profile's symbols", async () => {
  const source = await sourceWith({
    quotes: "date,symbol,open,high,low,close\n",
    positions: `${POSITIONS_HEADER}\n`
      + "1,default,1,2026-11-04,AAPL,1,1,2026-11-06 12:00:00+02,1,,,,\n"
      + "2,other,1,2026-11-04,NVDA,1,1,2026-11-06 12:00:00+02,1,,,,\n",
    signals: `${SIGNALS_HEADER}\n`,
  });
  expect(await source.symbols()).toEqual(["AAPL"]);
});

test("a header-only positions.csv has no symbols", async () => {
  const source = await sourceWith({
    quotes: "date,symbol,open,high,low,close\n2026-11-04,AAPL,1,2,0,200\n",
    positions: `${POSITIONS_HEADER}\n`,
    signals: `${SIGNALS_HEADER}\n`,
  });
  expect(await source.symbols()).toEqual([]);
});

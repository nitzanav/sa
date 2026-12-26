import { dateTicks, daySummary, nearestHoverDay, priceTicks, renderSvg, scale, summaryLines, thinDateTicks } from "./svg.js";

const SIZE = { width: 400, height: 200 };
const close = [
  { x: "2026-11-04", y: 200 },
  { x: "2026-11-05", y: 205 },
  { x: "2026-11-06", y: 210 },
];
const none = { buys: [], sells: [], targets: [] };

// [[x, y], ...] from every points="..." attribute on elements matching tagAndClass.
function pointsOf(svg, tagAndClass) {
  return [...svg.matchAll(new RegExp(`<${tagAndClass}[^>]* points="([^"]+)"`, "g"))]
    .flatMap((m) => m[1].split(" ").map((p) => p.split(",").map(Number)));
}

// [[cx, cy], ...] for every circle of this class.
function circlesOf(svg, cls) {
  return [...svg.matchAll(new RegExp(`<circle class="${cls}" cx="([^"]+)" cy="([^"]+)"`, "g"))]
    .map((m) => [Number(m[1]), Number(m[2])]);
}

function expectInside([x, y]) {
  expect(x).toBeGreaterThanOrEqual(0);
  expect(x).toBeLessThanOrEqual(SIZE.width);
  expect(y).toBeGreaterThanOrEqual(0);
  expect(y).toBeLessThanOrEqual(SIZE.height);
}

test("the close polyline has one point per bar, inside the plot", () => {
  const xy = pointsOf(renderSvg({ ...none, close }, SIZE), "polyline");
  expect(xy).toHaveLength(3);
  xy.forEach(expectInside);
  expect(xy[0][0]).toBeLessThan(xy[2][0]);
  expect(xy[0][1]).toBeGreaterThan(xy[2][1]);
});

test("a single bar does not produce NaN", () => {
  const xy = pointsOf(renderSvg({ ...none, close: [close[0]] }, SIZE), "polyline");
  expect(xy).toHaveLength(1);
  expect(xy[0].every(Number.isFinite)).toBe(true);
  expectInside(xy[0]);
});

test("no bars give the empty-state text", () => {
  expect(renderSvg({ ...none, close: [] }, SIZE)).toBe(
    '<text class="empty" x="200" y="100" text-anchor="middle">No bars</text>',
  );
});

test("one circle per buy and per sell, inside the plot", () => {
  const svg = renderSvg({
    ...none,
    close,
    buys: [{ x: "2026-11-04", y: 200 }, { x: "2026-11-06", y: 210 }],
    sells: [{ x: "2026-11-07", y: 190 }],
  }, SIZE);
  const buys = circlesOf(svg, "buy");
  const sells = circlesOf(svg, "sell");
  expect(buys).toHaveLength(2);
  expect(sells).toHaveLength(1);
  [...buys, ...sells, ...pointsOf(svg, "polyline")].forEach(expectInside);
});

test("markers are ignored when there are no bars", () => {
  const svg = renderSvg({ ...none, close: [], buys: [{ x: "2026-11-04", y: 200 }] }, SIZE);
  expect(svg).not.toContain("<circle");
});

test("one triangle per target, classed by source", () => {
  const targets = [
    { x: "2026-11-04", y: 220, source: "yahoo", analyst: "A" },
    { x: "2026-11-05", y: 230, source: "google", analyst: "B" },
    { x: "2026-11-05", y: 240, source: "tipranks", analyst: "C" },
  ];
  const svg = renderSvg({ ...none, close, targets }, SIZE);
  for (const source of ["yahoo", "google", "tipranks"]) {
    expect(pointsOf(svg, `polygon class="target source-${source}"`)).toHaveLength(3);
  }
  expect(svg.match(/<polygon /g)).toHaveLength(3);
});

test("a target above every close still lands inside the plot", () => {
  const targets = [{ x: "2026-11-05", y: 400, source: "yahoo", analyst: "A" }];
  const svg = renderSvg({ ...none, close, targets }, SIZE);
  const triangle = pointsOf(svg, "polygon");
  expect(triangle).toHaveLength(3);
  [...triangle, ...pointsOf(svg, "polyline")].forEach(expectInside);
});

test("the chart draws price and date axis titles and tick labels", () => {
  const svg = renderSvg({ ...none, close }, SIZE);
  expect(svg).toContain("Price (USD)");
  expect(svg).toContain("Date (New York)");
  expect(svg).toContain("Nov 4");
  expect(svg).toMatch(/class="tick"/);
});

test("price ticks are round numbers covering the range", () => {
  expect(priceTicks(198, 212)).toEqual([200, 205, 210]);
});

test("thinDateTicks drops labels that would overlap", () => {
  const long = [];
  for (let d = new Date("2024-01-02"); d <= new Date("2026-11-02"); d.setUTCDate(d.getUTCDate() + 7)) {
    long.push({ x: d.toISOString().slice(0, 10), y: 100 });
  }
  const ticks = dateTicks(long);
  const at = scale(long, 400, 200);
  const thin = thinDateTicks(ticks, at, 64);
  expect(thin[0]).toBe(ticks[0]);
  expect(thin.at(-1)).toBe(ticks.at(-1));
  expect(thin.length).toBeLessThan(ticks.length);
});

test("a long close series uses quarterly date ticks", () => {
  const long = [];
  for (let d = new Date("2024-01-02"); d <= new Date("2026-11-02"); d.setUTCDate(d.getUTCDate() + 7)) {
    long.push({ x: d.toISOString().slice(0, 10), y: 100 });
  }
  const ticks = dateTicks(long);
  expect(ticks[0]).toBe(long[0].x);
  expect(ticks.at(-1)).toBe(long.at(-1).x);
  expect(ticks.some((t) => t.startsWith("2025-01") || t.startsWith("2025-04"))).toBe(true);
});

test("hover prefers a nearby marker day", () => {
  const series = {
    close: [
      { x: "2026-11-04", y: 200 },
      { x: "2026-11-05", y: 205 },
      { x: "2026-11-06", y: 210 },
    ],
    buys: [{ x: "2026-11-05", y: 205, lots: 12 }],
    sells: [],
    targets: [],
  };
  const svg = renderSvg(series, SIZE);
  const buyX = circlesOf(svg, "buy")[0][0];
  expect(nearestHoverDay(series, buyX + 4, SIZE.width, SIZE.height)).toBe("2026-11-05");
});

test("the day summary includes close, change, lots, and targets", () => {
  const series = {
    close,
    buys: [{ x: "2026-11-05", y: 205, lots: 12 }],
    sells: [],
    targets: [{ x: "2026-11-05", y: 230, source: "yahoo", analyst: "Jane Doe" }],
  };
  expect(daySummary(series, "2026-11-05").changePct).toBeCloseTo(2.5);
  expect(summaryLines(series, "2026-11-05")).toEqual([
    "2026-11-05",
    "Close $205.00  +2.5% from previous close",
    "Buy 12 lots at $205.00",
    "yahoo target · Jane Doe · $230.00 · +12.2% vs close",
  ]);
});

test("a target on a non-trading day uses the previous close", () => {
  const series = {
    close,
    buys: [],
    sells: [],
    targets: [{ x: "2026-11-07", y: 240, source: "google", analyst: "Ann" }],
  };
  expect(summaryLines(series, "2026-11-07")[1]).toBe(
    "No session this day. Previous close $210.00 on 2026-11-06",
  );
});

const MARGIN = { top: 20, right: 16, bottom: 52, left: 64 };
const R = 5;
const SNAP_PX = 12;

const fmt = (n) => n.toFixed(1);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function linear(lo, hi, from, to) {
  return (v) => (hi === lo ? (from + to) / 2 : from + ((v - lo) / (hi - lo)) * (to - from));
}

function plotBox(width, height) {
  return {
    left: MARGIN.left,
    right: width - MARGIN.right,
    top: MARGIN.top,
    bottom: height - MARGIN.bottom,
  };
}

function allPoints({ close, buys, sells, targets }) {
  return [...close, ...buys, ...sells, ...targets];
}

// Returns p => [px, py] that fits every point inside the plot, inset by R so
// markers at the edge stay inside the viewBox.
export function scale(points, width, height) {
  const box = plotBox(width, height);
  const xs = points.map((p) => Date.parse(p.x));
  const ys = points.map((p) => p.y);
  const sx = linear(Math.min(...xs), Math.max(...xs), box.left + R, box.right - R);
  const sy = linear(Math.min(...ys), Math.max(...ys), box.bottom - R, box.top + R);
  return (p) => [sx(Date.parse(p.x)), sy(p.y)];
}

function niceStep(span, target) {
  const raw = span / target;
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  const err = raw / mag;
  const nice = err <= 1 ? 1 : err <= 2 ? 2 : err <= 5 ? 5 : 10;
  return nice * mag;
}

export function priceTicks(lo, hi) {
  if (lo === hi) return [lo];
  const step = niceStep(hi - lo, 5);
  const start = Math.ceil((lo - step * 1e-9) / step) * step;
  const ticks = [];
  for (let v = start; v <= hi + step * 1e-9; v += step) ticks.push(Number(v.toPrecision(12)));
  return ticks;
}

function daysBetween(a, b) {
  return (Date.parse(b) - Date.parse(a)) / 86400000;
}

function formatDateTick(iso, spanDays) {
  const [y, m, d] = iso.split("-").map(Number);
  if (spanDays > 40) return `${MONTHS[m - 1]} ${y}`;
  return `${MONTHS[m - 1]} ${d}`;
}

// Dates drawn on the x axis. Quarterly for long ranges, monthly, then a few bars.
export function dateTicks(close) {
  if (close.length === 0) return [];
  const first = close[0].x;
  const last = close.at(-1).x;
  const span = daysBetween(first, last);
  const picked = [];
  if (span > 180) {
    let seen = "";
    for (const p of close) {
      const month = Number(p.x.slice(5, 7));
      const key = p.x.slice(0, 7);
      if ([1, 4, 7, 10].includes(month) && key !== seen) {
        picked.push(p.x);
        seen = key;
      }
    }
  } else if (span > 40) {
    let seen = "";
    for (const p of close) {
      const key = p.x.slice(0, 7);
      if (key !== seen) {
        picked.push(p.x);
        seen = key;
      }
    }
  } else {
    const step = Math.max(1, Math.ceil(close.length / 6));
    for (let i = 0; i < close.length; i += step) picked.push(close[i].x);
  }
  if (picked[0] !== first) picked.unshift(first);
  if (picked.at(-1) !== last) picked.push(last);
  return picked;
}

// Drop labels that would sit closer than minPx. Always keep the first and last.
export function thinDateTicks(ticks, at, minPx = 64) {
  if (ticks.length <= 2) return ticks;
  const kept = [ticks[0]];
  for (const day of ticks.slice(1, -1)) {
    const x = at({ x: day, y: 0 })[0];
    const prev = at({ x: kept.at(-1), y: 0 })[0];
    if (x - prev >= minPx) kept.push(day);
  }
  const last = ticks.at(-1);
  const lastX = at({ x: last, y: 0 })[0];
  while (kept.length > 1 && lastX - at({ x: kept.at(-1), y: 0 })[0] < minPx) kept.pop();
  if (kept.at(-1) !== last) kept.push(last);
  return kept;
}

export function hoverDays(series) {
  const days = new Set();
  for (const p of allPoints(series)) days.add(p.x);
  return [...days].sort();
}

function markerDays(series) {
  const days = new Set();
  for (const p of [...series.buys, ...series.sells, ...series.targets]) days.add(p.x);
  return days;
}

// Nearest hover day to a viewBox x. A nearby marker day wins over a plain close.
export function nearestHoverDay(series, xPx, width, height) {
  const days = hoverDays(series);
  if (days.length === 0) return null;
  const at = scale(allPoints(series), width, height);
  const dist = (day) => Math.abs(at({ x: day, y: 0 })[0] - xPx);
  let best = days[0];
  for (const day of days) if (dist(day) < dist(best)) best = day;
  const marks = markerDays(series);
  let mark = null;
  for (const day of days) {
    if (!marks.has(day)) continue;
    if (dist(day) <= SNAP_PX && (mark == null || dist(day) < dist(mark))) mark = day;
  }
  return mark ?? best;
}

function previousClose(close, date) {
  let prev = null;
  for (const p of close) {
    if (p.x > date) break;
    if (p.x === date) return { bar: p, prev };
    prev = p;
  }
  return { bar: null, prev };
}

export function daySummary(series, date) {
  const { bar, prev } = previousClose(series.close, date);
  const close = bar ? bar.y : prev ? prev.y : null;
  const base = bar ? prev : prev;
  const changePct = close != null && base && base.y
    ? ((close - base.y) / base.y) * 100
    : null;
  return {
    date,
    close,
    closeDate: bar ? bar.x : prev ? prev.x : null,
    traded: Boolean(bar),
    changePct: bar ? changePct : null,
    buys: series.buys.filter((p) => p.x === date),
    sells: series.sells.filter((p) => p.x === date),
    targets: series.targets.filter((p) => p.x === date),
  };
}

function money(n) {
  return `$${Number(n).toFixed(2)}`;
}

function pct(n) {
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(1)}%`;
}

// Plain-text lines for the day panel. chart.js inserts them with textContent.
export function summaryLines(series, date) {
  const s = daySummary(series, date);
  const lines = [s.date];
  if (s.close == null) {
    lines.push("No close on or before this day");
  } else if (s.traded) {
    const change = s.changePct == null ? "" : `  ${pct(s.changePct)} from previous close`;
    lines.push(`Close ${money(s.close)}${change}`);
  } else {
    lines.push(`No session this day. Previous close ${money(s.close)} on ${s.closeDate}`);
  }
  for (const b of s.buys) {
    const lots = b.lots == null ? "" : `${b.lots} lot${b.lots === 1 ? "" : "s"} at `;
    lines.push(`Buy ${lots}${money(b.y)}`);
  }
  for (const sell of s.sells) {
    const lots = sell.lots == null ? "" : `${sell.lots} lot${sell.lots === 1 ? "" : "s"} at `;
    const reason = sell.reason ? ` (${sell.reason})` : "";
    lines.push(`Sell ${lots}${money(sell.y)}${reason}`);
  }
  for (const t of s.targets) {
    const who = t.analyst ? ` · ${t.analyst}` : "";
    const vs = s.close ? ` · ${pct(((t.y - s.close) / s.close) * 100)} vs close` : "";
    lines.push(`${t.source} target${who} · ${money(t.y)}${vs}`);
  }
  return lines;
}

function escapeXml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function axes(series, width, height, at) {
  const box = plotBox(width, height);
  const ys = allPoints(series).map((p) => p.y);
  const yTicks = priceTicks(Math.min(...ys), Math.max(...ys));
  const span = daysBetween(series.close[0].x, series.close.at(-1).x);
  const xTicks = thinDateTicks(dateTicks(series.close), at);
  const gridY = yTicks.map((v) => {
    const y = at({ x: series.close[0].x, y: v })[1];
    return `<line class="grid" x1="${fmt(box.left)}" y1="${fmt(y)}" x2="${fmt(box.right)}" y2="${fmt(y)}"/>`
      + `<text class="tick" x="${fmt(box.left - 6)}" y="${fmt(y + 3)}" text-anchor="end">${escapeXml(v)}</text>`;
  }).join("");
  const gridX = xTicks.map((day) => {
    const x = at({ x: day, y: ys[0] })[0];
    return `<line class="grid" x1="${fmt(x)}" y1="${fmt(box.top)}" x2="${fmt(x)}" y2="${fmt(box.bottom)}"/>`
      + `<text class="tick" x="${fmt(x)}" y="${fmt(box.bottom + 16)}" text-anchor="middle">${escapeXml(formatDateTick(day, span))}</text>`;
  }).join("");
  const yTitleX = 14;
  const yTitleY = (box.top + box.bottom) / 2;
  return `${gridY}${gridX}`
    + `<line class="axis" x1="${fmt(box.left)}" y1="${fmt(box.top)}" x2="${fmt(box.left)}" y2="${fmt(box.bottom)}"/>`
    + `<line class="axis" x1="${fmt(box.left)}" y1="${fmt(box.bottom)}" x2="${fmt(box.right)}" y2="${fmt(box.bottom)}"/>`
    + `<text class="axis-title" x="${yTitleX}" y="${fmt(yTitleY)}" text-anchor="middle" transform="rotate(-90 ${yTitleX} ${fmt(yTitleY)})">Price (USD)</text>`
    + `<text class="axis-title" x="${fmt((box.left + box.right) / 2)}" y="${fmt(height - 8)}" text-anchor="middle">Date (New York)</text>`;
}

function guide(series, date, width, height, at) {
  const box = plotBox(width, height);
  const x = at({ x: date, y: 0 })[0];
  return `<line class="guide" x1="${fmt(x)}" y1="${fmt(box.top)}" x2="${fmt(x)}" y2="${fmt(box.bottom)}"/>`;
}

// Inner markup for <svg viewBox="0 0 width height">.
export function renderSvg(series, { width, height }, hoverDate) {
  const { close, buys, sells, targets } = series;
  if (close.length === 0) {
    return `<text class="empty" x="${width / 2}" y="${height / 2}" text-anchor="middle">No bars</text>`;
  }
  const at = scale(allPoints(series), width, height);
  const line = close.map((p) => at(p).map(fmt).join(",")).join(" ");
  const circles = (cls, points) =>
    points
      .map((p) => {
        const [cx, cy] = at(p).map(fmt);
        return `<circle class="${cls}" cx="${cx}" cy="${cy}" r="${R}"/>`;
      })
      .join("");
  const triangles = targets
    .map((t) => {
      const [x, y] = at(t);
      const points = [[x, y - R], [x - R, y + R], [x + R, y + R]];
      return `<polygon class="target source-${t.source}" points="${points.map((p) => p.map(fmt).join(",")).join(" ")}"/>`;
    })
    .join("");
  const hover = hoverDate && hoverDays(series).includes(hoverDate)
    ? guide(series, hoverDate, width, height, at)
    : "";
  return `${axes(series, width, height, at)}${triangles}<polyline class="close" points="${line}"/>${circles("buy", buys)}${circles("sell", sells)}${hover}`;
}

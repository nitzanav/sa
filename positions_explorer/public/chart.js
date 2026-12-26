import { nearestHoverDay, renderSvg, summaryLines } from "./svg.js";

const svg = document.getElementById("chart");
const select = document.getElementById("symbol");
const summary = document.getElementById("summary");
const { width, height } = svg.viewBox.baseVal;

async function getJson(url) {
  const res = await fetch(url);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
}

// Set by data.js in the static build. Undefined when served by server.js.
const bundled = window.SERIES;

let series = { close: [], buys: [], sells: [], targets: [] };
let hoverDate = null;
let pinned = false;

function showSummary(date) {
  summary.replaceChildren();
  if (!date) return;
  for (const line of summaryLines(series, date)) {
    const row = document.createElement("div");
    row.textContent = line;
    summary.append(row);
  }
  if (pinned) {
    const note = document.createElement("div");
    note.className = "pin";
    note.textContent = "Pinned. Click the chart again to follow.";
    summary.append(note);
  }
}

function drawChart() {
  svg.innerHTML = renderSvg(series, { width, height }, hoverDate);
  showSummary(hoverDate);
}

function latestDay() {
  return series.close.at(-1)?.x ?? null;
}

function viewX(event) {
  const pt = svg.createSVGPoint();
  pt.x = event.clientX;
  pt.y = event.clientY;
  return pt.matrixTransform(svg.getScreenCTM().inverse()).x;
}

function dayAt(event) {
  if (series.close.length === 0) return null;
  return nearestHoverDay(series, viewX(event), width, height);
}

function setPinned(next) {
  pinned = next;
  svg.classList.toggle("pinned", pinned);
}

async function draw(symbol) {
  series = !symbol ? { close: [], buys: [], sells: [], targets: [] }
    : bundled ? bundled[symbol]
    : await getJson(`/api/chart?symbol=${encodeURIComponent(symbol)}`);
  setPinned(false);
  hoverDate = latestDay();
  drawChart();
}

svg.addEventListener("mousemove", (event) => {
  if (pinned) return;
  const date = dayAt(event);
  if (date && date !== hoverDate) {
    hoverDate = date;
    drawChart();
  }
});

// A click freezes the day so the summary can be selected. Clicking that same
// day again lets the guide follow the pointer.
svg.addEventListener("click", (event) => {
  const date = dayAt(event);
  if (!date) return;
  if (pinned && date === hoverDate) setPinned(false);
  else {
    setPinned(true);
    hoverDate = date;
  }
  drawChart();
});

svg.addEventListener("mouseleave", () => {
  if (pinned) return;
  hoverDate = latestDay();
  drawChart();
});

const symbols = bundled ? Object.keys(bundled) : await getJson("/api/symbols");
select.replaceChildren(...symbols.map((s) => new Option(s, s)));
const wanted = new URLSearchParams(location.search).get("symbol");
select.value = symbols.includes(wanted) ? wanted : (symbols[0] ?? "");
select.addEventListener("change", () => draw(select.value));
draw(select.value);

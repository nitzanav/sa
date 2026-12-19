import { renderSvg } from "./svg.js";

const svg = document.getElementById("chart");
const select = document.getElementById("symbol");
const { width, height } = svg.viewBox.baseVal;

async function getJson(url) {
  const res = await fetch(url);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
}

// Set by data.js in the static build. Undefined when served by server.js.
const bundled = window.SERIES;

async function draw(symbol) {
  const series = !symbol ? { close: [] }
    : bundled ? bundled[symbol]
    : await getJson(`/api/chart?symbol=${encodeURIComponent(symbol)}`);
  svg.innerHTML = renderSvg(series, { width, height });
}

const symbols = bundled ? Object.keys(bundled) : await getJson("/api/symbols");
select.replaceChildren(...symbols.map((s) => new Option(s, s)));
const wanted = new URLSearchParams(location.search).get("symbol");
select.value = symbols.includes(wanted) ? wanted : (symbols[0] ?? "");
select.addEventListener("change", () => draw(select.value));
draw(select.value);

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSeries } from "./lib/series.js";
import { sourceFromEnv } from "./server.js";

const TAG = '<script type="module" src="/chart.js"></script>';
const IMPORT = /^import\s+[\s\S]*?from\s+["'][^"']+["'];\n/gm;
const read = (file) => readFile(new URL(file, import.meta.url), "utf8");

export async function buildStatic(source, outDir) {
  const series = {};
  for (const symbol of await source.symbols()) series[symbol] = buildSeries(await source.rows(symbol));
  const [html, svg, chart] = await Promise.all(["public/index.html", "public/svg.js", "public/chart.js"].map(read));
  const chartBody = chart.replace(IMPORT, "");
  if (!html.includes(TAG) || chartBody === chart) throw new Error("public/ changed; update build_static.js");
  const scripts = `<script src="./data.js"></script>\n  <script type="module">\n${svg}\n${chartBody}</script>`;
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, "data.js"), `window.SERIES = ${JSON.stringify(series)};\n`);
  await writeFile(join(outDir, "index.html"), html.replace(TAG, () => scripts));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const outDir = process.argv[2];
  await buildStatic(await sourceFromEnv(), outDir);
  console.log(join(outDir, "index.html"));
}

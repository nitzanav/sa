import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { buildStatic } from "./build_static.js";
import { buildSeries } from "./lib/series.js";
import { fixtureSource } from "./server.js";

const fixture = JSON.parse(await readFile(new URL("./lib/fixture.json", import.meta.url)));
const outDir = await mkdtemp(join(tmpdir(), "static-"));
await buildStatic(fixtureSource(fixture), outDir);
const html = await readFile(join(outDir, "index.html"), "utf8");

test("data.js defines window.SERIES with sorted symbols and buildSeries output", async () => {
  const ctx = { window: {} };
  vm.runInNewContext(await readFile(join(outDir, "data.js"), "utf8"), ctx);
  const symbols = Object.keys(fixture).sort();
  expect(Object.keys(ctx.window.SERIES)).toEqual(symbols);
  for (const s of symbols) expect(ctx.window.SERIES[s]).toEqual(buildSeries(fixture[s]));
});

test("index.html loads data.js before the inline module and inlines svg.js", () => {
  expect(html.indexOf('<script src="./data.js"></script>')).toBeGreaterThan(-1);
  expect(html.indexOf('<script src="./data.js"></script>')).toBeLessThan(html.indexOf('<script type="module">'));
  expect(html).toContain("export function renderSvg");
  expect(html).not.toContain('src="/chart.js"');
  expect(html).not.toContain('from "./svg.js"');
});

test("the inline module parses", () => {
  const start = html.indexOf('<script type="module">') + '<script type="module">'.length;
  const text = html.slice(start, html.indexOf("</script>", start));
  expect(() => new vm.SourceTextModule(text)).not.toThrow();
});

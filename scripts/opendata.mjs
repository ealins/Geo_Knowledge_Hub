// Weekly import of programmes from official open registers. Currently: Australia (CRICOS).
// Output: data/programmes-opendata.json, read by radar.mjs. On any failure the previous file is kept.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchText, robotsAllows } from "./net.mjs";
import { toProgrammes } from "./opendata-lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cfg = JSON.parse(await readFile(path.join(ROOT, "config", "opendata.json"), "utf8")).cricos;
const OUT = path.join(ROOT, "data", "programmes-opendata.json");
const PAGE = 500;

async function search(params) {
  const rows = [];
  for (let offset = 0; offset < 5000; offset += PAGE) {
    const url = `${cfg.api}?${new URLSearchParams({ resource_id: cfg.resource_id, limit: PAGE, offset, ...params })}`;
    if (!(await robotsAllows(url))) throw new Error("robots.txt disallows " + url);
    const body = JSON.parse(await fetchText(url));
    if (!body.success) throw new Error("CRICOS API reported failure");
    rows.push(...body.result.records);
    if (body.result.records.length < PAGE) return rows;
  }
  throw new Error("CRICOS query returned more rows than expected");
}

const current = { Expired: "No" };
const rows = await search({ filters: JSON.stringify({ ...current, "Field of Education 1 Narrow Field": cfg.field }) });
for (const q of cfg.queries) rows.push(...(await search({ q, filters: JSON.stringify(current) })));
const items = toProgrammes(rows, cfg);
if (!items.length) throw new Error("No programmes found; keeping the previous file");

const prev = await readFile(OUT, "utf8").then(JSON.parse).catch(() => null);
if (prev && JSON.stringify(prev.items) === JSON.stringify(items)) console.log(`opendata: ${items.length} programmes, unchanged`);
else {
  await mkdir(path.dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify({ generated_at: new Date().toISOString(), source: "CRICOS, Australian Government", licence: "CC BY 2.5 AU", count: items.length, items }, null, 2) + "\n");
  console.log(`opendata: wrote ${items.length} programmes`);
}

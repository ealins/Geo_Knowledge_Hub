import test from "node:test";
import assert from "node:assert/strict";
import { isFakeSoftware } from "./fake-software.mjs";
const gh = (url, summary) => ({ source: "github-lidar", url, summary });
test("flags download-lure repos named after a product", () => {
  assert.ok(isFakeSoftware(gh("https://github.com/x/dji-terra", "3d-modeling, dji-terra-desktop, dji-terra-portable, 172 stars")));
  assert.ok(isFakeSoftware(gh("https://github.com/x/agisoft-metashape", "agisoft-metashape-2026, agisoft-metashape-demo, 158 stars")));
});
test("keeps ordinary repos", () => {
  assert.ok(!isFakeSoftware(gh("https://github.com/geopython/pycsw", "csw, geospatial, ogc, 242 stars")));
  assert.ok(!isFakeSoftware(gh("https://github.com/x/potree", "potree-demo, lidar, 4000 stars")));
  assert.ok(!isFakeSoftware(gh("https://github.com/x/nothing", null)));
});
test("only looks at GitHub sources", () => {
  assert.ok(!isFakeSoftware({ source: "zenodo-geo-software", url: "https://zenodo.org/records/1", summary: "1-demo, 1-portable" }));
});

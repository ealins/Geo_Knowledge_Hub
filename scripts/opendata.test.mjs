import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { toProgrammes, duration, tuition } from "./opendata-lib.mjs";
import { dedupe } from "./dedupe.mjs";

const cfg = JSON.parse(readFileSync(new URL("../config/opendata.json", import.meta.url))).cricos;
// Real rows from the CRICOS register (CC BY 2.5 AU), one per course level.
const rows = JSON.parse(readFileSync(new URL("./fixtures/cricos.json", import.meta.url)));

test("keeps degree-level courses and drops vocational ones", () => {
  const items = toProgrammes(rows, cfg);
  assert.ok(items.length > 0);
  assert.ok(!items.some((i) => /^(Certificate|Diploma|Advanced Diploma|Associate Degree)\b/.test(i.title)));
  const m = items.find((i) => i.title === "Master of Geospatial Intelligence");
  assert.deepEqual(m.facts, { degree: "Master", language: "English", duration: "2 years", tuition: "AUD 98,272 total (international)" });
  assert.match(m.url, /CourseDetails\.aspx\?CourseCode=/);
});

test("drops expired, other-field and repeated courses", () => {
  const base = { ...rows.find((r) => r["Course Name"] === "Master of Geospatial Intelligence") };
  const other = { ...base, "Field of Education 1 Narrow Field": "0403 - Building", "Course Name": "Bachelor of Quantity Surveying" };
  assert.equal(toProgrammes([{ ...base, Expired: "Yes" }, other], cfg).length, 0);
  assert.equal(toProgrammes([base, { ...base, "CRICOS Course Code": "999999Z" }], cfg).length, 1);
});

test("leaves unknown duration and fee empty", () => {
  assert.equal(duration(26), "26 weeks");
  assert.equal(duration(""), "");
  assert.equal(tuition("$0.00"), "");
  assert.equal(tuition(null), "");
});

test("same course name at two universities stays twice; a crawled twin takes the facts", () => {
  const reg = (id, location) => ({ id, kind: "course", register: true, title: "Master of Geospatial Science", location, facts: { degree: "Master" } });
  assert.equal(dedupe([reg("a", "University A, AU"), reg("b", "University B, AU")]).length, 2);
  assert.equal(dedupe([reg("a", "University A, AU"), { ...reg("h", "University A, AU"), title: "Master of Geospatial Science (Honours)" }]).length, 2);
  const page = { id: "c", kind: "course", title: "Master of Geospatial Science", location: "The University A, AU" };
  const out = dedupe([reg("a", "University A, AU"), page]);
  assert.deepEqual(out.map((i) => i.id), ["c"]);
  assert.deepEqual(out[0].facts, { degree: "Master" });
});

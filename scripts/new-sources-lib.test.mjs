import test from "node:test";
import assert from "node:assert/strict";
import { pickVarbi, parseCrossref, mergeFresh } from "./new-sources-lib.mjs";
import { findDeadline } from "./deadline.mjs";

const strong = (s) => ["remote sensing", "GIS", "geoinformatics", "Earth observation"].filter((t) => s.includes(t));
test("Varbi keeps a title match or two terms in the text", () => {
  const items = [
    { title: "Postdoc in Earth observation", link: "a", full: "x" },
    { title: "Researcher", link: "b", full: "work on remote sensing and GIS" },
    { title: "Administrator", link: "c", full: "GIS is a merit" },
    { title: "HR officer", link: "d", full: "payroll" },
  ];
  const got = pickVarbi(items, strong, "Stockholm, Sweden");
  assert.deepEqual(got.map((r) => r.link), ["a", "b"]);
  assert.equal(got[0].location, "Stockholm, Sweden");
  assert.match(got[1].summary, /^remote sensing, GIS\./);
});
test("Crossref uses the registration date, a lower-case DOI link, and skips notices", () => {
  const body = JSON.stringify({ message: { items: [
    { DOI: "10.1016/J.X.1", title: ["Change detection &amp; mapping"], created: { "date-time": "2026-12-29T20:07:01Z" }, published: { "date-parts": [[2027, 2]] }, "is-referenced-by-count": 3, "container-title": ["ISPRS Journal"] },
    { DOI: "10.1016/j.x.2", title: ["Editorial Board"], created: { "date-time": "2026-12-29T20:07:01Z" } },
    { DOI: "10.1007/j.x.3", title: ["IAG Newsletter"], created: { "date-time": "2026-12-29T20:07:01Z" } },
  ] } });
  const got = parseCrossref(body, "photogrammetry");
  assert.equal(got.length, 1);
  assert.equal(got[0].link, "https://doi.org/10.1016/j.x.1");
  assert.equal(got[0].title, "Change detection & mapping");
  assert.match(got[0].date, /^2026-12-29/);
});
test("a backup source never replaces a richer entry", () => {
  const b = (s) => s === "crossref-x";
  const prev = new Map([["1", { id: "1", source: "openalex-y", impact: 70, first_seen: "old" }]]);
  const m = mergeFresh([{ id: "1", source: "crossref-x", impact: 40 }, { id: "2", source: "crossref-x", impact: 40 }, { id: "2", source: "openalex-y", impact: 60 }], prev, b, "now");
  assert.deepEqual([m.get("1").impact, m.get("1").first_seen, m.get("1").last_seen], [70, "old", "now"]);
  assert.equal(m.get("2").impact, 60);
});
test("Varbi closing date is read from the advert", () => {
  const now = new Date("2026-12-30T00:00:00Z");
  assert.match(findDeadline("<td>Last application date</td><td>15.Jan.2027 11:59 PM CET</td>", now), /^2027-01-15/);
});

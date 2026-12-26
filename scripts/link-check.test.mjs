import test from "node:test";
import assert from "node:assert/strict";
import { checkLinks, isCheckable, isPaused } from "./link-check.mjs";

const now = Date.parse("2026-12-26T12:00:00Z");
const u = (n) => `https://www.adzuna.de/details/${n}?utm_medium=api`;
const run = (urls, statuses, cache = {}, extra = {}) =>
  checkLinks(urls, cache, { now, limit: 10, allowed: async () => true, fetchStatus: async (x) => statuses[x], ...extra });

test("only 404 and 410 mark an advert dead", async () => {
  const { cache, stats } = await run([u(1), u(2), u(3), u(4)], { [u(1)]: 404, [u(2)]: 410, [u(3)]: 200, [u(4)]: 500 });
  assert.equal(cache[u(1)].dead, true);
  assert.equal(cache[u(2)].dead, true);
  assert.equal(cache[u(3)].dead, false);
  assert.equal(cache[u(4)].dead, false);
  assert.deepEqual([stats.checked, stats.dead, stats.unclear], [3, 2, 1]);
});

test("a refusing country site is left alone, the others are still checked", async () => {
  const fr = "https://www.adzuna.fr/details/9";
  const { cache, stats } = await run([u(1), u(2), fr], { [u(1)]: 403, [u(2)]: 404, [fr]: 404 });
  assert.equal(cache[u(1)].dead, false);
  assert.equal(cache[u(2)], undefined);
  assert.equal(cache[fr].dead, true);
  assert.match(stats.stopped, /HTTP 403/);
});

test("nothing is requested when robots rules do not allow it", async () => {
  let asked = 0;
  await run([u(1)], {}, {}, { allowed: async () => false, fetchStatus: async () => ++asked });
  assert.equal(asked, 0);
});

test("tracked click-through links are never requested", () => {
  assert.equal(isCheckable("https://www.adzuna.de/land/ad/5987544790?se=x"), false);
  assert.equal(isCheckable("https://www.adzuna.co.uk/jobs/land/ad/5993722045"), false);
  assert.equal(isCheckable(u(5)), true);
  assert.equal(isCheckable("https://www.adzuna.co.uk/jobs/details/5993722045"), true);
});

test("recently checked adverts wait, unchecked ones go first, the limit holds", async () => {
  const recent = { [u(1)]: { dead: false, at: "2026-12-26T00:00:00Z" }, [u(2)]: { dead: false, at: "2026-12-01T00:00:00Z" } };
  const seen = [];
  await run([u(1), u(2), u(3)], {}, recent, { limit: 1, fetchStatus: async (x) => (seen.push(x), 200) });
  assert.deepEqual(seen, [u(3)]);
});

test("a paused source is retried after a day", () => {
  assert.equal(isPaused({ consecutive_failures: 5, last_checked: "2026-12-26T00:00:00Z" }, 5, now), true);
  assert.equal(isPaused({ consecutive_failures: 5, last_checked: "2026-11-23T00:00:00Z" }, 5, now), false);
  assert.equal(isPaused({ consecutive_failures: 2, last_checked: "2026-12-26T00:00:00Z" }, 5, now), false);
});

import test from "node:test";
import assert from "node:assert/strict";
import { isResting, isFreshEnough } from "./pause.mjs";

const now = new Date("2026-12-29T12:00:00Z");
const ago = (h) => new Date(now.getTime() - h * 36e5).toISOString();

test("a source below the failure limit is fetched", () => {
  assert.equal(isResting({ consecutive_failures: 4, last_checked: ago(1) }, now), false);
  assert.equal(isResting(undefined, now), false);
});
test("a source at the limit rests for a day, then is tried again", () => {
  assert.equal(isResting({ consecutive_failures: 5, last_checked: ago(3) }, now), true);
  assert.equal(isResting({ consecutive_failures: 5, last_checked: ago(25) }, now), false);
  assert.equal(isResting({ consecutive_failures: 6, last_checked: ago(2) }, now), true);
});
test("every_hours skips only a recent success", () => {
  const src = { every_hours: 12 };
  assert.equal(isFreshEnough(src, { state: "ok", last_success: ago(5) }, now), true);
  assert.equal(isFreshEnough(src, { state: "ok", last_success: ago(12) }, now), false);
  assert.equal(isFreshEnough(src, { state: "error", last_success: ago(5) }, now), false);
  assert.equal(isFreshEnough({}, { state: "ok", last_success: ago(1) }, now), false);
});

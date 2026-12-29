// When to fetch a source again. Pure functions, tested in pause.test.mjs.
const HOUR = 36e5;
const since = (iso, now) => (iso ? now.getTime() - Date.parse(iso) : Infinity);

// A source that failed maxFailures times in a row rests, then gets one try a day.
// A success resets the counter; another failure starts the next 24 h rest.
export function isResting(prev, now, maxFailures = 5, restHours = 24) {
  if ((prev?.consecutive_failures ?? 0) < maxFailures) return false;
  return since(prev.last_checked, now) < restHours * HOUR;
}

// every_hours on a source limits how often it is fetched after a success (metered APIs).
// Ten minutes of slack, so an hourly schedule that starts early does not skip a slot.
export function isFreshEnough(src, prev, now) {
  if (!src.every_hours || prev?.state !== "ok") return false;
  return since(prev.last_success, now) < src.every_hours * HOUR - 6e5;
}

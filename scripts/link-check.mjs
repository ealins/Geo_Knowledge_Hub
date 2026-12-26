// Finds adverts that have been taken down, so they can be dropped from the feed.
// Only a plain "not found" or "gone" counts; anything unclear keeps the advert.

export const LINK_RECHECK_MS = 3 * 864e5;
const KEEP_MS = 45 * 864e5;

// Adzuna's /land/ links are tracked click-throughs, so only its advert pages are requested.
export const isCheckable = (url) => /^https:\/\/www\.adzuna\.[a-z.]+\/(?:jobs\/)?details\/\d+/.test(url);

export async function checkLinks(urls, cache, { now, limit, fetchStatus, allowed }) {
  const out = Object.fromEntries(Object.entries(cache).filter(([, v]) => now - Date.parse(v.at) < KEEP_MS));
  const due = urls
    .filter((u) => isCheckable(u) && !out[u]?.dead && (!out[u] || now - Date.parse(out[u].at) >= LINK_RECHECK_MS))
    .sort((a, b) => (out[a]?.at ?? "").localeCompare(out[b]?.at ?? ""))
    .slice(0, limit);
  const stats = { checked: 0, dead: 0, unclear: 0, stopped: null };
  const refused = new Set(); // country sites to leave alone for the rest of this run
  // An attempt is noted even when it tells nothing, so one stubborn advert cannot head the queue for ever.
  const note = (url, dead) => { out[url] = { dead, at: new Date(now).toISOString() }; };
  const refuse = (host, why) => { refused.add(host); stats.stopped = [stats.stopped, `${host}: ${why}`].filter(Boolean).join("; "); };
  for (const url of due) {
    const { host } = new URL(url);
    if (refused.has(host)) continue;
    let status;
    try {
      if (!(await allowed(url))) { refuse(host, "robots.txt does not allow it or could not be read"); continue; }
      status = await fetchStatus(url);
    } catch { stats.unclear++; note(url, false); continue; }
    if (status === 403 || status === 429) { refuse(host, `HTTP ${status}`); note(url, false); continue; }
    const dead = status === 404 || status === 410;
    note(url, dead);
    if (!dead && !(status >= 200 && status < 300)) { stats.unclear++; continue; }
    stats.checked++;
    if (dead) stats.dead++;
  }
  return { cache: out, stats };
}

// A paused source is tried again once a day, so a passing outage does not switch it off for good.
export const isPaused = (prev, maxFailures, now, retryMs = 864e5) =>
  (prev?.consecutive_failures ?? 0) >= maxFailures && now - Date.parse(prev.last_checked ?? 0) < retryMs;

// Fake "free download" repos for paid or well-known software are a common malware lure. They give themselves
// away with topics built from their own name: agisoft-metashape-portable, agisoft-metashape-2026, ...
const LURE = /^(20\d\d|portable|demo|desktop|pc|pro|crack(ed)?|free|download|full|latest|activated)$/;
export function isFakeSoftware(it) {
  if (!String(it.source || "").startsWith("github-")) return false;
  const name = String(it.url || "").split("/").pop().toLowerCase();
  if (!name) return false;
  const topics = String(it.summary || "").toLowerCase().split(/,\s*/);
  return topics.filter((t) => t.startsWith(name + "-") && LURE.test(t.slice(name.length + 1))).length >= 2;
}

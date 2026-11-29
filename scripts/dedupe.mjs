// The same position, programme or event often arrives from several sources (a university
// page and a job board). Keep one: the entry with a closing date, else the first.
const normTitle = (s) => s.toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 70);
// Brackets matter in register names: "Bachelor of Surveying (Honours)" is its own course.
const fullTitle = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const normOrg = (s = "") => s.toLowerCase().replace(/,\s*[a-z]{2}\s*$/, "").replace(/\([^)]*\)/g, " ").replace(/^\s*the\s+/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const KINDS = new Set(["job", "event", "course"]);

export function dedupe(items) {
  // Register entries (items carrying facts) share course names across universities, so they
  // are matched on title and institution. A crawled page for the same programme takes the facts.
  const titleOrg = (it) => `${fullTitle(it.title)}|${normOrg(it.location || "")}`;
  const crawled = new Map(items.filter((i) => i.kind === "course" && !i.register).map((i) => [titleOrg(i), i]));
  const rest = items.filter((it) => {
    const twin = it.register && crawled.get(titleOrg(it));
    if (twin) twin.facts = it.facts;
    return !twin;
  });
  const keyOf = (it) => `${it.kind}|${it.register ? titleOrg(it) : normTitle(it.title)}`;
  const best = new Map();
  for (const it of rest) {
    if (!KINDS.has(it.kind)) continue;
    const cur = best.get(keyOf(it));
    if (!cur || (!cur.deadline && it.deadline)) best.set(keyOf(it), it);
  }
  return rest.filter((it) => !KINDS.has(it.kind) || best.get(keyOf(it)) === it);
}

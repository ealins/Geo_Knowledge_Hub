// Parsers for Varbi (Nordic university vacancies, RSS) and Crossref (journal articles, JSON).
// Pure functions, tested in new-sources-lib.test.mjs.

// The feed carries every vacancy with its full text, so the field is judged there: one strong
// term in the title, or two different ones in the text (a lone "GIS" in a skills list is not enough).
// strong(text) returns the matching terms.
export function pickVarbi(items, strong, place = "") {
  const out = [];
  for (const it of items) {
    const terms = [...new Set([...strong(it.title), ...strong(it.full || "")])];
    if (!strong(it.title).length && terms.length < 2) continue;
    out.push({ title: it.title, link: it.link, date: it.date, summary: `${terms.slice(0, 5).join(", ")}. ${it.full || ""}`.slice(0, 400), location: place });
  }
  return out;
}

// Issue dates can lie months ahead, so the date is when the DOI was registered.
const NOT_ARTICLE = /^(editorial( board)?|corrigendum|erratum|correction( to)?|retraction|publisher['’]s note|iag newsletter|announcement|reviewers?|cover|table of contents)\b/i;
export function parseCrossref(body, tag = "") {
  return (JSON.parse(body).message?.items || [])
    .map((w) => ({
      title: (w.title?.[0] || "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim(),
      link: w.DOI ? `https://doi.org/${w.DOI.toLowerCase()}` : "",
      date: w.created?.["date-time"] || "",
      cited: w["is-referenced-by-count"] ?? 0,
      venue: (w["container-title"]?.[0] || "").replace(/&amp;/g, "&"),
      summary: tag,
    }))
    .filter((r) => r.title && r.link && !NOT_ARTICLE.test(r.title));
}

// Crossref is a backup: it knows no citation impact, so it never replaces an entry another
// paper source already supplied; it only confirms that entry is current.
export function mergeFresh(fresh, prevById, isBackup, nowIso) {
  const merged = new Map();
  const ordered = [...fresh.filter((i) => !isBackup(i.source)), ...fresh.filter((i) => isBackup(i.source))];
  for (const it of ordered) {
    if (merged.has(it.id)) continue;
    const p = prevById.get(it.id);
    const base = p && isBackup(it.source) && !isBackup(p.source) ? p : it;
    merged.set(it.id, { ...base, first_seen: p?.first_seen ?? nowIso, last_seen: nowIso });
  }
  return merged;
}

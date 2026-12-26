// Geo Radar: fetch enabled sources, keep items that match the domain terms,
// merge with the previous feed, and drop anything not seen within RETAIN_DAYS.
// No dependencies (Node 20+). Run: node scripts/radar.mjs

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { findDeadline, datesIn } from "./deadline.mjs";
import { isFakeSoftware } from "./fake-software.mjs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getEnabledSources } from "./source-config.mjs";
import { UA, fetchText, fetchStatus, robotsAllows } from "./net.mjs";
import { dedupe } from "./dedupe.mjs";
import { parseAcademicPositions, parseAcademicTransfer, parseJobbnorge } from "./job-boards.mjs";
import { checkLinks, isCheckable, isPaused } from "./link-check.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = path.join(ROOT, "data");
const RETAIN_DAYS = Number(process.env.RETAIN_DAYS ?? 45);
const MAX_FAILURES = Number(process.env.MAX_FAILURES ?? 5);
const SOURCES_FILE = process.env.SOURCES_FILE ?? path.join(ROOT, "config", "sources.json");
const now = new Date();
const nowIso = now.toISOString();

const readJson = async (file, fallback) => {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
};

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = (terms) =>
  new RegExp(`(?<!\\p{L})(?:${terms.map(escapeRe).join("|")})(?!\\p{L})`, "iu");

const domain = await readJson(path.join(ROOT, "config", "domain.json"), null);
if (!domain) throw new Error("config/domain.json is missing or invalid");
const sourcesCfg = await readJson(SOURCES_FILE, { sources: [] });
const previous = await readJson(path.join(DATA_DIR, "feed.json"), { items: [] });
const statusPrev = await readJson(path.join(DATA_DIR, "status.json"), {});
// Adverts already opened and found off-topic, so they are not fetched again.
const checkedPrev = await readJson(path.join(DATA_DIR, "checked.json"), {});
const checkedOut = Object.fromEntries(Object.entries(checkedPrev).filter(([, d]) => Date.now() - Date.parse(d?.at ?? 0) < 30 * 864e5));

const domainTerms = domain.terms.map((t) => ({ term: t, re: wordRe([t]) }));
const excludeRe = domain.exclude?.length ? wordRe(domain.exclude) : null;
const kindRes = Object.entries(domain.kinds).map(([kind, words]) => [kind, wordRe(words)]);

// ---------- text helpers ----------
const decode = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");

const clean = (s = "") =>
  decode(decode(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")))
    .replace(/&nbsp;|\u00a0/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  return m ? clean(m[1]) : "";
};

const parseDate = (s) => {
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

// ---------- fetching ----------
// Render a JavaScript-built page with a headless browser (only for sources
// marked "render": true, and only after robots.txt allowed the fetch).
let browserPromise = null;
async function renderPage(url) {
  const { chromium } = await import("playwright");
  // On GitHub runners Google Chrome is preinstalled, so no browser download is needed; fall back to Playwright's own build.
  browserPromise ??= chromium.launch({ channel: "chrome" }).catch(() => chromium.launch());
  const page = await (await browserPromise).newPage({ userAgent: UA });
  try {
    const res = await page.goto(url, { waitUntil: "networkidle", timeout: 45_000 });
    if (res && !res.ok()) throw new Error(`HTTP ${res.status()}`);
    return await page.content();
  } finally {
    await page.close();
  }
}

// ---------- parsing ----------
function parseFeed(xml) {
  const blocks = xml.match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) || [];
  return blocks.map((b) => {
    const alt = b.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
    return {
      title: tag(b, "title"),
      link: alt ? alt[1] : tag(b, "link"),
      date:
        tag(b, "pubDate") || tag(b, "published") || tag(b, "updated") || tag(b, "dc:date"),
      summary: (
        tag(b, "description") || tag(b, "summary") || tag(b, "content")
      ).slice(0, 400),
    };
  });
}

// OpenAlex works API (open scholarly index). Concepts go into the summary so
// the domain filter can match papers whose titles omit the field's keywords.
function parseOpenAlex(body) {
  const data = JSON.parse(body);
  return (data.results || []).map((w) => ({
    title: w.display_name || w.title || "",
    link: w.doi || w.id || "",
    date: w.publication_date || "",
    cited: w.cited_by_count ?? 0,
    fwci: w.fwci ?? null,
    top10: Boolean(w.citation_normalized_percentile?.is_in_top_10_percent),
    venue: w.primary_location?.source?.display_name || "",
    summary: [
      ...(w.keywords || []).map((k) => k.display_name),
      ...(w.concepts || []).slice(0, 8).map((c) => c.display_name),
    ].join(", ").slice(0, 400),
  }));
}


// ---------- datasets, tools and funding (documented public APIs) ----------
function parseZenodo(body) {
  return (JSON.parse(body).hits?.hits || []).map((h) => {
    const m = h.metadata || {};
    return { title: clean(m.title || ""), link: h.links?.self_html || h.links?.html || "", date: m.publication_date || h.created || "",
      summary: clean([...(m.keywords || []), m.description || ""].join(". ")).slice(0, 300), location: m.resource_type?.title || "" };
  });
}
function parseGithub(body) {
  return (JSON.parse(body).items || []).map((x) => ({ title: `${x.full_name}${x.description ? ": " + clean(x.description) : ""}`.slice(0, 160), link: x.html_url, date: x.pushed_at || "",
    summary: [...(x.topics || []).slice(0, 8), `${x.stargazers_count} stars`].join(", "), location: x.language || "" }));
}
function parseHf(body) {
  return (JSON.parse(body) || []).filter((d) => (d.downloads ?? 0) >= 200).map((d) => ({ title: d.id, link: `https://huggingface.co/datasets/${d.id}`, date: d.lastModified || d.createdAt || "",
    summary: [...(d.tags || []).filter((t) => !t.includes(":")).slice(0, 8), `${d.downloads} downloads`].join(", ") }));
}
// EU Funding and Tenders portal search (POST with a JSON query part). Open and forthcoming calls only.
async function fetchSedia(url) {
  const form = new FormData();
  form.append("query", new Blob([JSON.stringify({ bool: { must: [{ terms: { type: ["1", "2", "8"] } }, { terms: { status: ["31094501", "31094502"] } }] } })], { type: "application/json" }));
  form.append("languages", new Blob([JSON.stringify(["en"])], { type: "application/json" }));
  const res = await fetch(url, { method: "POST", body: form, headers: { "user-agent": UA }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}
function parseSedia(body) {
  const first = (v) => (Array.isArray(v) ? v[0] : v) || "";
  return (JSON.parse(body).results || []).map((x) => {
    const m = x.metadata || {}, id = first(m.identifier) || first(m.callIdentifier);
    return { title: clean(first(m.title) || x.summary || ""), link: id ? `https://ec.europa.eu/info/funding-tenders/opportunities/portal/screen/opportunities/topic-details/${encodeURIComponent(id)}` : "",
      date: first(m.startDate) || "", deadline: first(m.deadlineDate) || "", summary: clean(first(m.descriptionByte) || first(m.description) || x.content || "").slice(0, 300) };
  }).filter((x) => x.title && x.link);
}

// German Federal Employment Agency job search API (public, documented on bund.dev).
function parseArbeitsagentur(body) {
  const data = JSON.parse(body);
  return (data.stellenangebote || []).map((j) => ({
    title: `${j.titel || j.beruf || ""}${j.arbeitgeber ? " – " + j.arbeitgeber : ""}`,
    link: `https://www.arbeitsagentur.de/jobsuche/jobdetail/${encodeURIComponent(j.refnr)}`,
    date: j.aktuelleVeroeffentlichungsdatum || j.modifikationsTimestamp || "",
    summary: [j.beruf, j.titel].filter(Boolean).join(", "),
    location: j.arbeitsort?.ort || "",
  }));
}

// JobTech (Arbetsförmedlingen, Sweden): open public API, no key. Adverts carry a real application deadline.
function parseJobtech(body) {
  const data = JSON.parse(body);
  return (data.hits || []).filter((j) => j.webpage_url && !j.removed).map((j) => ({
    title: `${j.headline || ""}${j.employer?.name ? " – " + j.employer.name : ""}`,
    link: j.webpage_url,
    date: j.publication_date || "",
    deadline: j.application_deadline || "",
    summary: `${j.occupation?.label || ""}. ${(j.description?.text || "").replace(/\s+/g, " ").slice(0, 400)}`,
    location: [j.workplace_address?.municipality || j.workplace_address?.region, "Sweden"].filter(Boolean).join(", "),
  }));
}

// Reed (UK job board): free Jobseeker API, key in REED_API_KEY (basic auth user name). Dates are dd/mm/yyyy.
const ukDate = (d) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(d || ""); return m ? `${m[3]}-${m[2]}-${m[1]}T23:59:59Z` : ""; };
function parseReed(body) {
  const data = JSON.parse(body);
  return (data.results || []).filter((j) => j.jobUrl).map((j) => ({
    title: `${j.jobTitle || ""}${j.employerName ? " – " + j.employerName : ""}`,
    link: j.jobUrl,
    date: ukDate(j.date).replace("23:59:59", "00:00:00"),
    deadline: ukDate(j.expirationDate),
    summary: (j.jobDescription || "").replace(/\s+/g, " ").slice(0, 400),
    location: [j.locationName, "United Kingdom"].filter(Boolean).join(", "),
  }));
}

// ISPRS calendar (one page per year): a table of dates, event names, website and
// place for every ISPRS, co-sponsored and related event, all within the field.
const MON3 = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
function parseDateRange(s) {
  const utc = (y, m, d) => new Date(Date.UTC(+y, MON3[m.toLowerCase().slice(0, 3)], +d)).toISOString();
  let m = s.match(/(\d{1,2})\s+([A-Za-z]{3})\w*\s*[-–]\s*(\d{1,2})\s+([A-Za-z]{3})\w*\s+(\d{4})/);
  if (m) return { start: utc(m[5], m[2], m[1]), end: utc(m[5], m[4], m[3]) };
  m = s.match(/(\d{1,2})\s*[-–]\s*(\d{1,2})\s+([A-Za-z]{3})\w*\s+(\d{4})/);
  if (m) return { start: utc(m[4], m[3], m[1]), end: utc(m[4], m[3], m[2]) };
  m = s.match(/(\d{1,2})\s+([A-Za-z]{3})\w*\s+(\d{4})/);
  if (m) return { start: utc(m[3], m[2], m[1]), end: utc(m[3], m[2], m[1]) };
  return null;
}
function parseIsprsCalendar(html, source) {
  const out = [];
  for (const row of html.split(/<tr class=['"]/).slice(1)) {
    const cells = row.split(/<td\b/i).slice(1);
    if (cells.length < 3) continue;
    const when = parseDateRange(clean(cells[0]));
    const nameCell = cells[1];
    const title = nameCell.replace(/^[^>]*>/, "").replace(/<img[^>]*>/gi, "").split(/<br\s*\/?>/i).map(clean).find(Boolean) || "";
    const site = nameCell.match(/href=['"]\s*(https?:[^'"\s]+)/i)?.[1];
    if (!when || !title || !site) continue;
    const sub = clean((nameCell.match(/<p>([\s\S]*?)<\/p>/i) || [])[1] || "");
    const place = clean(cells[2].replace(/^[^>]*>/, " "));
    out.push({ title: sub && !title.includes(sub) ? `${title}: ${sub}`.slice(0, 160) : title, link: site, date: when.start, starts: when.start, ends: when.end, summary: sub, deadline: "", location: place });
  }
  return out;
}

// jobs.ac.uk search results: each result shows employer, location and closing
// date ("24 Nov"). The search term is added to the summary so the domain filter
// accepts what the site already matched on its full text.
function parseJobsAc(html, source) {
  const out = [];
  for (const block of html.split(/<div class="j-search-result__result/).slice(1)) {
    const a = block.match(/<a href="(\/job\/[^"]+)">\s*([^<]+?)\s*<\/a>/);
    if (!a) continue;
    const employer = pick(block, /j-search-result__employer">\s*<b>([^<]+)</);
    const location = pick(block, /<div>Location:\s*([^<]+)</);
    const closes = block.match(/date--blue\s*">([^<]+)</)?.[1]?.trim() || "";
    out.push({
      title: clean(a[2]),
      link: new URL(a[1], "https://www.jobs.ac.uk").href,
      date: "",
      summary: `${clean(employer)}. ${source.tag || ""}`,
      deadline: datesIn(closes, now)[0] || "",
      location: clean(location),
    });
  }
  return out;
}
// EURAXESS (EU research jobs portal): server-rendered search results. Each result
// has an h3 link to /jobs/{id}, then labelled fields including "Application Deadline".
function parseEuraxess(html) {
  const out = [];
  const re = /<a[^>]+href="(?:https:\/\/euraxess\.ec\.europa\.eu)?(\/jobs\/\d+)"[^>]*>([\s\S]*?)<\/a>/g;
  const hits = [...html.matchAll(re)].filter((m) => clean(m[2].replace(/<[^>]+>/g, " ")).length > 12);
  const seen = new Set();
  hits.forEach((m, i) => {
    if (seen.has(m[1])) return; seen.add(m[1]);
    const block = html.slice(m.index, hits[i + 1]?.index ?? m.index + 6000).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const dl = block.match(/Application Deadline:?\s*([^()]{6,40})/i)?.[1] || "";
    const loc = block.match(/Work Locations?:?\s*(.{3,80}?)(?:Research Field|Researcher Profile|Funding|Application Deadline|$)/i)?.[1] || "";
    const posted = block.match(/Posted on:?\s*(\d{1,2} \w+ \d{4})/i)?.[1] || "";
    out.push({
      title: clean(m[2].replace(/<[^>]+>/g, " ")),
      link: "https://euraxess.ec.europa.eu" + m[1],
      date: posted ? new Date(posted + " UTC").toISOString() : "",
      summary: clean(block.slice(0, 300)),
      deadline: datesIn(dl, now)[0] || "",
      location: clean(loc).replace(/^Number of offers:?\s*\d+,?\s*/i, "").slice(0, 80),
    });
  });
  return out;
}
const pick = (s, re) => s.match(re)?.[1] ?? "";

// Keyword search on a job board is loose, and an advert may mention "GIS" only in
// a list of desirable skills. Open each new advert once and keep it only if the
// field shows in its title or in the opening of the description. Verdicts are
// cached in checked.json (30 days), so each advert is fetched once.
const VERIFY_V = 2;
const WEAK = new Set(["mapping", "satellite", "Copernicus", "spatial data", "Earth system", "digital twin", "3D reconstruction", "BIM", "IFC", "UAV"]);
const strongTerms = domainTerms.filter((d) => !WEAK.has(d.term));
const hasStrong = (s) => strongTerms.filter((d) => d.re.test(s));
let verifyBudget = 120;
// Listed adverts not opened this run: they are still on the page, so what is already in the feed stays.
const deferred = new Set();
// max: the most new adverts one call may open, for sites that ask for a long pause between requests.
async function verifyAdverts(raws, max = Infinity) {
  const keep = [];
  const todo = [];
  for (const r of raws) {
    const c = checkedOut[r.link];
    if (hasStrong(r.title).length) keep.push(r);
    else if (c?.v === VERIFY_V) { if (c.ok) keep.push({ ...r, summary: `${r.summary} ${c.terms}` }); }
    else if (todo.length < max && verifyBudget-- > 0) todo.push(r);
    else deferred.add(r.link);
  }
  for (let n = 0; n < todo.length; n += 6) {
    await Promise.all(todo.slice(n, n + 6).map(async (r) => {
      try {
        if (!(await robotsAllows(r.link))) { deferred.add(r.link); return; }
        const text = clean((await fetchText(r.link)).replace(/<(script|style|nav|footer|header)[\s\S]*?<\/\1>/gi, " "));
        const at = Math.max(0, text.indexOf(r.title));
        const terms = hasStrong(text.slice(at, at + 1500)).map((d) => d.term);
        checkedOut[r.link] = { v: VERIFY_V, ok: terms.length > 0, terms: terms.join(", "), at: nowIso };
        if (terms.length) keep.push({ ...r, summary: `${r.summary} ${terms.join(", ")}` });
      } catch { deferred.add(r.link); /* try again next run */ }
    }));
  }
  return keep;
}

// A single page that is itself the item (e.g. one degree programme). Title and
// description come from the page; the closing date is read from its text.
function parsePage(html, source, url) {
  const title = clean(pick(html, /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) || pick(html, /<h1[^>]*>([\s\S]*?)<\/h1>/i) || pick(html, /<title[^>]*>([\s\S]*?)<\/title>/i));
  const desc = clean(pick(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)/i) || pick(html, /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)/i));
  return [{ title: source.title || title, link: url, date: "", summary: `${desc} ${source.tag || ""}`.trim(), deadline: findDeadline(html, now) || "", location: source.location || "" }];
}

// schema.org JSON-LD embedded in pages: JobPosting, Event, Course, etc.
// Gives clean titles, dates, deadlines and locations instead of link text.
const LD_TYPES = new Set(["JobPosting", "Event", "EducationEvent", "Course", "EducationalOccupationalProgram", "ScholarlyArticle", "NewsArticle"]);
function parseJsonLd(html, source) {
  const out = [];
  const blocks = html.match(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    if (node["@graph"]) visit(node["@graph"]);
    if (node.itemListElement) visit(node.itemListElement.map((e) => e.item || e));
    const types = [].concat(node["@type"] || []);
    if (!types.some((t) => LD_TYPES.has(t))) return;
    const title = clean(String(node.title || node.name || node.headline || ""));
    let link = node.url || node["@id"] || "";
    try { link = new URL(link, source.url).href; } catch { link = ""; }
    const loc = node.jobLocation || node.location;
    const place = [].concat(loc || [])[0];
    out.push({
      title,
      link,
      date: node.datePosted || node.startDate || node.datePublished || "",
      summary: clean(String(node.description || "")).slice(0, 400),
      deadline: node.validThrough || node.applicationDeadline || node.endDate || "",
      location: clean(String(place?.address?.addressLocality || place?.name || place?.address?.addressCountry || "")),
    });
  };
  for (const b of blocks) {
    try { visit(JSON.parse(b.replace(/^<script[^>]*>|<\/script>$/gi, ""))); } catch { /* malformed block */ }
  }
  return out.filter((r) => r.title && r.link);
}

function parseHtml(html, source) {
  const out = [];
  const seen = new Set();
  const re = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const include = source.include ? new RegExp(source.include, "i") : null;
  let m;
  while ((m = re.exec(html))) {
    const text = clean(m[2]);
    if (text.length < 12 || text.length > 300) continue;
    let href;
    try {
      href = new URL(m[1], source.url).href;
    } catch {
      continue;
    }
    if (include && !include.test(`${href} ${text}`)) continue;
    if (seen.has(href)) continue;
    seen.add(href);
    out.push({ title: text, link: href, date: "", summary: "" });
  }
  return out;
}

// ---------- filtering ----------
// Paper impact: top venue, citations so far, field-weighted citation impact and
// OpenAlex's top-10% flag. Only papers scoring at least paper_min_impact are kept.
const venueRes = (domain.top_venues ?? []).map((v) => new RegExp(v, "i"));
const minImpact = domain.paper_min_impact ?? 25;
function paperImpact(raw) {
  const topVenue = venueRes.some((re) => re.test(raw.venue || ""));
  const score = (topVenue ? 40 : 0) + Math.min((raw.cited || 0) * 4, 40) + Math.min((raw.fwci || 0) * 8, 30) + (raw.top10 ? 20 : 0);
  return { score: Math.round(score), topVenue };
}

const MEDICAL_TITLE = /\b(cancer|oncolog\w*|tumou?rs?|genetic\w*|genomic\w*|genome|proteins?|proteomic\w*|clinical|patients?|pharma\w*|drugs?|therap\w*|immun\w*|cardio\w*|neuro\w*|biomedical|embryo\w*|molecul\w*|microbio\w*|stem cells?|disease|medical|surgery|surgical|nursing|dental|psychiatr\w*|diabet\w*|virology|antibod\w*|biochem\w*|bioinformatic\w*)\b/i;
function classify(raw, source) {
  const text = `${raw.title} ${raw.summary}`;
  const matched = domainTerms.filter((d) => d.re.test(text)).map((d) => d.term);
  // on_topic sources (ISPRS, AGILE, ...) are about the field as a whole, so their
  // events need no keyword in the title; the source's own tag is used instead.
  if ((!matched.length && !source.on_topic) || !raw.link) return null;
  if (!matched.length) matched.push(source.tag || source.name);
  // A programme page keeps its place after its intake closes; anything else is over.
  let closed = false;
  if (raw.ends && Date.parse(raw.ends) + 864e5 < now.getTime()) return null; // event is over
  if (raw.deadline && Date.parse(raw.deadline) < now.getTime()) {
    if (raw.starts) raw = { ...raw, deadline: "" }; // call closed, event still ahead
    else if (source.kind !== "course") return null;
    else { raw = { ...raw, deadline: "" }; closed = true; }
  }
  if (excludeRe && excludeRe.test(text)) return null;
  // Medical and life-science roles are outside this field, whatever acronym or keyword pulled them in.
  if (source.kind !== "paper" && MEDICAL_TITLE.test(raw.title)) return null;
  // Job pages also carry navigation and department links: require a position
  // word and a title of at least four words before accepting a listing.
  // Sources marked "trusted" list only items of their kind (e.g. an event calendar).
  if (source.type === "html" && !source.trusted && ["job", "event", "course"].includes(source.kind)) {
    const re = kindRes.find(([k]) => k === source.kind)?.[1];
    if ((re && !re.test(text)) || raw.title.trim().split(/\s+/).length < (source.kind === "course" ? 2 : source.on_topic ? 3 : 4) || raw.title.includes("@")) return null;
  }
  // A posting with no closing date counts as open for 45 days after it was posted.
  if (raw.open_posting && (!raw.date || now.getTime() - Date.parse(raw.date) > 45 * 864e5)) return null;
  let kind = source.kind && source.kind !== "auto" ? source.kind : "news";
  if (!source.kind || source.kind === "auto") {
    const hit = kindRes.find(([, re]) => re.test(text));
    if (hit) kind = hit[0];
  }
  // News is only news while it is recent: drop stories published more than 30 days ago.
  if (kind === "news" && raw.date && now.getTime() - Date.parse(raw.date) > 30 * 864e5) return null;
  let paper = {};
  if (kind === "paper" && source.call) paper = { call: true };
  else if (kind === "paper") {
    const { score, topVenue } = paperImpact(raw);
    if (score < minImpact) return null;
    paper = { impact: score, top_venue: topVenue, cited_by: raw.cited ?? 0, fwci: raw.fwci != null ? Math.round(raw.fwci * 10) / 10 : null, venue: raw.venue || null };
  }
  return {
    ...paper,
    ...(closed ? { apply_closed: true } : {}),
    ...(raw.facts ? { facts: raw.facts, register: true } : {}),
    ...(raw.open_posting ? { open_posting: true } : {}),
    id: createHash("sha1").update(raw.link).digest("hex").slice(0, 16),
    title: raw.title,
    url: raw.link,
    kind,
    source: source.id,
    source_name: source.name,
    published: parseDate(raw.date),
    summary: (raw.summary || "").slice(0, 300),
    deadline: parseDate(raw.deadline),
    ...(raw.starts ? { starts: parseDate(raw.starts), ends: parseDate(raw.ends || raw.starts) } : {}),
    location: raw.location || null,
    matched,
  };
}

// ---------- per source ----------
// An empty result from these boards means the page layout changed: report it, do not drop their adverts.
const mustList = (rows) => { if (!rows.length) throw new Error("no listings found on the page"); return rows; };
async function runSource(src, statusOut) {
  const prev = statusPrev[src.id] ?? { consecutive_failures: 0 };
  if (isPaused(prev, MAX_FAILURES, now.getTime())) {
    statusOut[src.id] = {
      ...prev,
      state: "paused",
      note: `paused after ${MAX_FAILURES} failures; retried once a day`,
    };
    return [];
  }
  try {
    if (src.type === "discovered") {
      // Programmes found by scripts/discover.mjs (weekly); read from the committed file.
      const file = await readJson(path.join(DATA_DIR, "programmes-discovered.json"), { items: [] });
      const raw = file.items.map((p) => ({ title: p.title, link: p.url, date: "", summary: `${p.summary || ""} ${p.university}`, deadline: p.deadline || "", location: `${p.university}, ${p.country}` }));
      const kept = raw.map((r) => classify(r, src)).filter(Boolean);
      statusOut[src.id] = { state: "ok", last_checked: nowIso, last_success: nowIso, items_found: raw.length, items_matched: kept.length, consecutive_failures: 0, last_error: null };
      return kept;
    }
    if (src.type === "opendata") {
      // Programmes from official registers (scripts/opendata.mjs). Facts come from the register, so no page is read for them.
      const file = await readJson(path.join(DATA_DIR, "programmes-opendata.json"), { items: [] });
      const raw = file.items.map((p) => ({ title: p.title, link: p.url, date: "", summary: `${p.university}. ${p.field}. Data: CRICOS, Australian Government, CC BY 2.5 AU (creativecommons.org/licenses/by/2.5/au/), reformatted.`, deadline: "", location: `${p.university}, ${p.country}`, facts: p.facts }));
      const kept = raw.map((r) => classify(r, src)).filter(Boolean);
      statusOut[src.id] = { state: "ok", last_checked: nowIso, last_success: nowIso, items_found: raw.length, items_matched: kept.length, consecutive_failures: 0, last_error: null, note: file.generated_at ? `register data of ${file.generated_at.slice(0, 10)}` : "no register data yet" };
      return kept;
    }
    if (src.type === "adzuna") {
      // Jobs fetched once a day by scripts/adzuna.mjs; loose keyword hits are verified like other boards.
      const file = await readJson(path.join(DATA_DIR, "adzuna.json"), { items: [] });
      const raw = file.items.map((j) => ({ title: j.title, link: j.url, date: j.posted, summary: `${j.org}. ${j.summary}`, deadline: "", location: j.location, open_posting: true })); // live ads (max 30 days old): open until they drop out of Adzuna
      // Drop roles that are not research/geodata work: apprenticeships, sales and account roles.
      const NOISE = /ausbildung|auszubildende|azubi|apprentice|duales? studium|\bdual\b.*studium|werkstudent.*vertrieb|key account|account (manager|executive)|sales|vertrieb|außendienst|aussendienst|recruit/i;
      const verified = raw.filter((r) => !NOISE.test(r.title) && hasStrong(`${r.title} ${r.summary.slice(0, 400)}`).length);
      const kept = verified.map((r) => classify(r, src)).filter(Boolean);
      statusOut[src.id] = { state: "ok", last_checked: nowIso, last_success: nowIso, items_found: raw.length, items_matched: kept.length, consecutive_failures: 0, last_error: null, note: file.fetched_at ? `fetched ${file.fetched_at.slice(0, 10)}, ${file.calls} calls` : "no Adzuna data yet" };
      return kept;
    }
    if (src.type === "boards") {
      // Public ATS APIs (Greenhouse, Lever, Ashby, Workable): clean JSON, direct apply links, no deadlines.
      const cfg = await readJson(path.join(ROOT, "config", "boards.json"), { boards: [] });
      const inc = new RegExp(cfg.include, "i"), exc = new RegExp(cfg.exclude, "i");
      const A = {
        greenhouse: (s) => ({ url: `https://boards-api.greenhouse.io/v1/boards/${s}/jobs`, list: (j) => j.jobs, t: (x) => x.title, loc: (x) => x.location?.name, link: (x) => x.absolute_url, date: (x) => x.updated_at }),
        lever: (s) => ({ url: `https://api.lever.co/v0/postings/${s}?mode=json`, list: (j) => j, t: (x) => x.text, loc: (x) => x.categories?.location, link: (x) => x.hostedUrl, date: (x) => (x.createdAt ? new Date(x.createdAt).toISOString() : "") }),
        ashby: (s) => ({ url: `https://api.ashbyhq.com/posting-api/job-board/${s}`, list: (j) => j.jobs, t: (x) => x.title, loc: (x) => x.location, link: (x) => x.jobUrl, date: (x) => x.publishedAt }),
        workable: (s) => ({ url: `https://apply.workable.com/api/v1/widget/accounts/${s}`, list: (j) => j.jobs, t: (x) => x.title, loc: (x) => [x.city, x.country].filter(Boolean).join(", "), link: (x) => x.url, date: (x) => x.published_on }),
      };
      const raw = []; let okBoards = 0; const bad = [];
      for (const b of cfg.boards) {
        const a = A[b.ats]?.(b.slug); if (!a) continue;
        try {
          const j = JSON.parse(await fetchText(a.url));
          okBoards++;
          for (const x of a.list(j) || []) { const title = a.t(x) || ""; if (inc.test(title) && !exc.test(title)) raw.push({ title: `${title} (${b.name})`, link: a.link(x), date: a.date(x) || "", summary: `${b.name}. ${a.loc(x) || ""}`, deadline: "", location: a.loc(x) || "", open_posting: true }); }
        } catch (e) { bad.push(`${b.slug}: ${e.message}`); }
      }
      const kept = raw.map((r) => classify(r, src)).filter(Boolean);
      statusOut[src.id] = { state: okBoards ? "ok" : "error", last_checked: nowIso, last_success: okBoards ? nowIso : null, items_found: raw.length, items_matched: kept.length, consecutive_failures: 0, last_error: okBoards ? null : bad.join("; ").slice(0, 200), note: `${okBoards}/${cfg.boards.length} boards${bad.length ? ", failed: " + bad.join("; ").slice(0, 120) : ""}` };
      return kept;
    }
    if (src.type === "collected") {
      // Career pages rendered by the Cloudflare Worker (Browser Rendering, cron). Keep links whose text is strongly on topic.
      const file = JSON.parse(await fetchText(src.url));
      const raw = (file.pages ?? []).flatMap((p) => (p.links ?? []).map((l) => ({ title: l.t, link: l.h, date: file.fetched_at || "", summary: p.name, deadline: "", location: p.name, open_posting: true })));
      // These pages list every discipline, so the title must look like a vacancy AND name a geodata topic.
      const VACANCY = /\b(ph\.?d|postdoc|post-doctoral|postdoctoral|doctoral|doctorate|research associate|research assistant|researcher|scientist|engineer|lecturer|professor|fellow|position|vacancy|wissenschaftlich|developer|specialist|analyst)\b/i;
      const TOPIC = /geodata|geo-?ai|\bgis\b|geoinformat|geospatial|geomatic|geodes|geodetic|geophysic|remote sensing|earth observation|lidar|photogramm|point cloud|\bmapping\b|cartograph|digital twin|\bsar\b|insar|gnss|hyperspectral|computer vision|spatial|glaciolog|physical geography|surveying|satellite|flood|debris|terrain|citygml|\bbim\b|3d (city|model|reconstruction)/i;
      const verified = raw.filter((r) => VACANCY.test(r.title) && TOPIC.test(r.title));
      const kept = verified.map((r) => classify(r, { ...src, on_topic: true, tag: "Career pages" })).filter(Boolean);
      const okPages = (file.pages ?? []).filter((p) => p.ok).length;
      statusOut[src.id] = { state: file.fetched_at ? "ok" : "error", last_checked: nowIso, last_success: file.fetched_at ? nowIso : null, items_found: raw.length, items_matched: kept.length, consecutive_failures: 0, last_error: file.fetched_at ? null : "collector has not run yet", note: `${okPages}/${(file.pages ?? []).length} pages rendered${file.fetched_at ? ", snapshot " + file.fetched_at.slice(0, 16) : ""}` };
      return kept;
    }
    if (src.type === "curated") {
      // Items collected by the scheduled Claude task (Indeed, Exa, web search), read from data/curated.json.
      const file = await readJson(path.join(DATA_DIR, "curated.json"), { items: [] });
      const raw = (file.items ?? []).map((c) => ({
        title: c.title, link: c.url, date: c.posted || "", summary: [c.org, c.summary].filter(Boolean).join(". "),
        deadline: c.deadline || "", starts: c.starts || "", ends: c.ends || c.starts || "", location: c.location || c.org || "",
        kind: c.kind, open_posting: c.kind === "job" && !c.deadline,
      }));
      const kept = raw.map((r) => classify(r, { ...src, kind: r.kind })).filter(Boolean);
      statusOut[src.id] = { state: "ok", last_checked: nowIso, last_success: nowIso, items_found: raw.length, items_matched: kept.length, consecutive_failures: 0, last_error: null };
      return kept;
    }
    if (src.type === "discovered-events") {
      // Events found by scripts/discover-events.mjs, read from the committed file.
      const file = await readJson(path.join(DATA_DIR, "events-discovered.json"), { items: [] });
      const raw = file.items.map((e) => ({ title: e.title, link: e.url, date: e.starts, starts: e.starts, ends: e.ends, summary: e.host, deadline: e.deadline || "", location: e.host }));
      const kept = raw.map((r) => classify(r, src)).filter(Boolean);
      statusOut[src.id] = { state: "ok", last_checked: nowIso, last_success: nowIso, items_found: raw.length, items_matched: kept.length, consecutive_failures: 0, last_error: null };
      return kept;
    }
    if (!src.api && !(await robotsAllows(src.url.replace(/\{since:\d+\}/g, "")))) throw new Error("disallowed by robots.txt");
    // {since:N} in a URL becomes the date N days ago (YYYY-MM-DD), keeping API queries to recent work.
    const url = src.url.replace(/\{since:(\d+)\}/g, (_, d) => new Date(now.getTime() - Number(d) * 864e5).toISOString().slice(0, 10));
    if (src.type === "reed") {
      if (!process.env.REED_API_KEY) { statusOut[src.id] = { ...(prev), state: "skipped", last_checked: nowIso, items_found: 0, items_matched: 0, consecutive_failures: 0, last_error: null, note: "REED_API_KEY not set" }; return []; }
      src = { ...src, headers: { authorization: "Basic " + Buffer.from(process.env.REED_API_KEY + ":").toString("base64") } };
    }
    const body = src.type === "sedia" ? await fetchSedia(url) : src.render ? await renderPage(url) : await fetchText(url, src.api ? { accept: "application/json", ...src.headers } : src.headers);
    if (src.api && !src.headers) { /* APIs answer JSON */ }
    const parsed =
      src.type === "rss" ? parseFeed(body)
      : src.type === "openalex" ? parseOpenAlex(body)
      : src.type === "zenodo" ? parseZenodo(body)
      : src.type === "github" ? parseGithub(body)
      : src.type === "hf" ? parseHf(body)
      : src.type === "sedia" ? parseSedia(body)
      : src.type === "arbeitsagentur" ? parseArbeitsagentur(body)
      : src.type === "reed" ? parseReed(body).filter((r) => hasStrong(`${r.title} ${r.summary}`).length)
      : src.type === "jobtech" ? parseJobtech(body).filter((r) => hasStrong(`${r.title} ${r.summary}`).length)
      : src.type === "isprs-calendar" ? parseIsprsCalendar(body, src)
      : src.type === "jobsacuk" ? await verifyAdverts(parseJobsAc(body, src))
      : src.type === "euraxess" ? await verifyAdverts(parseEuraxess(body))
      : src.type === "page" ? parsePage(body, src, url)
      : src.type === "academicpositions" ? await verifyAdverts(mustList(parseAcademicPositions(body, src)))
      : src.type === "academictransfer" ? await verifyAdverts(mustList(parseAcademicTransfer(body, src)), 5)
      : src.type === "jobbnorge" ? await verifyAdverts(parseJobbnorge(body, src))
      : [...parseJsonLd(body, src), ...parseHtml(body, src)];
    // A listing page that shows only current ads (open_posting): items stay open while they are on the page.
    const raw = src.open_posting ? parsed.map((r) => ({ ...r, date: r.date || nowIso, open_posting: true })) : parsed;
    const kept = raw.map((r) => classify(r, src)).filter(Boolean);
    statusOut[src.id] = {
      state: "ok",
      last_checked: nowIso,
      last_success: nowIso,
      items_found: raw.length,
      items_matched: kept.length,
      consecutive_failures: 0,
      last_error: null,
    };
    return kept;
  } catch (err) {
    statusOut[src.id] = {
      ...prev,
      state: "error",
      last_checked: nowIso,
      consecutive_failures: (prev.consecutive_failures ?? 0) + 1,
      last_error: String(err?.message ?? err).slice(0, 200),
    };
    return [];
  }
}

// ---------- main ----------
const enabled = getEnabledSources(sourcesCfg);
const statusOut = {};
// A pool of 10: opening every site at once overloads the runner and makes
// healthy sources fail with "fetch failed".
const batches = [];
let nextSource = 0;
await Promise.all(Array.from({ length: 10 }, async () => {
  while (nextSource < enabled.length) batches.push(await runSource(enabled[nextSource++], statusOut));
}));
const fresh = batches.flat();

// Merge: keep first_seen for known items, refresh last_seen for items seen now.
// Each kind has its own retention window (config/domain.json retain_days):
// an item expires once it has gone unseen for longer than its window.
const retainMs = (kind) => (domain.retain_days?.[kind] ?? RETAIN_DAYS) * 864e5;
const isLive = (it) => now.getTime() - Date.parse(it.last_seen) <= retainMs(it.kind);
const prevById = new Map((previous.items ?? []).map((i) => [i.id, i]));
const merged = new Map();
for (const it of fresh) {
  if (merged.has(it.id)) continue;
  const p = prevById.get(it.id);
  merged.set(it.id, { ...it, first_seen: p?.first_seen ?? nowIso, last_seen: nowIso });
}
// Listing pages (html) show only what is currently open: if such a source was
// read successfully and an item is no longer on it, the item is gone. Feeds
// and APIs roll over quickly, so their items keep the per-kind window instead.
const htmlOk = new Set(enabled.filter((s) => ["html", "jobtech", "reed", "jobsacuk", "euraxess", "adzuna", "collected", "boards", "page", "discovered", "discovered-events", "curated", "opendata", "academicpositions", "academictransfer", "jobbnorge"].includes(s.type) && statusOut[s.id]?.state === "ok").map((s) => s.id));
const enabledIds = new Set(enabled.map((s) => s.id));
for (const it of previous.items ?? []) {
  if (merged.has(it.id) || (htmlOk.has(it.source) && !deferred.has(it.url)) || !enabledIds.has(it.source)) continue;
  merged.set(it.id, it);
}
// Open status: positions, programmes and events rarely state a deadline in the
// listing, so read each item's own page (robots.txt respected) for one. Results
// are cached on the item and rechecked every few days; at most 80 pages per run.
const ENRICH_KINDS = new Set(["job", "course", "event", "funding"]);
const isCall = (i) => i.kind === "paper" && i.call;
const RECHECK_MS = 3 * 864e5;
const todo = [...merged.values()].filter(
  (i) => (ENRICH_KINDS.has(i.kind) || isCall(i)) && !i.register && !i.deadline && !i.apply_closed && !i.open_posting && (!i.deadline_checked || now.getTime() - Date.parse(i.deadline_checked) > RECHECK_MS),
).slice(0, 80);
for (let n = 0; n < todo.length; n += 8) {
  await Promise.all(
    todo.slice(n, n + 8).map(async (it) => {
      it.deadline_checked = nowIso;
      try {
        if (!(await robotsAllows(it.url))) return;
        const found = findDeadline(await fetchText(it.url), now);
        if (!found) return;
        if (it.kind === "event" && it.starts && Date.parse(found) > Date.parse(it.starts)) return; // not a call deadline
        if (Date.parse(found) >= now.getTime()) it.deadline = found;
        else if (it.kind === "course") it.apply_closed = true; // programme stays; its intake has passed
        else if (it.kind === "event" && it.starts) it.call_closed = true; // call closed, event still ahead
        else it.deadline = found; // position or event already over: dropped below
      } catch {}
    }),
  );
}

// Adzuna keeps listing adverts that are already gone: check a few each run and drop the dead ones.
const LINKS_FILE = path.join(DATA_DIR, "links.json");
const links = await checkLinks(
  [...merged.values()].filter((i) => i.source === "adzuna").map((i) => i.url),
  await readJson(LINKS_FILE, {}),
  {
    now: now.getTime(),
    limit: 30,
    allowed: (u) => robotsAllows(u, { strict: true }),
    fetchStatus: (u) => fetchStatus(u, isCheckable),
  },
);
console.log(`advert links: checked ${links.stats.checked}, dead ${links.stats.dead}, unclear ${links.stats.unclear}${links.stats.stopped ? `, stopped: ${links.stats.stopped}` : ""}`);

const items = [...merged.values()]
  .filter((i) => !links.cache[i.url]?.dead)
  .map((i) => (i.kind === "event" && i.starts && i.deadline && Date.parse(i.deadline) > Date.parse(i.starts) ? { ...i, deadline: null } : i))
  .filter(isLive)
  .filter((i) => !isFakeSoftware(i))
  .filter((i) => i.kind !== "paper" || i.call || (i.impact ?? 0) >= minImpact)
  .filter((i) => !(i.call && !i.deadline)) // a call for papers is only listed once its deadline is known
  .filter((i) => !(i.kind === "event" && i.ends && Date.parse(i.ends) + 864e5 < now.getTime()))
  .filter((i) => !i.deadline || Date.parse(i.deadline) >= now.getTime() || (i.kind === "event" && i.ends))
  .sort((a, b) => b.first_seen.localeCompare(a.first_seen));

const dedupedItems = dedupe(items);
items.length = 0;
items.push(...dedupedItems);

await mkdir(DATA_DIR, { recursive: true });
await writeFile(
  path.join(DATA_DIR, "feed.json"),
  JSON.stringify({ generated_at: nowIso, retain_days: RETAIN_DAYS, count: items.length, items }, null, 2) + "\n",
);
await writeFile(LINKS_FILE, JSON.stringify(links.cache, null, 1) + "\n");
await writeFile(path.join(DATA_DIR, "checked.json"), JSON.stringify(checkedOut, null, 1) + "\n");
await writeFile(
  path.join(DATA_DIR, "status.json"),
  JSON.stringify(Object.fromEntries(Object.entries({ ...statusPrev, ...statusOut }).filter(([id]) => enabled.some((e) => e.id === id))), null, 2) + "\n",
);

console.log(
  `sources enabled: ${enabled.length}, matched this run: ${fresh.length}, items kept: ${items.length}`,
);
if (browserPromise) await (await browserPromise).close();

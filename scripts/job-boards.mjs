// Parsers for academic job boards whose listings the generic link parser cannot read.

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const text = (s = "") =>
  s.replace(/<[^>]+>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, n) => ENT[n])
    .replace(/\s+/g, " ")
    .trim();

// AcademicPositions: each field page carries a schema.org ItemList of its adverts.
export function parseAcademicPositions(html, source) {
  const out = [];
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try { data = JSON.parse(m[1]); } catch { continue; }
    if (data?.["@type"] !== "ItemList") continue;
    for (const e of data.itemListElement ?? []) {
      if (!e?.name || !e.url?.includes("/ad/")) continue;
      // The employer is the only place hint in the list: /ad/{employer}/{year}/{slug}/{id}
      const employer = (e.url.split("/ad/")[1] || "").split("/")[0].replace(/-/g, " ");
      out.push({ title: text(e.name), link: e.url, date: "", summary: `${employer}. ${source.tag || ""}`, deadline: "", location: "" });
    }
  }
  return out;
}

// AcademicTransfer: one <article> per advert, with an empty link laid over it.
export function parseAcademicTransfer(html, source) {
  const out = [];
  for (const [article] of html.matchAll(/<article\b[\s\S]*?<\/article>/gi)) {
    const link = article.match(/href="(https:\/\/www\.academictransfer\.com\/en\/jobs\/\d+\/[^"]*)"/)?.[1];
    const title = text(article.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i)?.[1]);
    if (!link || !title) continue;
    out.push({
      title,
      link,
      date: article.match(/Published\s*<time datetime="([^"]+)"/)?.[1] || "",
      summary: `${text(article.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1])} ${source.tag || ""}`.trim(),
      deadline: article.match(/Deadline\s*<time datetime="([^"]+)"/)?.[1] || "",
      location: "Netherlands",
    });
  }
  return out;
}

// Jobbnorge search results: one schema.org JobPosting block per advert.
export function parseJobbnorge(html, source) {
  const out = [];
  for (const block of html.split(/<div id="job-(?=\d)/).slice(1)) {
    const link = block.match(/href="(https:\/\/www\.jobbnorge\.no\/[^"]*\/\d+[^"]*)"/)?.[1];
    const title = text(block.match(/itemprop="title">([\s\S]*?)<\/span>/)?.[1]);
    if (!link || !title) continue;
    const employer = text(block.match(/itemprop="hiringOrganization">([\s\S]*?)<\/span>/)?.[1]);
    const place = text(block.match(/class="employment-position"[^>]*>([\s\S]*?)<\/p>/)?.[1]);
    const d = block.match(/title="Deadline">\s*(\d{2})\.(\d{2})\.(\d{4})\s*<\/p>/);
    out.push({
      title,
      link,
      date: "",
      summary: `${employer}. ${source.tag || ""}`,
      deadline: d ? `${d[3]}-${d[2]}-${d[1]}T23:59:59.000Z` : "",
      location: [place, "Norway"].filter(Boolean).join(", "),
    });
  }
  return out;
}

// Turns CRICOS register rows (Australian Government, CC BY 2.5 AU) into programme items.
const NAME = /geospatial|geomatic|spatial (science|engineering|information|analysis|intelligence)|applied spatial|geographic(al)? (information|and spatial)|\bGIS\b|remote sensing|photogramm|geodes|geodetic|earth observation|surveying/i;
// "Surveying" in construction economics and building control is a different field.
const OTHER_FIELD = /(quantity|building) surveying|surveying \((quantity|building)/i;

export const courseUrl = (code) => `https://cricos.education.gov.au/Course/CourseDetails.aspx?CourseCode=${encodeURIComponent(code)}`;

const DEGREE = [[/^Bachelor Honours/, "Bachelor (Honours)"], [/^Bachelor/, "Bachelor"], [/^Masters/, "Master"], [/^Doctoral/, "Doctorate"], [/^Graduate Certificate/, "Graduate certificate"], [/^Graduate Diploma/, "Graduate diploma"]];

export function duration(weeks) {
  const w = Number(weeks);
  if (!(w > 0)) return "";
  if (w < 52) return `${w} weeks`;
  const years = Math.round((w / 52) * 2) / 2;
  return `${years} ${years === 1 ? "year" : "years"}`;
}

// The register gives the whole-course fee for international students; zero or blank means not recorded.
export function tuition(value) {
  const n = Number(String(value ?? "").replace(/[^0-9.]/g, ""));
  return n > 0 ? `AUD ${Math.round(n).toLocaleString("en-AU")} total (international)` : "";
}

const orgName = (s) => String(s || "").replace(/\s*\([^)]*\)/g, "").replace(/\s+/g, " ").trim();

export function relevant(row, cfg) {
  if (row["Expired"] !== "No" || row["Foundation Studies"] === "Yes" || !cfg.levels.includes(row["Course Level"])) return false;
  if (row["Field of Education 1 Narrow Field"] === cfg.field) return true;
  const name = row["Course Name"] || "";
  return NAME.test(name) && !OTHER_FIELD.test(name);
}

export function toProgrammes(rows, cfg) {
  const byKey = new Map();
  for (const r of rows) {
    const code = r["CRICOS Course Code"];
    const university = orgName(r["Institution Name"]);
    const title = String(r["Course Name"] || "").replace(/\s+/g, " ").trim();
    if (!code || !university || !title || !relevant(r, cfg)) continue;
    const facts = {
      // A graduate certificate or diploma named as such wins over the register level, which sometimes differs.
      degree: /^Graduate (Certificate|Diploma)\b/.exec(title) ? `Graduate ${title.split(" ")[1].toLowerCase()}` : DEGREE.find(([re]) => re.test(r["Course Level"]))?.[1] || "",
      language: r["Course Language"] || "",
      duration: duration(r["Duration (Weeks)"]),
      tuition: tuition(r["Tuition Fee"]),
    };
    // One entry per institution and course name; the register repeats some under several codes.
    const key = `${university}|${title}`.toLowerCase();
    const cur = byKey.get(key);
    if (cur && cur.code >= code) continue;
    const field = String(r["Field of Education 1 Detailed Field"] || r["Field of Education 1 Narrow Field"] || "").replace(/^\d+\s*-\s*/, "");
    byKey.set(key, { code, url: courseUrl(code), title, university, country: "AU", field, facts });
  }
  return [...byKey.values()].sort((a, b) => a.university.localeCompare(b.university) || a.title.localeCompare(b.title));
}

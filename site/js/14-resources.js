// ---------- Resources: combinable category filters, tags on cards, sorting, shareable link ----------
const RES_GROUPS = [
  ["kind", "Kind", [["Datasets"], ["Code"], ["Research software"]]],
  ["data", "Data", [["LiDAR / point clouds", /lidar|point.?cloud|laser scan/], ["Satellite optical", /sentinel-?2|landsat|modis|multispectral|optical|satellite imag/], ["Elevation / terrain", /\bdem\b|\bdsm\b|elevation|terrain|topograph|bathymetr/], ["Vector / maps", /vector|openstreetmap|\bosm\b|geojson|shapefile|cadastr/], ["SAR / radar", /\bsar\b|insar|sentinel-?1|radar/], ["Drone / aerial", /\buav\b|drone|aerial|orthophoto/], ["Climate / weather", /climate|precipitation|temperature|weather|era5/], ["GNSS", /\bgnss\b|\bgps\b/], ["Hyperspectral", /hyperspectral/]]],
  ["task", "Task", [["Visualization / web maps", /visuali|web.?map|leaflet|mapbox|\btiles?\b/], ["3D reconstruction", /3d reconstruct|photogrammetr|structure from motion|gaussian splat|\bnerf\b/], ["Processing", /processing|conver(t|sion)|\betl\b|gdal/], ["Segmentation", /segmentation/], ["Change detection / time series", /change detection|time.?series/], ["Classification", /classif/], ["Object detection", /object detection/]]],
  ["use", "Application", [["Water / coast", /water|flood|coast|hydrolog|ocean/], ["Forestry", /forest|\btrees?\b|canopy/], ["Urban", /urban|building|\bcity\b|cities/], ["Disasters", /wildfire|\bfire\b|landslide|earthquake|disaster/], ["Agriculture", /agricultur|\bcrops?\b|\bsoil/], ["Ice / snow", /glacier|\bice\b|snow/], ["Land cover", /land.?(cover|use)/]]],
  ["lang", "Language", []],
  ["src", "Source", [["Zenodo"], ["GitHub"], ["Hugging Face"]]],
];
const RES_SORTS = [["", "Recently added"], ["new", "Newest"], ["stars", "Most stars"], ["downloads", "Most downloads"]];
const resSel = Object.fromEntries(RES_GROUPS.map(([k]) => [k, new Set()]));
let resSort = "", resOpen = !matchMedia("(max-width:720px)").matches;
function resTags(it) {
  if (it._r) return it._r;
  const s = it.source || "", t = (it.title + " " + (it.summary || "")).toLowerCase();
  const gh = s.startsWith("github-"), hf = s.startsWith("hf-");
  const r = { kind: [gh ? "Code" : s === "zenodo-geo-software" ? "Research software" : "Datasets"], src: [gh ? "GitHub" : hf ? "Hugging Face" : "Zenodo"], lang: gh && it.location ? [it.location] : [] };
  for (const [k, , opts] of RES_GROUPS) if (["data", "task", "use"].includes(k)) r[k] = opts.filter(o => o[1].test(t)).map(o => o[0]);
  if (!r.data.length && !r.task.length && !r.use.length) r.use = ["Other"];
  return (it._r = r);
}
const resNum = (it, w) => +((it.summary || "").match(new RegExp("(\\d+) " + w)) || [, 0])[1];
const resMatch = (it, skip) => RES_GROUPS.every(([k]) => k === skip || !resSel[k].size || resTags(it)[k].some(v => resSel[k].has(v)));
function resHash() {
  const p = new URLSearchParams();
  for (const [k] of RES_GROUPS) for (const v of resSel[k]) p.append(k, v);
  if (resSort) p.set("sort", resSort);
  const h = st.kind === "resource" ? "#resources" + (String(p) ? "?" + p : "") : location.hash.startsWith("#resources") ? "" : null;
  if (h !== null) try { history.replaceState(null, "", h || location.pathname); } catch {}
}
function resPanel() {
  const pool = filtered(true).filter(it => it.kind === "resource"), n = RES_GROUPS.reduce((a, [k]) => a + resSel[k].size, 0);
  const rows = RES_GROUPS.map(([k, label, opts]) => {
    const c = {};
    for (const it of pool) if (resMatch(it, k)) for (const v of resTags(it)[k]) c[v] = (c[v] || 0) + 1;
    for (const v of resSel[k]) c[v] ||= 0;
    let vals = Object.keys(c);
    if (k === "lang") vals = vals.sort((a, b) => c[b] - c[a]).filter((v, i) => i < 8 || resSel[k].has(v));
    else vals = [...opts.map(o => o[0]), "Other"].filter(v => v in c).sort((a, b) => (a === "Other") - (b === "Other") || (k === "kind" || k === "src" ? 0 : c[b] - c[a]));
    if (!vals.length) return "";
    return `<div class="rf-row"><span class="rf-l">${label}</span><div class="rf-o">${vals.map(v => `<button class="wpill" data-rf="${k}" data-v="${esc(v)}" aria-pressed="${resSel[k].has(v)}">${esc(v)}<i>${c[v]}</i></button>`).join("")}</div></div>`;
  }).join("");
  return `<details class="panel rf" id="rf"${resOpen ? " open" : ""}><summary>Filters${n ? ` (${n})` : ""}</summary>${rows}
    <div class="rf-row"><label class="rf-l" for="rfsort">Sort by</label><div class="rf-o"><select id="rfsort">${RES_SORTS.map(([v, l]) => `<option value="${v}"${v === resSort ? " selected" : ""}>${l}</option>`).join("")}</select>${n ? '<button class="vclear" data-rfclear>Clear filters</button>' : ""}</div></div></details>`;
}
{
  const baseFiltered = filtered;
  filtered = (...a) => { const out = baseFiltered(...a); return !a[0] && st.kind === "resource" ? out.filter(it => resMatch(it)) : out; };
  const baseSorted = sorted;
  sorted = items => {
    if (st.kind !== "resource" || !resSort) return baseSorted(items);
    const val = it => resSort === "new" ? Date.parse(it.published || 0) || 0 : resNum(it, resSort);
    return items.sort((a, b) => val(b) - val(a));
  };
  const baseSection = section;
  section = it => st.kind === "resource" && resSort ? RES_SORTS.find(s => s[0] === resSort)[1] : baseSection(it);
  const baseGauge = gauge;
  gauge = it => {
    if (it.kind !== "resource") return baseGauge(it);
    const k = resTags(it).kind[0];
    return { big: k === "Datasets" ? "Data" : k === "Code" ? "Code" : "Tool", small: k === "Datasets" ? "dataset" : k === "Code" ? "repository" : "research", frac: 0, tone: "calm" };
  };
  const baseDetails = details;
  details = it => {
    if (it.kind !== "resource") return baseDetails(it);
    const r = resTags(it);
    const tags = ["kind", "data", "task", "use", "lang"].flatMap(k => r[k].filter(v => v !== "Other").slice(0, 2).map(v => `<button class="rtag" data-rf="${k}" data-v="${esc(v)}" data-only>${esc(v)}</button>`));
    return tags.join("");
  };
  let read0 = false;
  const baseRender = render;
  render = () => {
    if (!read0 && feed.items.length) {
      read0 = true;
      if (location.hash.startsWith("#resources")) {
        st.kind = "resource";
        const p = new URLSearchParams(location.hash.split("?")[1] || "");
        for (const [k] of RES_GROUPS) p.getAll(k).forEach(v => resSel[k].add(v));
        if (RES_SORTS.some(s => s[0] === p.get("sort"))) resSort = p.get("sort");
      }
    }
    baseRender();
    if (st.kind === "resource") {
      $("overview").innerHTML = resPanel();
      const h = document.querySelector("#lhead h2");
      if (h && Object.values(resSel).some(s => s.size)) h.firstChild.textContent = "Matching resources";
      $("rf").addEventListener("toggle", e => { resOpen = e.target.open; });
      $("rfsort").addEventListener("change", e => { resSort = e.target.value; reset(); });
    }
    if (feed.items.length) resHash();
  };
}
document.addEventListener("click", e => {
  if (e.target.closest("[data-rfclear]")) { for (const k in resSel) resSel[k].clear(); reset(); return; }
  const b = e.target.closest("[data-rf]"); if (!b) return;
  const s = resSel[b.dataset.rf], v = b.dataset.v;
  if ("only" in b.dataset) { st.kind = "resource"; s.add(v); } else s.has(v) ? s.delete(v) : s.add(v);
  reset();
});

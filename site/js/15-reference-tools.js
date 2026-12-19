const QUICK_TYPES = new Set(["phd", "masters", "conference", "paper", "news"]);
const DEADLINE_WINDOWS = new Set(["7", "30", "90"]);
function quickTypeMatches(it, type) {
  const text = `${it.title || ""} ${it.summary || ""} ${(it.matched || []).join(" ")}`;
  if (type === "phd") return it.kind === "job" && ptypeOf(it) === "PhD";
  if (type === "masters") return it.kind === "course" && /master|m\.?sc|m\.?a\.|graduate programme/i.test(`${text} ${it.facts?.degree || ""}`);
  if (type === "conference") return it.kind === "event" && /conference|congress|symposium|workshop|colloquium|meeting/i.test(`${text} ${it.source_name || ""}`);
  return it.kind === type;
}

function readUrlState() {
  const params = new URLSearchParams(location.search);
  st.q = params.get("q") || "";
  st.kind = KINDS.some(([key]) => key === params.get("kind")) ? params.get("kind") : "all";
  st.quickType = QUICK_TYPES.has(params.get("type")) ? params.get("type") : "";
  st.deadlineWindow = DEADLINE_WINDOWS.has(params.get("within")) ? params.get("within") : "";
  st.country = params.get("country") || "";
  st.continent = params.get("continent") || "";
  st.source = params.get("source") || "";
  st.ptype = PTYPES.includes(params.get("ptype")) ? params.get("ptype") : "";
  st.topic = params.get("topic") || "";
  st.newOnly = params.get("new") === "1";
  st.unlisted = params.get("unlisted") === "1";
  st.savedOnly = params.get("saved") === "1";
  st.sort = ["closing", "deadline", "newest", "auto", "match", "published", "title", "seen"].includes(params.get("sort")) ? params.get("sort") : "closing";
  try {
    const m = location.hash.match(/(?:^#|&)d=([a-z]+)(?:&s=([^&]+))?/);
    st.domain = m && DOM[m[1]] ? m[1] : "";
    st.sub = m && m[2] ? decodeURIComponent(m[2]) : "";
  } catch { st.domain = ""; st.sub = ""; }
}

function writeUrlState() {
  const params = new URLSearchParams(location.search);
  for (const key of ["q", "kind", "type", "within", "country", "continent", "source", "ptype", "topic", "new", "unlisted", "saved", "sort"]) params.delete(key);
  const values = {
    q: st.q.trim(), kind: st.kind === "all" ? "" : st.kind, type: st.quickType, within: st.deadlineWindow,
    country: st.country, continent: st.continent, source: st.source, ptype: st.ptype, topic: st.topic,
    new: st.newOnly ? "1" : "", unlisted: st.unlisted ? "1" : "", saved: st.savedOnly ? "1" : "",
    sort: st.sort === "closing" ? "" : st.sort,
  };
  for (const [key, value] of Object.entries(values)) if (value) params.set(key, value);
  const query = params.toString();
  history.replaceState(null, "", location.pathname + (query ? "?" + query : "") + location.hash);
}

function syncReferenceControls() {
  if (!feed.items.length) return;
  const country = $("country");
  if (!country.dataset.ready) {
    const countries = [...new Set(feed.items.map(countryOf).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    country.innerHTML = '<option value="">All countries</option>' + countries.map(name => `<option value="${esc(name)}">${esc(name)}</option>`).join("");
    country.dataset.ready = "true";
  }
  $("q").value = st.q;
  $("typeFilter").value = st.quickType;
  country.value = st.country;
  $("deadlineWindow").value = st.deadlineWindow;
  $("sort").value = st.sort;
  $("source").value = st.source;
  $("newOnly").checked = st.newOnly;
  $("unlisted").checked = st.unlisted;
  $("savedOnly").checked = st.savedOnly;
  $("savedView").setAttribute("aria-pressed", String(st.savedOnly));
}

readUrlState();
const renderReferenceBase = render;
render = function (...args) {
  syncReferenceControls();
  const result = renderReferenceBase(...args);
  writeUrlState();
  return result;
};

for (const [id, key] of [["typeFilter", "quickType"], ["deadlineWindow", "deadlineWindow"], ["country", "country"]]) {
  $(id).addEventListener("change", e => {
    st[key] = e.target.value;
    if (key === "country") st.continent = "";
    reset();
  });
}

addEventListener("popstate", () => { readUrlState(); st.shown = PAGE; render(); });

function icalEscape(value) {
  return String(value || "").replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}
function icalDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10).replace(/-/g, "");
}
function foldIcalLine(line) {
  const encoder = new TextEncoder();
  const parts = [];
  let part = "", bytes = 0;
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (bytes + size > 75) { parts.push(part); part = " " + char; bytes = 1 + size; }
    else { part += char; bytes += size; }
  }
  parts.push(part);
  return parts.join("\r\n");
}
function downloadCalendar() {
  const items = filtered(false).filter(it => it.deadline && Date.parse(it.deadline) >= Date.now());
  if (!items.length) {
    $("calendarStatus").textContent = "No upcoming deadlines match the current filters.";
    return;
  }
  const events = items.map(it => {
    const start = icalDate(it.deadline);
    const endDate = new Date(Date.parse(it.deadline) + 864e5);
    const end = icalDate(endDate);
    const description = [it.source_name, it.location, it.url].filter(Boolean).join("\n");
    return [
      "BEGIN:VEVENT", `UID:${icalEscape(it.id)}@geoacademic.app`,
      `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`,
      `DTSTART;VALUE=DATE:${start}`, `DTEND;VALUE=DATE:${end}`,
      `SUMMARY:${icalEscape("Deadline: " + it.title)}`, `DESCRIPTION:${icalEscape(description)}`,
      "END:VEVENT",
    ].join("\r\n");
  });
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Geo Radar//Deadlines//EN", "CALSCALE:GREGORIAN", ...events.flatMap(event => event.split("\r\n")), "END:VCALENDAR"];
  const content = lines.map(foldIcalLine).join("\r\n") + "\r\n";
  const url = URL.createObjectURL(new Blob([content], { type: "text/calendar;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url; link.download = "geo-radar-deadlines.ics"; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $("calendarStatus").textContent = `${items.length} deadline${items.length === 1 ? "" : "s"} downloaded as a calendar file.`;
}
$("calendar").addEventListener("click", downloadCalendar);
$("savedView").addEventListener("click", () => { st.savedOnly = !st.savedOnly; reset(); });

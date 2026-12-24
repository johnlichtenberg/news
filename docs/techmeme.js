// Techmeme tab helpers (pure functions, also used by the page tests).
export const TM_SECTIONS = ["Top News", "More News", "Earlier Picks"];

const httpUrl = (u) => typeof u === "string" && /^https?:\/\/[^\s"'<>]+$/i.test(u) && u.length <= 2000;

// Where a Techmeme link opens. Outlets Arlington's ProQuest carries (marked "lib" by the relay) go through
// /resolve, which opens the library copy or falls back to the publisher page. Everything else opens directly.
export function tmHref(link, relay, clusterDate) {
  if (!link || !httpUrl(link.url)) return "";
  if (!link.lib) return link.url;
  const q = new URLSearchParams({ url: link.url, title: String(link.title || "").slice(0, 400) });
  const d = link.date || clusterDate || "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) q.set("date", d);
  return relay + "/resolve?" + q.toString();
}

export function tmPermalink(id) {
  const m = /^(\d{6})p(\d{1,3})$/.exec(String(id || ""));
  return m ? "https://www.techmeme.com/" + m[1] + "/p" + m[2] + "#a" + id : "https://www.techmeme.com/";
}

// Keep only well-formed clusters from the relay response.
export function tmClusters(data) {
  const out = [];
  for (const c of (data && Array.isArray(data.clusters) ? data.clusters : [])) {
    if (!c || !c.lead || !httpUrl(c.lead.url) || !c.lead.title) continue;
    out.push({ section: TM_SECTIONS.includes(c.section) ? c.section : "Top News", lead: c.lead,
      more: (Array.isArray(c.more) ? c.more : []).filter((m) => m && httpUrl(m.url) && m.title) });
  }
  return out;
}

export function tmFilter(clusters, q) {
  const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return clusters;
  const text = (it) => [it.source, it.title, it.summary, ...(it.related || []).map((r) => r.source + " " + r.title)].join(" ").toLowerCase();
  return clusters.filter((c) => {
    const t = [c.lead, ...c.more].map(text).join(" ");
    return words.every((w) => t.includes(w));
  });
}

export function tmDiscussionSummary(discussion) {
  if (!discussion || typeof discussion !== "object") return [];
  return Object.entries(discussion)
    .filter(([, v]) => v && Number(v.count) > 0)
    .map(([label, v]) => ({ label, count: Number(v.count), links: (Array.isArray(v.links) ? v.links : []).filter((l) => l && httpUrl(l.url)) }));
}

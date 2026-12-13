// Minimal parser for ProQuest RSS alert feeds. Keeps only each item's headline, date and article link,
// as plain text. Never reads descriptions, abstracts, or full text.
import { LIBRARY_LOGIN, PROQUEST_ACCOUNT } from "./feeds.js";
import { isSpanishTitle } from "./lang.js";

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "\u2019", lsquo: "\u2018",
  rdquo: "\u201d", ldquo: "\u201c", mdash: "\u2014", ndash: "\u2013", hellip: "\u2026", eacute: "\u00e9" };

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    }
    const v = NAMED[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

// Plain text: unwrap CDATA, decode, strip any markup, decode again (double-encoded feeds), collapse spaces.
export function plainText(raw, max = 500) {
  if (!raw) return "";
  let s = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  s = decodeEntities(s);
  s = s.replace(/<(script|style)[\s\S]*?<\/\1\s*>/gi, " ").replace(/<[^>]*>/g, " ");
  s = decodeEntities(s).replace(/[<>]/g, "");
  s = s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (s.length > max) s = s.slice(0, max - 1).replace(/\s+\S*$/, "") + "\u2026";
  return s;
}

const TAG_RES = new Map();
function tag(block, name) {
  let re = TAG_RES.get(name);
  if (!re) { re = new RegExp("<" + name + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + name + "\\s*>", "i"); TAG_RES.set(name, re); }
  const m = block.match(re);
  return m ? m[1] : "";
}

// --- ProQuest RSS alerts -----------------------------------------------------
// Items carry the headline (prefixed "ProQuest:"), a date-only pubDate ("Nov 18, 2026"), and a link to the
// article's docview page behind the library proxy. Items are returned in the feed's own order.
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

const etDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
// Item date as an ET calendar day (YYYY-MM-DD). ProQuest has sent both "Nov 18, 2026" and RFC 822 timestamps
// ("Thu, 19 Nov 2026 00:21:56 GMT"); a timestamp is converted to the ET day it falls on.
export function proquestDate(raw) {
  const s = plainText(raw, 60);
  if (/^[A-Za-z]{3},\s+\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\s+\d{1,2}:\d{2}/.test(s)) {
    const t = Date.parse(s);
    return Number.isFinite(t) ? etDay.format(t) : null;
  }
  const m = s.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (!m || !MONTHS[m[1].toLowerCase()]) return null;
  const mo = MONTHS[m[1].toLowerCase()], d = +m[2], y = +m[3];
  if (d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// Full pubDate timestamp as ISO (UTC), only when the feed gives a time (RFC 822); otherwise null. Never invented.
export function proquestTs(raw) {
  const s = plainText(raw, 60);
  if (!/^[A-Za-z]{3},\s+\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\s+\d{1,2}:\d{2}/.test(s)) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

// Exact article link in the library proxy form: login?url=https://www.proquest.com/docview/<id>?accountid=57895
export function proquestLink(raw) {
  const s = plainText(raw, 2000);
  let u;
  try { u = new URL(s); } catch { return ""; }
  let inner = s;
  if (u.hostname === "library.access.arlingtonva.us" && u.pathname === "/login") {
    inner = s.slice(s.indexOf("url=") + 4);
    if (s.indexOf("url=") < 0) return "";
    if (/^https?%3a/i.test(inner)) { try { inner = decodeURIComponent(inner); } catch { return ""; } }
  }
  const m = inner.match(/^https?:\/\/(?:www|search)\.proquest\.com\/(?:[a-z0-9]+\/)?docview\/(\d{3,15})(?:[/?#]|$)/i);
  if (!m) return "";
  return `${LIBRARY_LOGIN}https://www.proquest.com/docview/${m[1]}?accountid=${PROQUEST_ACCOUNT}`;
}

// known (optional Set of docview ids already stored): those items are skipped before any other work, but still
// count toward the limit and the duplicate check, so the rest of the result is the same as without it.
// out.skipped says how many were skipped that way.
export function parseProquest(xml, feed, limit = 100, known = null) {
  const out = [], seen = new Set();
  let skipped = 0;
  const items = String(xml || "").match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item\s*>/gi) || [];
  for (const block of items) {
    if (out.length + skipped >= limit) break;
    const link = proquestLink(tag(block, "link"));
    if (!link) continue; // skips the "View ProQuest search results" item
    if (known && !seen.has(link)) {
      const id = /\/docview\/(\d+)/.exec(link);
      if (id && known.has(id[1])) { seen.add(link); skipped++; continue; }
    }
    let title = plainText(tag(block, "title"), 600).replace(/^ProQuest:\s*/i, "");
    if (feed.subheadSep && title.includes(feed.subheadSep)) title = title.slice(0, title.indexOf(feed.subheadSep)).trim();
    if (title.length > 300) title = title.slice(0, 299).replace(/\s+\S*$/, "") + "\u2026";
    if (!title) continue;
    if (feed.excludeSpanish && isSpanishTitle(title)) continue; // NYT en Español
    if (seen.has(link)) continue;
    seen.add(link);
    const pub = tag(block, "pubDate"), ts = proquestTs(pub);
    out.push({ paper: feed.paper, title, date: proquestDate(pub), ...(ts ? { ts } : {}), link });
  }
  Object.defineProperty(out, "skipped", { value: skipped, enumerable: false });
  return out;
}

// Items a feed must never show (NYT en Español for the NYT feed). Used on live, stored and served items.
export const keepItem = (feed) => (it) => !(feed && feed.excludeSpanish && isSpanishTitle(it && it.title));

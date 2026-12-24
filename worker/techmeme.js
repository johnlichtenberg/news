// Imports for the resolve providers.
import { loadJar, saveJar, ezproxyLogin, takeQuota, looksLikeChallenge, looksLikeLogin, looksLikeExpired,
  libraryLink, UA as PQ_UA, PQ_HOST, cookieHeader as cookieHeaderOf, collectCookies as collectOf,
  parseSearchForm, buildSearchBody } from "./proquest.js";
import { PROQUEST_ACCOUNT } from "./feeds.js";
import { pubKey } from "./ingest.js";
import { monthOf, prevMonth } from "./history.js";
import { normTitle, slugKey, quickSlug, fetchSitemapText, NEWS_SITEMAPS } from "./sections.js";
import { rlookKey } from "./ingest.js";

// Techmeme front page -> compact cluster JSON for the News page's Techmeme tab.
// The front page (~420 KB) is fetched on demand by GET /techmeme when the stored snapshot is older than
// 15 minutes (lazy refresh; no extra cron trigger). KV is written only when the parsed snapshot changes.
// Every article link keeps its publisher URL; links from outlets Arlington's ProQuest carries are marked
// "lib" so the page opens them through GET /resolve (library copy) instead.

export const TM_URL = "https://www.techmeme.com/";
export const TM_KEY = "tm:snap";
export const TM_FRESH_MS = 15 * 60 * 1000;
export const TM_RETRY_MS = 5 * 60 * 1000;
export const TM_MAX_RELATED = 12;
export const TM_MAX_DISCUSSION = 4;
const TM_UA = "Mozilla/5.0 (compatible; news-feeds-relay personal reader)";

// ---------------------------------------------------------------- entities
const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ldquo: "\u201c", rdquo: "\u201d", lsquo: "\u2018",
  rsquo: "\u2019", mdash: "\u2014", ndash: "\u2013", hellip: "\u2026", copy: "\u00a9", eacute: "\u00e9", euro: "\u20ac", bull: "\u2022", uuml: "\u00fc", aacute: "\u00e1",
  imacr: "\u012b", Eacute: "\u00c9", rarr: "\u2192", pound: "\u00a3", ouml: "\u00f6", deg: "\u00b0", ccedil: "\u00e7",
  bdquo: "\u201e", agrave: "\u00e0", zwj: "" };
export function decodeEntities(s) {
  const str = String(s || "");
  if (str.indexOf("&") < 0) return str;
  return str.replace(/&(#x?[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return Object.prototype.hasOwnProperty.call(NAMED, e) ? NAMED[e] : m;
  });
}
const textOf = (h) => decodeEntities(String(h || "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------- outlets
// Arlington Public Library ProQuest publications (pubids from ProQuest's title lists, Dec 2026).
// ft.com is deliberately absent: Arlington's Financial Times is embargoed 30 days.
export const LIBRARY_OUTLETS = [
  { pub: "NYT", name: "New York Times", hosts: ["nytimes.com"], pubids: ["2037333", "11561", "45131"] },
  { pub: "WSJ", name: "Wall Street Journal", hosts: ["wsj.com"], pubids: ["105983", "10482", "45902"] },
  { pub: "WAPO", name: "Washington Post", hosts: ["washingtonpost.com"], pubids: ["2042186", "10327"] },
  { pub: "BARRONS", name: "Barron's", hosts: ["barrons.com"], pubids: ["2048938", "10337"] },
  { pub: "BI", name: "Business Insider", hosts: ["businessinsider.com"], pubids: ["4682314"] },
  { pub: "ECONOMIST", name: "The Economist", hosts: ["economist.com"], pubids: ["366256"] },
];

export function hostOf(url) {
  const m = /^https?:\/\/([^\/?#]+)/i.exec(String(url || ""));
  return m ? m[1].toLowerCase().replace(/:\d+$/, "").replace(/^www\d?\./, "") : "";
}

export function libraryOutletFor(url) {
  const h = hostOf(url);
  if (!h) return null;
  for (const o of LIBRARY_OUTLETS) for (const d of o.hosts) if (h === d || h.endsWith("." + d)) return o;
  return null;
}

export function safeHttpUrl(url, max = 2000) {
  const s = String(url || "").trim();
  if (!s || s.length > max || !/^https?:\/\/[^\s"'<>]+$/i.test(s)) return "";
  return s;
}

// ---------------------------------------------------------------- parser
function citeOf(seg) {
  const m = /<CITE>([\s\S]*?)<\/CITE>/.exec(seg);
  if (!m) return { source: "", author: "" };
  const t = textOf(m[1]).replace(/:\s*$/, "");
  const slash = t.lastIndexOf(" / ");
  if (slash >= 0) return { source: t.slice(slash + 3).trim(), author: t.slice(0, slash).trim() };
  return { source: t, author: "" };
}

function linkEntry(cite, href, label) {
  const url = safeHttpUrl(decodeEntities(href));
  if (!url) return null;
  const c = textOf(cite).replace(/:\s*$/, "");
  const slash = c.lastIndexOf(" / ");
  const e = { source: slash >= 0 ? c.slice(slash + 3).trim() : c, url, title: textOf(label).slice(0, 160) };
  if (slash >= 0) e.author = c.slice(0, slash).trim();
  const o = libraryOutletFor(url);
  if (o) e.lib = o.pub;
  return e;
}

function parseItem(seg) {
  const pml = (/pml="([^"]+)"/.exec(seg) || [])[1] || "";
  const { source, author } = citeOf(seg);
  const h = /CLASS="ourh" HREF="([^"]+)"[^>]*>([\s\S]*?)<\/A>/.exec(seg);
  const url = h ? safeHttpUrl(decodeEntities(h[1])) : "";
  const title = h ? textOf(h[2]) : "";
  if (!url || !title) return null;
  let summary = "";
  const ii = /<DIV CLASS="ii">([\s\S]*?)<\/DIV>/.exec(seg);
  if (ii) {
    const t = textOf(ii[1]);
    const at = t.indexOf(" \u2014 ");
    if (at >= 0) summary = t.slice(at + 3).trim().replace(/^-\s*/, "").slice(0, 320);
  }
  const L = /<STRONG CLASS="(L\d)"/.exec(seg);
  const item = { id: pml, source, title, url };
  if (author) item.author = author;
  if (summary) item.summary = summary;
  if (L) item.level = L[1];
  const o = libraryOutletFor(url);
  if (o) item.lib = o.pub;
  // Expanded block (hidden on Techmeme): related headlines with titles, and discussion posts.
  const ex = seg.indexOf('STYLE="display: none;"');
  const related = [], discussion = {};
  if (ex >= 0) {
    const body = seg.slice(ex);
    const parts = body.split(/<DIV CLASS="drhed">/);
    for (let p = 1; p < parts.length; p++) {
      const part = parts[p];
      const label = textOf(part.slice(0, part.indexOf("</DIV>"))).replace(/:$/, "");
      const entries = [];
      for (const d of part.matchAll(/<DIV CLASS="di"><CITE>([\s\S]*?)<\/CITE>\s*&nbsp;\s*<A HREF="([^"]+)"[^>]*>([\s\S]*?)<\/A>/g)) {
        const e = linkEntry(d[1], d[2], d[3]);
        if (e) entries.push(e);
      }
      if (!entries.length) continue;
      if (label === "More") related.push(...entries);
      else discussion[label] = entries;
    }
  }
  if (related.length) {
    item.relatedCount = related.length;
    item.related = related.slice(0, TM_MAX_RELATED);
  }
  const labels = Object.keys(discussion);
  if (labels.length) {
    item.discussion = {};
    for (const k of labels) item.discussion[k] = { count: discussion[k].length, links: discussion[k].slice(0, TM_MAX_DISCUSSION) };
  }
  return item;
}

export function parseTechmeme(html) {
  const s = String(html || "");
  const heads = [];
  for (const m of s.matchAll(/<H2[^>]*>([\s\S]*?)<\/H2>/g)) heads.push([m.index, textOf(m[1])]);
  const sectionAt = (p) => { let cur = ""; for (const [i, hd] of heads) { if (i < p) cur = hd; else break; } return cur; };
  const starts = [...s.matchAll(/<DIV CLASS="(?:last )?item" ID="(\d+i\d+)"[^>]*>/g)];
  const clusters = [];
  const byCluster = new Map();
  const keep = new Set(["Top News", "More News", "Earlier Picks"]);
  for (let k = 0; k < starts.length; k++) {
    const m = starts[k];
    const section = sectionAt(m.index);
    if (!keep.has(section)) continue;
    const end = k + 1 < starts.length ? starts[k + 1].index : s.length;
    const item = parseItem(s.slice(m.index, end));
    if (!item) continue;
    const [c, i] = m[1].split("i").map(Number);
    const day = /^(\d{2})(\d{2})(\d{2})p/.exec(item.id);
    if (day) item.date = "20" + day[1] + "-" + day[2] + "-" + day[3];
    else if (byCluster.has(c) && byCluster.get(c).lead.date) item.date = byCluster.get(c).lead.date;
    // Related links carry their cluster's date so /resolve can reject look-alike stories from other years.
    if (item.date) for (const r of item.related || []) if (!r.date) r.date = item.date;
    if (i === 1 || !byCluster.has(c)) {
      const cl = { section, lead: item, more: [] };
      byCluster.set(c, cl);
      clusters.push(cl);
    } else byCluster.get(c).more.push(item);
  }
  const updated = textOf((/<DIV ID="thisdate">\s*<SPAN[^>]*>([^<]+)</.exec(s) || [])[1] || "");
  return { updated, clusters };
}

// FNV-1a over the JSON text, hex.
export function hashText(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}

// ---------------------------------------------------------------- snapshot storage
// tm:snap = "<meta json>\n<body json>". The body is served as stored bytes (no parse on a warm hit).
export function packSnapshot(meta, body) { return JSON.stringify(meta) + "\n" + body; }
export function unpackSnapshot(text) {
  if (typeof text !== "string" || !text) return null;
  const nl = text.indexOf("\n");
  if (nl < 0) return null;
  let meta;
  try { meta = JSON.parse(text.slice(0, nl)); } catch { return null; }
  const body = text.slice(nl + 1);
  if (!meta || typeof meta !== "object" || !body) return null;
  return { meta, body };
}

const memo = { snap: null, checkedAt: 0, failedAt: 0, inflight: null };
export const _tm = { memo, reset() { memo.snap = null; memo.checkedAt = 0; memo.failedAt = 0; memo.inflight = null; } };

async function loadSnapshot(kv) {
  if (memo.snap) return memo.snap;
  if (!kv) return null;
  try {
    const s = unpackSnapshot(await kv.get(TM_KEY));
    if (s) memo.snap = s;
    return s;
  } catch { return null; }
}

export async function fetchTechmeme(fetchImpl = fetch) {
  const r = await fetchImpl(TM_URL, {
    headers: { "User-Agent": TM_UA, "Accept": "text/html", "Accept-Encoding": "identity" },
  });
  if (!r.ok) throw new Error("techmeme " + r.status);
  return await r.text();
}

// Fetch + parse + store if changed. Returns the current snapshot (old one if the fetch failed).
export async function refreshTechmeme(env, now = Date.now(), fetchImpl = fetch) {
  const kv = env && env.NEWS_HISTORY;
  const prev = await loadSnapshot(kv);
  try {
    const html = await fetchTechmeme(fetchImpl);
    const parsed = parseTechmeme(html);
    if (!parsed.clusters.length) throw new Error("no clusters");
    const body = JSON.stringify({ ok: true, source: "techmeme", updated: parsed.updated, clusters: parsed.clusters });
    const hash = hashText(body);
    memo.checkedAt = now;
    memo.failedAt = 0;
    if (prev && prev.meta.hash === hash) {
      // Unchanged: no KV write. Remember when Techmeme last confirmed it, in this isolate only.
      const snap = { meta: { ...prev.meta, checked: now }, body: prev.body };
      memo.snap = snap;
      return { snap, changed: false };
    }
    const meta = { hash, at: now, checked: now };
    if (kv) { try { await kv.put(TM_KEY, packSnapshot(meta, body)); } catch { /* served anyway */ } }
    const snap = { meta, body };
    memo.snap = snap;
    return { snap, changed: true };
  } catch (e) {
    memo.failedAt = now;
    return { snap: prev, changed: false, error: String((e && e.message) || e).slice(0, 80) };
  }
}

// GET /techmeme: the stored snapshot. When it is older than 15 minutes, a stored snapshot is returned at once and
// refreshed afterwards (stale-while-revalidate, via ctx.waitUntil); with no snapshot yet, the refresh runs inline.
// If the Techmeme fetch fails, the last snapshot is served marked "stale".
export async function techmemeResponse(env, ctx, now = Date.now(), fetchImpl = fetch) {
  let snap = await loadSnapshot(env && env.NEWS_HISTORY);
  let error = "";
  const checked = Math.max(memo.checkedAt, snap ? Number(snap.meta.checked || snap.meta.at || 0) : 0);
  const failedRecently = memo.failedAt && now - memo.failedAt < TM_RETRY_MS;
  const due = (!snap || now - checked >= TM_FRESH_MS) && !failedRecently;
  if (due && snap && ctx && typeof ctx.waitUntil === "function") {
    // Mark checked now so requests arriving during the refresh do not start another one.
    memo.checkedAt = now;
    if (!memo.inflight) memo.inflight = refreshTechmeme(env, now, fetchImpl).finally(() => { memo.inflight = null; });
    ctx.waitUntil(memo.inflight);
  } else if (due) {
    if (!memo.inflight) memo.inflight = refreshTechmeme(env, now, fetchImpl).finally(() => { memo.inflight = null; });
    const r = await memo.inflight;
    snap = r.snap || snap;
    error = r.error || "";
  } else if (memo.failedAt && snap && now - checked >= TM_FRESH_MS) error = "recent failure";
  if (!snap) return { status: 503, body: JSON.stringify({ ok: false, error: error || "techmeme unavailable", clusters: [] }) };
  let body = snap.body;
  if (error) body = body.slice(0, -1) + ',"stale":true}';
  return { status: 200, body };
}

// ---------------------------------------------------------------- resolve (library copy of a paywalled link)
// GET /resolve?url=<article>&title=<headline>&date=<YYYY-MM-DD> is a top-level navigation from the Techmeme tab.
// It 302s to the Arlington library copy when a provider finds the article, otherwise to the original URL, so the
// reader is never left at a dead end. Providers implement one interface, so another library (Alexandria's Gale,
// DC's NewsBank) can be added by appending to PROVIDERS:
//   { id, covers(outlet) -> bool, async find(env, { outlet, url, title, date, now }) -> { id, library } | null }

export const RES_PREFIX = "res4:"; // res:/res2: held misses cached before exact-headline matching
export const RES_HIT_TTL_S = 7 * 24 * 3600;
export const RES_MISS_TTL_S = 3 * 3600;
export const RES_MIN_SCORE = 0.4;
// When the real publisher headline is known, a non-exact match must be very close (headline edited after ingest).
export const REAL_FUZZY_MIN = 0.75;

const STOP = new Set(("a an the and or but of to in on for with at by from as is are was were be been it its this that these those " +
  "says said say will would could should can may might has have had do does did not no new after before over into about than then " +
  "their they them he she his her we our you your us who what which how why when where more most some any all also just up out " +
  "report reports according sources source amid vs via per one two first").split(" "));

const stem = (w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

export function titleTokens(s) {
  const out = [];
  const seen = new Set();
  for (const w of String(s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9]+/)) {
    if (!w || STOP.has(w)) continue;
    if (w.length < 3 && !/\d/.test(w)) continue;
    const t = stem(w);
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

// Similarity of a candidate headline to the Techmeme headline: the share of the candidate's words found in the
// Techmeme text, and the share of the Techmeme words found in the candidate, combined as their harmonic mean (F1).
// Words are weighted toward longer (rarer) words. Fewer than two shared words can never pass the threshold.
export function titleScore(want, cand) {
  const a = titleTokens(want);
  const b = titleTokens(cand);
  if (!a.length || !b.length) return 0;
  const A = new Set(a), B = new Set(b);
  const w = (x) => Math.min(x.length, 10);
  let hitB = 0, totB = 0, hitA = 0, totA = 0, hits = 0;
  for (const x of b) { totB += w(x); if (A.has(x)) { hitB += w(x); hits++; } }
  for (const x of a) { totA += w(x); if (B.has(x)) hitA += w(x); }
  if (hits < 2) return Math.min(hitB / totB, 0.3);
  const p = hitB / totB, r = hitA / totA;
  return p + r > 0 ? (2 * p * r) / (p + r) : 0;
}

const dayNum = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || "")); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : null; };

export function dateAdjust(want, cand) {
  const a = dayNum(want), b = dayNum(cand);
  if (a == null || b == null) return 0;
  const d = Math.abs(a - b);
  if (d <= 1) return 0.08;
  if (d <= 3) return 0;
  if (d <= 7) return -0.1;
  return -0.35;
}

export const FUZZY_MAX_DAYS = 4;
export const EXACT_MAX_DAYS = 3;
// True when the candidate date is unknown or within maxDays of the wanted date.
export function dateNear(want, cand, maxDays) {
  const a = dayNum(want), b = dayNum(cand);
  if (a == null || b == null) return true;
  return Math.abs(a - b) <= maxDays;
}

export function bestMatch(want, date, candidates, outlet, minScore = RES_MIN_SCORE) {
  let best = null;
  for (const c of candidates || []) {
    if (!c || !c.id || !c.title) continue;
    if (outlet && c.pub && c.pub !== outlet.pub) continue;
    // Fuzzy matches must be from about the same days: a look-alike headline from another week (or year) never passes.
    if (!dateNear(date, c.date, FUZZY_MAX_DAYS)) continue;
    let score = titleScore(want, c.title);
    score += dateAdjust(date, c.date);
    if (!best || score > best.score) best = { ...c, score };
  }
  return best && best.score >= minScore ? best : null;
}

const CALENDAR = new Set(("january february march april june july august september october november december jan feb mar apr jun jul " +
  "aug sep sept oct nov dec monday tuesday wednesday thursday friday saturday sunday yesterday today tomorrow ytd").split(" "));

// Distinctive search words: proper nouns and long words first.
export function searchTerms(title, max = 4) {
  const raw = String(title || "");
  const caps = new Set();
  for (const m of raw.matchAll(/\b[A-Z][A-Za-z0-9]*/g)) caps.add(stem(m[0].toLowerCase()));
  const seen = new Set();
  const toks = [];
  for (const w of raw.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9]+/)) {
    if (!w || STOP.has(w) || seen.has(w) || !/^[a-z0-9]+$/.test(w)) continue;
    if (CALENDAR.has(w) || CALENDAR.has(stem(w)) || /^\d{1,3}$/.test(w)) continue;
    if (w.length < 3 && !/\d/.test(w)) continue;
    seen.add(w);
    toks.push(w);
  }
  const ranked = toks.map((w, i) => ({ w, i, r: (caps.has(stem(w)) ? 100 : 0) + Math.min(w.length, 12) + (/\d/.test(w) ? 3 : 0) }));
  ranked.sort((x, y) => y.r - x.r || x.i - y.i);
  return ranked.slice(0, max).map((x) => x.w);
}

export function normalizeArticleUrl(url) {
  const s = safeHttpUrl(url);
  if (!s) return "";
  try {
    const u = new URL(s);
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) if (/^(st|reflink|unlocked_article_code|mod|smid|smtyp)$/i.test(k) || /^utm_/i.test(k)) u.searchParams.delete(k);
    return u.href;
  } catch { return ""; }
}


// ---- real publisher headline ---------------------------------------------------
const PUBLISHER_SUFFIX = /\s+(?:[-|\u2013\u2014])\s+(?:The New York Times|NYTimes\.com|WSJ|The Wall Street Journal|The Washington Post|Washington Post|Barron's|Barrons\.com|Business Insider|Insider|The Economist|Economist\.com)\s*$/i;

export function stripPublisherSuffix(t) {
  let s = String(t || "").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 2; i++) s = s.replace(PUBLISHER_SUFFIX, "").trim();
  return s;
}

const attrOf = (tag, name) => {
  const m = new RegExp("\\s" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')", "i").exec(tag);
  return m ? (m[1] !== undefined ? m[1] : m[2]) : "";
};

// og:title, else twitter:title, else <title>, from the article page's <head>. "" when nothing usable.
export function headlineFromHtml(html) {
  const s = String(html || "");
  const end = s.search(/<\/head\s*>/i);
  const head = end > 0 ? s.slice(0, end) : s.slice(0, 65536);
  const metas = head.match(/<meta\b[^>]*>/gi) || [];
  const pick = (key) => {
    for (const tag of metas) {
      const k = (attrOf(tag, "property") || attrOf(tag, "name")).toLowerCase();
      if (k === key) { const v = decodeEntities(attrOf(tag, "content")).trim(); if (v) return v; }
    }
    return "";
  };
  let t = pick("og:title") || pick("twitter:title");
  if (!t) { const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head); t = m ? decodeEntities(m[1]).trim() : ""; }
  t = stripPublisherSuffix(t);
  if (!t || /^(just a moment|access denied|nytimes\.com|wsj\.com|barrons\.com|economist\.com|washingtonpost\.com|businessinsider\.com)\.{0,3}$/i.test(t)) return "";
  return t.slice(0, 300);
}

export const HEAD_BYTES = 65536;
export const HEAD_TIMEOUT_MS = 3500;
const HEAD_FETCH_PUBS = new Set(["WAPO", "BI"]); // NYT, WSJ, Barron's and The Economist refuse non-browser clients (401/403).

// Fetch the start of the article page and read its headline. Never throws; "" on any refusal or timeout.
export async function fetchPublisherHeadline(url, fetchImpl = fetch) {
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), HEAD_TIMEOUT_MS) : null;
  try {
    const r = await fetchImpl(url, { headers: { "User-Agent": PQ_UA, "Accept": "text/html", "Accept-Encoding": "identity",
      "Range": "bytes=0-" + (HEAD_BYTES - 1) }, redirect: "follow", ...(ctrl ? { signal: ctrl.signal } : {}) });
    if (!r.ok && r.status !== 206) return "";
    let text = "";
    if (r.body && typeof r.body.getReader === "function") {
      const reader = r.body.getReader();
      const dec = new TextDecoder("utf-8");
      let n = 0;
      while (n < HEAD_BYTES) {
        const { done, value } = await reader.read();
        if (done) break;
        n += value.byteLength;
        text += dec.decode(value, { stream: true });
        if (/<\/head\s*>/i.test(text)) break;
      }
      text += dec.decode();
      try { await reader.cancel(); } catch { /* ignore */ }
    } else text = (await r.text()).slice(0, HEAD_BYTES);
    return headlineFromHtml(text);
  } catch { return ""; }
  finally { if (timer) clearTimeout(timer); }
}

// NYT/WSJ: url slug -> normalized real headline, from the recent sitemap catalog the catalog crons keep (rlook:<paper>).
export function catalogHeadline(rlookText, slug) {
  const want = slugKey(slug);
  if (!want || typeof rlookText !== "string") return null;
  let start = rlookText.indexOf("\n") + 1;
  while (start > 0 && start < rlookText.length) {
    let end = rlookText.indexOf("\n", start);
    if (end < 0) end = rlookText.length;
    const line = rlookText.slice(start, end);
    const t1 = line.indexOf("\t");
    if (t1 > 0) {
      const t2 = line.indexOf("\t", t1 + 1);
      const sk = line.slice(t1 + 1, t2 < 0 ? line.length : t2);
      if (sk === want) {
        const t3 = t2 < 0 ? -1 : line.indexOf("\t", t2 + 1);
        const t4 = t3 < 0 ? -1 : line.indexOf("\t", t3 + 1);
        return { key: line.slice(0, t1), date: t4 >= 0 ? line.slice(t4 + 1).trim() : "" };
      }
    }
    start = end + 1;
  }
  return null;
}

// Fallback when the catalog does not have the slug: scan the paper's public news sitemap for this URL.
export function sitemapHeadline(xml, url, paper) {
  const slug = quickSlug(url, paper);
  if (!slug) return null;
  const s = String(xml || "");
  let at = s.indexOf(slug);
  while (at >= 0) {
    const bs = s.lastIndexOf("<url", at);
    const end = s.indexOf("</url>", at);
    const block = s.slice(bs < 0 ? at : bs, end < 0 ? undefined : end);
    const loc = /<loc>([^<]*)<\/loc>/i.exec(block);
    if (loc && quickSlug(decodeEntities(loc[1].trim()), paper) === slug) {
      const t = /<news:title>([\s\S]*?)<\/news:title>/i.exec(block);
      const d = /<news:publication_date>([^<]*)</i.exec(block);
      if (t) return { title: decodeEntities(t[1].replace(/<!\[CDATA\[|\]\]>/g, "")).trim(), date: d ? d[1].slice(0, 10) : "" };
    }
    at = s.indexOf(slug, at + slug.length);
  }
  return null;
}

export async function realHeadline(env, outlet, url) {
  const kv = env && env.NEWS_HISTORY;
  if (outlet.pub === "NYT" || outlet.pub === "WSJ") {
    const slug = quickSlug(url, outlet.pub);
    if (kv) {
      try {
        const hit = catalogHeadline(await kv.get(rlookKey(outlet.pub), "text"), slug);
        if (hit && hit.key) return { key: hit.key, title: hit.key, date: hit.date, src: "catalog" };
      } catch { /* try the sitemap */ }
    }
    try {
      const xml = await fetchSitemapText(NEWS_SITEMAPS[outlet.pub]);
      const hit = sitemapHeadline(xml, url, outlet.pub);
      if (hit && hit.title) return { key: normTitle(hit.title), title: hit.title, date: hit.date, src: "sitemap" };
    } catch { /* no real headline */ }
    return null;
  }
  if (HEAD_FETCH_PUBS.has(outlet.pub)) {
    const t = await fetchPublisherHeadline(url);
    if (t) return { key: normTitle(t), title: t, date: "", src: "head" };
  }
  return null;
}

// Exact normalized-title match (sections.js normTitle), same outlet, within EXACT_MAX_DAYS when both dates are known.
export function exactMatch(key, date, candidates, outlet) {
  if (!key) return null;
  let best = null;
  for (const c of candidates || []) {
    if (!c || !c.id || !c.title) continue;
    if (outlet && c.pub && c.pub !== outlet.pub) continue;
    if (!dateNear(date, c.date, EXACT_MAX_DAYS)) continue;
    const k = normTitle(c.title);
    const bare = normTitle(String(c.title).replace(/^[^:]{2,40}:\s+/, ""));
    // ProQuest often appends a subhead or deck ("Headline; Plus, ...", "Headline. Deck sentence...").
    const pfx = key.split(" ").length >= 4 && (k.startsWith(key + " ") || bare.startsWith(key + " "));
    if (k !== key && bare !== key && !pfx) continue;
    const a = dayNum(date), b = dayNum(c.date);
    const dist = a != null && b != null ? Math.abs(a - b) : 9;
    if (!best || dist < best.dist || (dist === best.dist && Number(c.id) > Number(best.id))) best = { ...c, dist };
  }
  return best;
}

// Words from the URL slug, added to the Techmeme text for fuzzy fallback scoring and search.
export function slugText(url, pub) {
  try { return slugKey(quickSlug(url, pub)); } catch { return ""; }
}

// Stored NYT/WSJ headlines (pub:<feed>:<month>, kept current by the feed crons). A match here costs no ProQuest search.
async function storedPaperCandidates(kv, outlet) {
  if (!kv || (outlet.pub !== "NYT" && outlet.pub !== "WSJ")) return [];
  const feed = outlet.pub === "WSJ" ? "wsj-proquest" : "nyt-proquest";
  const m = monthOf(Date.now());
  const texts = await Promise.all([m, prevMonth(m)].map(async (mm) => { try { return await kv.get(pubKey(feed, mm), "text"); } catch { return null; } }));
  const out = [];
  for (const t of texts) {
    if (!t) continue;
    for (const x of t.matchAll(/"title":"((?:[^"\\]|\\.)*)","date":("[^"]*"|null)[^{}]*?"link":"[^"]*?docview(?:%2F|\/)(\d{3,15})/g)) {
      let title = x[1];
      if (title.includes("\\")) { try { title = JSON.parse('"' + title + '"'); } catch { /* keep */ } }
      out.push({ id: x[3], title, date: x[2] === "null" ? "" : x[2].slice(1, -1), pub: outlet.pub });
    }
  }
  return out;
}

const pqText = (h) => String(h || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&[a-z]+;/gi, " ").replace(/\s+/g, " ").trim();

export function outletOfCitation(cite) {
  const s = String(cite || "");
  if (/espa(ñ|n)ol/i.test(s)) return "";
  if (/wall street journal/i.test(s)) return "WSJ";
  if (/new york times/i.test(s)) return "NYT";
  if (/washington post/i.test(s)) return "WAPO";
  if (/barron/i.test(s)) return "BARRONS";
  if (/\binsider\b/i.test(s)) return "BI";
  if (/\beconomist\b/i.test(s)) return "ECONOMIST";
  return "";
}

const MONTH3 = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };
// "Dec 24, 2026", "24 Dec 2026", "(Dec 23, 2026)" -> "2026-12-24".
export function citeDate(cite) {
  const s = String(cite || "");
  let m = /\b([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/.exec(s);
  let mo, d, y;
  if (m) { mo = MONTH3[m[1].toLowerCase()]; d = +m[2]; y = m[3]; }
  else {
    m = /\b(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})\b/.exec(s);
    if (!m) return "";
    mo = MONTH3[m[2].toLowerCase()]; d = +m[1]; y = m[3];
  }
  if (!mo || d < 1 || d > 31) return "";
  return y + "-" + mo + "-" + String(d).padStart(2, "0");
}

export function parseLibraryResults(html, max = 20) {
  let page = String(html || "");
  const at = page.search(/<ul\b[^>]*class="[^"]*\bresultItems\b/i);
  if (at >= 0) page = page.slice(at);
  const out = [], seen = new Set();
  for (const raw of page.split(/<li class="resultItem/i).slice(1)) {
    const block = raw.split(/<\/li>/i)[0] || raw;
    const id = (/docview\/(\d{3,15})/i.exec(block) || [])[1];
    if (!id || seen.has(id)) continue;
    const tm = /class="truncatedResultsTitle"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
    const title = pqText(tm ? tm[1] : "").replace(/\s*:\s*\[[^\]]+\]\s*$/, "");
    if (!title) continue;
    const hs = block.indexOf("resultHeader");
    const he = block.indexOf("results-item-usetools");
    const cite = pqText(block.slice(hs >= 0 ? hs : 0, he > 0 ? he : undefined));
    seen.add(id);
    const item = { id, title, pub: outletOfCitation(cite), date: citeDate(cite) };
    out.push({ id, title, pub: item.pub, date: item.date });

    if (out.length >= max) break;
  }
  return out;
}

async function pqFetch(url, jar, { method = "GET", body } = {}) {
  const h = { "User-Agent": PQ_UA, "Accept-Encoding": "identity" };
  const cookie = cookieHeaderOf(jar, url);
  if (cookie) h.Cookie = cookie;
  if (body) h["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8";
  const res = await fetch(url, { method, headers: h, body, redirect: "manual" });
  jar.splice(0, jar.length, ...collectOf(jar, res, url));
  return res;
}

async function followPq(url, jar, { method = "GET", body, max = 8 } = {}) {
  let u = url, m = method, b = body, last = null, text = "";
  for (let i = 0; i < max; i++) {
    last = await pqFetch(u, jar, { method: m, body: b });
    const loc = last.headers.get("Location");
    if (last.status >= 300 && last.status < 400 && loc) { u = new URL(loc, u).href; m = "GET"; b = undefined; continue; }
    text = await last.text();
    return { url: u, text };
  }
  return { url: u, text };
}

const expiredPage = (p) => looksLikeLogin(p.text) || looksLikeExpired(p.text, p.url);

// One Global Newsstream basic search restricted to the outlet's publication ids.
export async function proquestLibrarySearch(env, outlet, query, now = Date.now()) {
  const kv = env && env.NEWS_HISTORY;
  const user = env && env.LIB_USER, pin = env && env.LIB_PIN;
  if (!user || !pin) return { ok: false, error: "not configured", items: [] };
  const q = await takeQuota(kv, 2, now);
  if (!q.ok) return { ok: false, error: "quota", items: [] };
  let { jar } = await loadJar(kv);
  const login = async () => {
    const l = await ezproxyLogin(user, pin);
    if (l.ok) { jar = l.jar; try { await saveJar(kv, jar, Date.now()); } catch { /* ignore */ } }
    return l.ok;
  };
  if (!jar.length && !(await login())) return { ok: false, error: "login", items: [] };
  const run = async () => {
    const page = await followPq(PQ_HOST + "/globalnews/?accountid=" + PROQUEST_ACCOUNT, jar);
    if (looksLikeChallenge(page.text)) return { ok: false, error: "challenge" };
    if (expiredPage(page)) return { ok: false, expired: true };
    const form = parseSearchForm(page.text);
    if (!form || !form.action) return { ok: false, error: "no form" };
    const posted = await followPq(new URL(form.action, page.url).href, jar, { method: "POST", body: buildSearchBody(form, query) });
    if (looksLikeChallenge(posted.text)) return { ok: false, error: "challenge" };
    if (expiredPage(posted)) return { ok: false, expired: true };
    return { ok: true, items: parseLibraryResults(posted.text) };
  };
  let r = await run();
  if (r.expired) {
    if (!(await login())) return { ok: false, error: "login", items: [] };
    r = await run();
  }
  try { await saveJar(kv, jar, Date.now()); } catch { /* ignore */ }
  return r.ok ? r : { ok: false, error: r.error || "search failed", items: [] };
}

export const arlingtonProquest = {
  id: "arlington-proquest",
  covers: (outlet) => !!outlet && LIBRARY_OUTLETS.some((o) => o.pub === outlet.pub),
  async find(env, { outlet, url, title, date, now }) {
    const storedPaper = outlet.pub === "NYT" || outlet.pub === "WSJ";
    const stored = storedPaper ? await storedPaperCandidates(env && env.NEWS_HISTORY, outlet) : [];
    // 1. Real publisher headline -> exact normalized title match.
    let real = null;
    try { real = url ? await realHeadline(env, outlet, url) : null; } catch { real = null; }
    const prefix = "PUBID(" + outlet.pubids.join(" OR ") + ") AND ";
    if (real && real.key) {
      const local = exactMatch(real.key, date, stored, outlet);
      if (local) return { id: local.id, library: libraryLink(local.id), via: "exact-stored" };
      const words = real.key.split(" ").filter((w) => /^[a-z0-9]+$/.test(w)).slice(0, 12);
      if (words.length) {
        const r = await proquestLibrarySearch(env, outlet, prefix + words.join(" "), now);
        if (!r.ok) return { error: r.error };
        const hit = exactMatch(real.key, real.date || date, r.items, outlet);
        if (hit) return { id: hit.id, library: libraryLink(hit.id), via: "exact-proquest" };
        // Headline edited after ProQuest ingest: allow a close fuzzy match against the real headline.
        const near = bestMatch(real.title, real.date || date, r.items, outlet, REAL_FUZZY_MIN);
        if (near) return { id: near.id, library: libraryLink(near.id), via: "real-fuzzy" };
      }
    }
    // The publisher headline is known but no library record carries it: the article is not indexed (or is filed
    // under a different headline). Fuzzy matching on Techmeme's summary could pick an earlier, related story, so
    // only a close fuzzy match on the real headline is allowed.
    if (real && real.key) {
      const rd = real.date || date;
      const near = bestMatch(real.title, rd, stored, outlet, REAL_FUZZY_MIN);
      if (near) return { id: near.id, library: libraryLink(near.id), via: "real-fuzzy-stored" };
      const words = searchTerms(real.title, 3);
      if (!words.length) return null;
      const rr = await proquestLibrarySearch(env, outlet, prefix + words.join(" "), now);
      if (!rr.ok) return { error: rr.error };
      const nb = bestMatch(real.title, rd, rr.items, outlet, REAL_FUZZY_MIN);
      return nb ? { id: nb.id, library: libraryLink(nb.id), via: "real-fuzzy" } : null;
    }
    // 2. Fuzzy fallback on the Techmeme text plus the URL slug words (no publisher headline available).
    const slug = url ? slugText(url, outlet.pub) : "";
    const want = slug ? title + " " + slug : title;
    const local = bestMatch(want, date, stored, outlet);
    if (local) return { id: local.id, library: libraryLink(local.id), via: "stored" };
    const terms = searchTerms(real && real.title ? real.title : want, 3);
    if (!terms.length) return null;
    const r = await proquestLibrarySearch(env, outlet, prefix + terms.join(" "), now);
    if (!r.ok) return { error: r.error };
    let best = bestMatch(want, date, r.items, outlet);
    // Nothing close enough: one broader retry with the two most distinctive words (still same outlet).
    if (!best && terms.length > 2) {
      const r2 = await proquestLibrarySearch(env, outlet, prefix + terms.slice(0, 2).join(" "), now);
      if (r2.ok) best = bestMatch(want, date, r2.items, outlet);
    }
    return best ? { id: best.id, library: libraryLink(best.id), via: "proquest" } : null;
  },
};

// Provider list, in priority order. Future library adapters (Gale, NewsBank) are appended here.
export const PROVIDERS = [arlingtonProquest];

export function providersFor(outlet, providers = PROVIDERS) {
  return outlet ? providers.filter((p) => p.covers(outlet)) : [];
}

// Resolved articles open through /go, which signs the browser in with a one-time EZproxy connect ticket
// (same path the NYT/WSJ cards use).
export const goPath = (id) => "/go?id=" + encodeURIComponent(id);

const resMemo = new Map();
export const _resolve = { resMemo };

// Returns { to, resolved, id?, provider?, cached?, reason? }. "to" is "" only for an invalid url.
export async function resolveArticle(env, params, now = Date.now(), providers = PROVIDERS) {
  const url = normalizeArticleUrl(params.get("url"));
  if (!url) return { to: "", resolved: false, reason: "bad url" };
  const outlet = libraryOutletFor(url);
  const chain = providersFor(outlet, providers);
  if (!chain.length) return { to: url, resolved: false, reason: "not covered" };
  const title = String(params.get("title") || "").slice(0, 400);
  // Without a date, assume the story is current (Techmeme links to recent coverage), so old look-alike stories are penalized.
  const date = /^\d{4}-\d{2}-\d{2}$/.test(params.get("date") || "") ? params.get("date") : new Date(now).toISOString().slice(0, 10);
  if (!titleTokens(title).length) return { to: url, resolved: false, reason: "no title" };
  const kv = env && env.NEWS_HISTORY;
  const key = RES_PREFIX + hashText(url) + hashText(title);
  const mem = resMemo.get(key);
  if (mem && mem.until > now) return { ...mem.v, cached: true };
  if (kv) {
    try {
      const c = await kv.get(key, "json");
      if (c && typeof c === "object" && (c.id || c.miss)) {
        const v = c.id ? { to: goPath(c.id), resolved: true, id: c.id, provider: c.provider } : { to: url, resolved: false, reason: "not indexed" };
        resMemo.set(key, { v, until: now + 10 * 60 * 1000 });
        return { ...v, cached: true };
      }
    } catch { /* look it up */ }
  }
  let errored = false;
  for (const p of chain) {
    let hit = null;
    try { hit = await p.find(env, { outlet, url, title, date, now }); } catch { hit = { error: "failed" }; }
    if (hit && hit.error) { errored = true; continue; }
    if (hit && hit.id) {
      const v = { to: goPath(hit.id), resolved: true, id: hit.id, provider: p.id };
      resMemo.set(key, { v, until: now + 10 * 60 * 1000 });
      if (kv) { try { await kv.put(key, JSON.stringify({ id: hit.id, provider: p.id, at: now }), { expirationTtl: RES_HIT_TTL_S }); } catch { /* ignore */ } }
      return v;
    }
  }
  const v = { to: url, resolved: false, reason: errored ? "lookup failed" : "not indexed" };
  // Misses are cached briefly (the article may be indexed later); provider errors are not cached.
  if (!errored) {
    resMemo.set(key, { v, until: now + 10 * 60 * 1000 });
    if (kv) { try { await kv.put(key, JSON.stringify({ miss: true, at: now }), { expirationTtl: RES_MISS_TTL_S }); } catch { /* ignore */ } }
  }
  return v;
}

// Cheap-CPU feed pipeline (Workers free plan = 10 ms CPU per request / cron run).
//   hist:<feed>:<YYYY-MM>  stored items (id, seen, ...), source of truth. Updated by splicing TEXT, never by parsing the month.
//   pub:<feed>:<YYYY-MM>   the same month as the public JSON array the page gets (paper, title, date, ts, section, sub, link).
//   meta:<feed>            { ok, error?, fetched, latest }  state of the last cron fetch.
//   rcat:<NYT|WSJ>         recent catalog from the papers' news sitemaps with pre-normalized keys (see sections.js packEntry).
// A cron run fetches one feed, finds the few items that are new, labels them and prepends them to the month's text.
// A page request only concatenates stored text: no JSON.parse of a month, no upstream fetch, no catalog.
import { parseProquest, keepItem } from "./parse.js";
import { monthOf, prevMonth, isMonth, mergeShard, shardKey, indexKey } from "./history.js";
import { NEWS_SITEMAPS, parseUrlset, packEntry, quickSlug, decodeXml, unpackEntries, buildIndexPre, matchLabelsWithCatalog, fetchSitemap, etDay, titleTokens } from "./sections.js";

export const pubKey = (feedId, month) => "pub:" + feedId + ":" + month;
export const metaKey = (feedId) => "meta:" + feedId;
export const recentKey = (paper) => "rcat:" + paper;

const seenDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
// ts (ISO pubDate timestamp) is included only when the feed gave one.
export const publicItem = ({ paper, title, date, ts, section, sub, link, seen }) =>
  ({ paper, title, date: date || (Number.isFinite(seen) ? seenDay.format(seen) : null), ...(ts ? { ts } : {}),
    ...(section ? { section } : {}), ...(sub ? { sub } : {}), link });
export const publicItems = (items) => items.map(publicItem);
export const pubText = (items, feed) => JSON.stringify(publicItems((items || []).filter(keepItem(feed))));

async function getText(kv, key) {
  try { const v = await kv.get(key, "text"); return typeof v === "string" ? v : null; } catch { return null; }
}
async function getJson(kv, key) {
  try { return await kv.get(key, "json"); } catch { return null; }
}
async function readMonths(kv, feedId) {
  const v = await getJson(kv, indexKey(feedId));
  return v && Array.isArray(v.months) ? v.months.filter(isMonth) : [];
}

// ---- text helpers ------------------------------------------------------------
const ENC = new TextEncoder();
const ITEMS_AT = '"items":[';
// The inside of the "items" array of a stored shard, as text. Shards are written by JSON.stringify, so this is exact.
export function innerOfShard(text) {
  if (!text) return "";
  const a = text.indexOf(ITEMS_AT), b = text.lastIndexOf("]");
  if (a >= 0 && b > a) return text.slice(a + ITEMS_AT.length, b);
  try { return JSON.stringify(JSON.parse(text).items || []).slice(1, -1); } catch { return ""; }
}
export const itemsOfShard = (text) => {
  if (!text) return [];
  try { const v = JSON.parse(text); return v && Array.isArray(v.items) ? v.items : []; } catch { return []; }
};
const innerOfArray = (text) => (text && text.length > 2 ? text.slice(1, -1) : "");
const joinInner = (a, b) => (a && b ? a + "," + b : a || b);
export const shardText = (items, now) => JSON.stringify({ updated: new Date(now).toISOString(), items });
const ID_RE = /"id":"(\d+)"/g;
// Stored items with no section: date, optional ts, then link (section and sub would come before link).
const UNLABELED_RE = /"date":(?:"[^"]*"|null),(?:"ts":"[^"]*",)?"link":"[^"]*","id":"(\d+)"/g;
const HEAD_SCAN = 300000; // the newest items come first; the feed only repeats recent ones
function scan(text, re, into) {
  if (!text) return into;
  const t = text.length > HEAD_SCAN ? text.slice(0, HEAD_SCAN) : text;
  for (const m of t.matchAll(re)) into.add(m[1]);
  return into;
}

// Replace one stored item's JSON in place (used to add a section that arrived late).
function patchObject(text, needle, edit) {
  const at = text.indexOf(needle);
  if (at < 0) return text;
  const s = text.lastIndexOf('{"paper"', at), e = text.indexOf("}", at);
  if (s < 0 || e < 0) return text;
  let obj;
  try { obj = JSON.parse(text.slice(s, e + 1)); } catch { return text; }
  return text.slice(0, s) + JSON.stringify(edit(obj)) + text.slice(e + 1);
}
const withLabel = (section, sub) => (o) => {
  const next = { ...o, section };
  if (sub) next.sub = sub; else delete next.sub;
  return next;
};

// ---- public month text -------------------------------------------------------
// The month's public array as text. Built from the stored shard only when pub:<feed>:<month> does not exist yet.
export async function loadPub(kv, feed, month, histText) {
  const t = await getText(kv, pubKey(feed.id, month));
  if (t != null) return t;
  const h = histText !== undefined ? histText : await getText(kv, shardKey(feed.id, month));
  if (h == null) return null;
  const built = pubText(itemsOfShard(h), feed);
  try { await kv.put(pubKey(feed.id, month), built); } catch { /* served anyway, rebuilt next time */ }
  return built;
}

// ---- recent catalog ----------------------------------------------------------
export async function loadRecentIndex(kv, paper) {
  if (!kv) return null;
  const v = await getJson(kv, recentKey(paper));
  if (!v || !Array.isArray(v.entries) || !v.entries.length) return null;
  return buildIndexPre(unpackEntries(v.entries, paper));
}

const RECENT_DAYS = 5, RECENT_MAX = 1200;
// rcatv:<paper> remembers the sitemap's ETag / Last-Modified and the slugs of every <loc> in the sitemap last looked at
// (newline separated). With it a catalog run that finds the sitemap unchanged (304) or with no new <loc> stops before
// reading the big rcat:<paper> value (300-550 KB).
export const validatorKey = (paper) => "rcatv:" + paper;

function sitemapSlugs(xml, paper) {
  const slugs = [];
  for (const m of String(xml || "").matchAll(/<loc>([^<]*)<\/loc>/gi)) slugs.push(quickSlug(decodeXml(m[1].trim()), paper));
  return slugs;
}

async function saveValidators(kv, paper, got, slugs) {
  const body = JSON.stringify({ v: 1, etag: got.etag || "", lastModified: got.lastModified || "", slugs: [...new Set(slugs)].join("\n") });
  try { await kv.put(validatorKey(paper), body); } catch { /* next run just does the full check */ }
}

// Add the entries of the paper's public news sitemap that are not stored yet. Only those are normalized.
export async function refreshRecentCatalog(paper, env, now = Date.now()) {
  const kv = env && env.NEWS_HISTORY, url = NEWS_SITEMAPS[paper];
  if (!kv || !url) return { skipped: true };
  let vals = null;
  try { vals = await kv.get(validatorKey(paper), "json"); } catch { vals = null; }
  if (!vals || typeof vals.slugs !== "string") vals = null;
  let got;
  try { got = await fetchSitemap(url, vals); } catch { return { error: "sitemap" }; }
  if (got.unchanged) return { added: 0, unchanged: true };
  const xml = got.text;
  const slugs = sitemapSlugs(xml, paper);
  if (vals && slugs.length) {
    const prev = new Set(vals.slugs.split("\n"));
    if (slugs.every((s) => prev.has(s))) {
      // Same <loc> set as last time (only lastmod or news metadata moved): remember the new validators, nothing else.
      if ((got.etag || "") !== (vals.etag || "") || (got.lastModified || "") !== (vals.lastModified || "")) await saveValidators(kv, paper, got, slugs);
      return { added: 0 };
    }
  }
  const storedText = await getText(kv, recentKey(paper));
  let stored = null;
  try { stored = storedText ? JSON.parse(storedText) : null; } catch { stored = null; }
  const rows = stored && Array.isArray(stored.entries) ? stored.entries : [];
  const have = new Set([...(stored && Array.isArray(stored.seen) ? stored.seen : []), ...rows.map((r) => r[2])]);
  // Cheap check first: the slugs of every <loc>. If all were looked at before, nothing is new and the sitemap is not parsed.
  if (stored && slugs.length && slugs.every((s) => have.has(s))) {
    if (!Array.isArray(stored.seen)) await kv.put(recentKey(paper), JSON.stringify({ v: 1, updated: stored.updated || new Date(now).toISOString(), entries: rows, seen: [...new Set([...slugs, ...have])].slice(0, 4000) }));
    if (slugs.length) await saveValidators(kv, paper, got, slugs);
    return { added: 0 };
  }
  const fresh = [];
  for (const e of parseUrlset(xml, paper, (slug) => have.has(slug))) {
    if (!e.slug || have.has(e.slug)) continue;
    have.add(e.slug);
    fresh.push(packEntry(e));
  }
  const seenAll = [...new Set([...slugs, ...have])].slice(0, 4000);
  // "seen" remembers every slug looked at (also ones that gave no catalog entry), so later runs can stop early.
  if (!fresh.length) {
    if (!stored || !Array.isArray(stored.seen)) await kv.put(recentKey(paper), JSON.stringify({ v: 1, updated: (stored && stored.updated) || new Date(now).toISOString(), entries: rows, seen: seenAll }));
    if (slugs.length) await saveValidators(kv, paper, got, slugs);
    return { added: 0 };
  }
  const cutoff = etDay(now - RECENT_DAYS * 86400000);
  const entries = [...fresh, ...rows].filter((r) => !r[3] || r[3] >= cutoff).slice(0, RECENT_MAX);
  // "seen" remembers every slug looked at (also ones that gave no catalog entry), so later runs can stop early.
  await kv.put(recentKey(paper), JSON.stringify({ v: 1, updated: new Date(now).toISOString(), entries, seen: seenAll }));
  try { if (await getText(kv, rlookKey(paper)) != null) await kv.put(rlookKey(paper), rlookText(entries)); } catch { /* search rebuilds it */ }
  if (slugs.length) await saveValidators(kv, paper, got, slugs);
  return { added: fresh.length };
}

// ---- ingest ------------------------------------------------------------------
// meta:<feed> also carries ids (newest-first docview ids already stored, up to REC_MAX) and unl (those of them stored
// without a section). With them a run that finds nothing new never reads the month at all. When something is new, the shard and its public copy
// are read as bytes and the new items are spliced in front: nothing is decoded, parsed or re-encoded except the new items.
const REC_MAX = 800;
const UTF8 = new TextDecoder();
const idOf = (it) => (/\/docview\/(\d+)/.exec(it.link) || [])[1];

async function getBytes(kv, key) {
  try {
    const v = await kv.get(key, { type: "arrayBuffer", cacheTtl: 60 });
    if (v == null) return null;
    return typeof v === "string" ? ENC.encode(v) : new Uint8Array(v);
  } catch { return null; }
}

// New items go right after '"items":[' and, in the public copy, right after '['. Returns the new bytes.
function spliceFront(bytes, headText, itemsJson, isShard) {
  const enc = ENC.encode(headText + itemsJson);
  let from = 0;
  if (isShard) from = UTF8.decode(bytes.subarray(0, 160)).indexOf(ITEMS_AT) + ITEMS_AT.length;
  else from = 1;
  const empty = bytes[from] === 0x5d; // "]" right away: no items yet
  const comma = itemsJson && !empty ? "," : "";
  const out = new Uint8Array(enc.length + comma.length + bytes.length - from);
  out.set(enc, 0);
  if (comma) out[enc.length] = 0x2c;
  out.set(bytes.subarray(from), enc.length + comma.length);
  return out;
}

export async function ingestFeed(feed, env, now = Date.now()) {
  const kv = env && env.NEWS_HISTORY;
  if (!kv) return { skipped: true };
  const month = monthOf(now), before = prevMonth(month);
  const dayOfMonth = Number(seenDay.format(now).slice(8, 10));
  let xml = null, error = "";
  const fetching = (async () => {
    try {
      const r = await fetch(feed.url, { headers: { "User-Agent": "news-feeds-relay (personal RSS reader)", "Accept": "application/rss+xml, application/xml, text/xml", "Accept-Encoding": "identity" } });
      if (!r.ok) throw new Error("upstream " + r.status);
      xml = await r.text();
    } catch (e) { error = String(e.message || e).slice(0, 100); }
  })();
  const [meta, months] = await Promise.all([getJson(kv, metaKey(feed.id)), readMonths(kv, feed.id), fetching]);
  const rec0 = meta;
  let writes = 0, added = 0, patched = 0, pubFailed = false;

  // ids of recently stored items; rebuilt from the shard text if the sidecar does not exist yet
  let ids, unl, recDirty = false;
  if (rec0 && Array.isArray(rec0.ids) && Array.isArray(rec0.unl)) { ids = rec0.ids; unl = new Set(rec0.unl); }
  else {
    const [h, p] = await Promise.all([getText(kv, shardKey(feed.id, month)), dayOfMonth <= 4 ? getText(kv, shardKey(feed.id, before)) : Promise.resolve(null)]);
    ids = [...scan(h, ID_RE, new Set())].slice(0, REC_MAX);
    for (const id of scan(p, ID_RE, new Set())) if (ids.length < REC_MAX && !ids.includes(id)) ids.push(id);
    unl = scan(h, UNLABELED_RE, new Set());
    recDirty = true;
  }
  const seenIds = new Set(ids);
  // Every stored id is skipped while parsing, labeled or not: re-reading the unlabeled ones on every run (NYT keeps
  // ~35 of them in its feed) cost more CPU than the free plan allows.
  const known = seenIds;

  let fresh = null;
  if (xml != null) {
    try { fresh = parseProquest(xml, feed, 100, known); } catch (e) { error = "parse failed"; }
  }
  // The catalog index costs a few ms to load and build, so it is only loaded when there is a new item to label.
  // Items stored without a section are labeled by the box backfill (worker/backfill-sections.mjs), not here.
  if (fresh && fresh.length) {
    let idx = null;
    try { idx = await loadRecentIndex(kv, feed.paper); } catch { idx = null; }
    // Like the old applyCatalog: labels (catalog match, then title prefix / byline) only when a catalog is available.
    const label = (it) => {
      if (!idx) return it;
      const l = matchLabelsWithCatalog(it, { [feed.paper]: idx });
      return l.section ? { ...it, section: l.section, ...(l.sub ? { sub: l.sub } : {}) } : it;
    };
    // parseProquest already dropped stored ids, so everything it returned is new.
    let newItems = fresh.map(label);
    if (newItems.length) {
      let [hist, pub] = await Promise.all([getBytes(kv, shardKey(feed.id, month)), getBytes(kv, pubKey(feed.id, month))]);
      if (hist && newItems.length) {
        // belt and braces: never store an id twice even if the sidecar is out of date
        const have = scan(UTF8.decode(hist.subarray(0, HEAD_SCAN)), ID_RE, new Set());
        const dup = newItems.filter((it) => have.has(idOf(it)));
        if (dup.length) { // the sidecar was behind: catch it up so the next run does not read the shard again
          ids = [...dup.map(idOf), ...ids].slice(0, REC_MAX); recDirty = true;
          newItems = newItems.filter((it) => !have.has(idOf(it)));
        }
      }
      if (!pub || (meta && meta.rebuild)) {
        const built = pubText(itemsOfShard(hist ? UTF8.decode(hist) : null), feed);
        pub = ENC.encode(built);
      }
      const stored = mergeShard([], newItems, [], now);
      added = stored.length;
      if (added || patched) {
        const iso = new Date(now).toISOString();
        const newJson = stored.map((i) => JSON.stringify(i)).join(",");
        const newPub = publicItems(stored).map((i) => JSON.stringify(i)).join(",");
        const histNext = hist ? spliceFront(hist, '{"updated":"' + iso + '","items":[', newJson, true)
          : ENC.encode('{"updated":"' + iso + '","items":[' + newJson + "]}");
        const pubNext = spliceFront(pub, "[", newPub, false);
        await kv.put(shardKey(feed.id, month), histNext); writes++;
        await appendSid(kv, feed.id, month, stored);
        try { await kv.put(pubKey(feed.id, month), pubNext); writes++; } catch { pubFailed = true; }
        if (added && !months.includes(month)) {
          const all = [...new Set([month, ...months])].sort().reverse();
          await kv.put(indexKey(feed.id), JSON.stringify({ updated: iso, months: all })); writes++;
        }
        if (added) {
          const newIds = stored.map((i) => i.id);
          ids = [...newIds, ...ids].slice(0, REC_MAX);
          for (const it of stored) if (!it.section) unl.add(it.id);
          recDirty = true;
        }
      }
    }
  }
  if (meta && meta.rebuild && !pubFailed && !added && !patched) {
    // A previous run stored the shard but not its public copy: rebuild it now.
    try {
      const h = await getText(kv, shardKey(feed.id, month));
      await kv.put(pubKey(feed.id, month), pubText(itemsOfShard(h), feed)); writes++;
    } catch { pubFailed = true; }
  }
  const ok = fresh != null;
  const latest = fresh ? fresh.length + (fresh.skipped || 0) : (meta && meta.latest) || 0;
  const stale = !meta || now - Date.parse(meta.fetched || 0) > 3600000;
  if (!meta || meta.ok !== ok || (meta.error || "") !== error || !!meta.rebuild !== pubFailed || added || patched || stale || recDirty) {
    const keep = new Set(ids);
    const next = { ok, fetched: new Date(now).toISOString(), latest, ...(error ? { error } : {}), ...(pubFailed ? { rebuild: true } : {}),
      ids, unl: [...unl].filter((id) => keep.has(id)),
    };
    await kv.put(metaKey(feed.id), JSON.stringify(next)); writes++;
  }
  return { ok, error, added, patched, writes, latest };
}

// ---- reads (the page) ---------------------------------------------------------
// Responses are assembled as bytes: the stored public copies are read as raw bytes and copied into one buffer, so a
// 1.2 MB response never goes through UTF-8 decoding, string concatenation and re-encoding.
async function loadPubBytes(kv, feed, month) {
  const b = await getBytes(kv, pubKey(feed.id, month));
  if (b) return b;
  const text = await loadPub(kv, feed, month); // builds (and stores) the public copy if it does not exist yet
  return text == null ? null : ENC.encode(text);
}
// "[a]" + "[b]" -> pieces of "[a,b]"; an empty array ("[]") contributes nothing.
function arrayPieces(a, b) {
  const pieces = [ENC.encode("[")];
  const A = a && a.length > 2 ? a.subarray(1, a.length - 1) : null, B = b && b.length > 2 ? b.subarray(1, b.length - 1) : null;
  if (A) pieces.push(A);
  if (A && B) pieces.push(ENC.encode(","));
  if (B) pieces.push(B);
  pieces.push(ENC.encode("]"));
  return pieces;
}
function concatBytes(pieces) {
  let n = 0;
  for (const p of pieces) n += p.length;
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of pieces) { out.set(p, at); at += p.length; }
  return out;
}

// Whole /feed/<id> body. Returns null if the feed has never been ingested.
export async function feedResponse(feed, env, now = Date.now()) {
  const kv = env.NEWS_HISTORY;
  const month = monthOf(now), before = prevMonth(month);
  const [meta, months, cur, prev] = await Promise.all([
    getJson(kv, metaKey(feed.id)), readMonths(kv, feed.id), loadPubBytes(kv, feed, month), loadPubBytes(kv, feed, before),
  ]);
  if (!meta) return null;
  const loaded = [month, before];
  const head = JSON.stringify({ id: feed.id, paper: feed.paper, ok: !!meta.ok, fetched: meta.fetched || null, latest: meta.latest || 0,
    months, loaded, older: months.filter((m) => !loaded.includes(m)), ...(meta.error ? { error: meta.error } : {}) });
  return { ok: !!meta.ok, body: concatBytes([ENC.encode(head.slice(0, -1) + ',"items":'), ...arrayPieces(cur, prev), ENC.encode("}")]) };
}

export async function monthResponse(feed, env, month) {
  const kv = env.NEWS_HISTORY;
  const [pub, months] = await Promise.all([loadPubBytes(kv, feed, month), readMonths(kv, feed.id)]);
  const head = JSON.stringify({ id: feed.id, paper: feed.paper, ok: true, month, months });
  return concatBytes([ENC.encode(head.slice(0, -1) + ',"items":'), pub || ENC.encode("[]"), ENC.encode("}")]);
}

// Sections already stored for these search hits: one regex pass over each needed month's stored text.
export async function sectionsForHits(kv, items) {
  const out = new Map();
  if (!kv || !items || !items.length) return out;
  const wanted = new Set(items.filter((i) => i && i.id && !i.section).map((i) => String(i.id)));
  if (!wanted.size) return out;
  const months = [...new Set(items.map((i) => String(i.date || "").slice(0, 7)).filter(isMonth))].slice(0, 4);
  const re = /"section":"([^"]*)"(?:,"sub":"([^"]*)")?,"link":"[^"]*","id":"(\d+)"/g;
  const feedIds = [...new Set(items.map((i) => i.paper))].map((p) => (p === "WSJ" ? "wsj-proquest" : "nyt-proquest"));
  await Promise.all(feedIds.flatMap((fid) => months.map(async (m) => {
    const t = await getText(kv, shardKey(fid, m));
    if (!t) return;
    for (const x of t.matchAll(re)) if (wanted.has(x[3])) out.set(x[3], { section: x[1], ...(x[2] ? { sub: x[2] } : {}) });
  })));
  return out;
}

// ---- compact section lookups for /search --------------------------------------
// Search hits carry no section. Looking them up used to regex-scan the stored months (hist:<feed>:<month>, up to
// ~1.2 MB each) and, for the misses, parse both recent catalogs (rcat:<paper>, 300-550 KB). Instead two compact
// text lookups are kept:
//   sid:<feed>:<YYYY-MM>  "<built ms>\n<id>\t<section>\t<sub>\n"...  sections stored for that month's headlines.
//                         Rebuilt from the month when missing or older than SID_MAX_AGE_MS (picks up box backfills).
//   rlook:<paper>         "<rlook version>\n<title key>\t<slug key>\t<raw>\t<seg>\t<date>\n"...  the recent catalog
//                         without titles and tokens. Rewritten by the catalog cron whenever rcat:<paper> changes.
export const sidKey = (feedId, month) => "sid:" + feedId + ":" + month;
export const rlookKey = (paper) => "rlook:" + paper;
export const RLOOK_V = "rlook1";
export const SID_MAX_AGE_MS = 6 * 3600000;
const feedIdOf = (paper) => (paper === "WSJ" ? "wsj-proquest" : "nyt-proquest");
const SECTION_RE = /"section":"([^"]*)"(?:,"sub":"([^"]*)")?,"link":"[^"]*","id":"(\d+)"/g;

function sidTextFromShard(histText, now) {
  let out = String(now);
  const seen = new Set();
  for (const x of String(histText || "").matchAll(SECTION_RE)) {
    if (seen.has(x[3])) continue;
    seen.add(x[3]);
    out += "\n" + x[3] + "\t" + x[1] + "\t" + (x[2] || "");
  }
  return out;
}

function addSidLines(text, wanted, out) {
  if (!text) return;
  let start = text.indexOf("\n") + 1;
  while (start > 0 && start < text.length) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    const t1 = text.indexOf("\t", start);
    if (t1 > start && t1 < end) {
      const id = text.slice(start, t1);
      if (wanted.has(id) && !out.has(id)) {
        const t2 = text.indexOf("\t", t1 + 1);
        const section = t2 > 0 && t2 < end ? text.slice(t1 + 1, t2) : text.slice(t1 + 1, end);
        const sub = t2 > 0 && t2 < end ? text.slice(t2 + 1, end) : "";
        if (section) out.set(id, { section, ...(sub ? { sub } : {}) });
      }
    }
    start = end + 1;
  }
}

// Sections stored for these search hits, from the compact per-month lookups (built on first use).
export async function storedSectionsForHits(kv, items, now = Date.now()) {
  const out = new Map();
  if (!kv || !items || !items.length) return out;
  const wanted = new Set(items.filter((i) => i && i.id && !i.section).map((i) => String(i.id)));
  if (!wanted.size) return out;
  const months = [...new Set(items.map((i) => String(i.date || "").slice(0, 7)).filter(isMonth))].slice(0, 4);
  const feedIds = [...new Set(items.map((i) => i.paper))].map(feedIdOf);
  await Promise.all(feedIds.flatMap((fid) => months.map(async (m) => {
    let t = await getText(kv, sidKey(fid, m));
    const built = t ? Number(t.slice(0, t.indexOf("\n") < 0 ? t.length : t.indexOf("\n"))) : NaN;
    if (t == null || !Number.isFinite(built) || now - built > SID_MAX_AGE_MS) {
      const h = await getText(kv, shardKey(fid, m));
      if (h == null) { if (t == null) return; }
      else {
        t = sidTextFromShard(h, now);
        try { await kv.put(sidKey(fid, m), t); } catch { /* used anyway */ }
      }
    }
    addSidLines(t, wanted, out);
  })));
  return out;
}

export function rlookText(rows) {
  let out = RLOOK_V;
  for (const r of rows || []) out += "\n" + [r[5] || "", r[6] || "", r[1] || "", r[4] || "", r[3] || ""].join("\t");
  return out;
}

function indexFromRlook(text, paper) {
  const entries = [];
  let start = text.indexOf("\n") + 1;
  while (start > 0 && start < text.length) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    const f = text.slice(start, end).split("\t");
    const sk = f[1] || "";
    entries.push({ k: f[0] || "", sk, raw: f[2] || "", seg: f[3] || "", date: f[4] || "", slug: sk, tk: sk ? titleTokens(sk) : [], paper });
    start = end + 1;
  }
  return buildIndexPre(entries);
}

// Recent-catalog indexes for search fallback labeling, from the compact lookups.
export async function loadSearchCatalogs(kv, papers = ["NYT", "WSJ"]) {
  const idx = {};
  if (!kv) return idx;
  await Promise.all(papers.map(async (paper) => {
    try {
      let t = await getText(kv, rlookKey(paper));
      if (t == null || !t.startsWith(RLOOK_V)) {
        const stored = await getJson(kv, recentKey(paper));
        if (!stored || !Array.isArray(stored.entries) || !stored.entries.length) return;
        t = rlookText(stored.entries);
        try { await kv.put(rlookKey(paper), t); } catch { /* used anyway */ }
      }
      idx[paper] = indexFromRlook(t, paper);
    } catch { /* none */ }
  }));
  return idx;
}

// Keep an existing compact lookup current when new labeled items are stored (no-op if it was never built).
async function appendSid(kv, feedId, month, items) {
  const lines = items.filter((i) => i && i.id && i.section).map((i) => i.id + "\t" + i.section + "\t" + (i.sub || ""));
  if (!lines.length) return;
  try {
    const t = await getText(kv, sidKey(feedId, month));
    if (t == null) return;
    await kv.put(sidKey(feedId, month), t + "\n" + lines.join("\n"));
  } catch { /* rebuilt when stale */ }
}

// news-feeds-relay: fetches John's two public ProQuest RSS alert feeds (fixed whitelist), merges them into a
// permanent history in Workers KV (monthly shards, see history.js), and returns it as JSON (paper, headline,
// date, library article link) to the News page. A free cron trigger refreshes both feeds every 30 minutes.
// GET /search signs into ProQuest through EZproxy (LIB_USER / LIB_PIN secrets) and returns headline + snippet
// matches. Full article text is never stored or returned. If live search fails, it falls back to stored headlines.
// POST /text (bearer token) can still write private text:<docviewId> for the older stored-text path.
// GET /go?id=<docviewId> signs in via EZproxy and 302s the browser to a connect ticket (PIN never in the page).
import { FEEDS } from "./feeds.js";
import { parseProquest, keepItem } from "./parse.js";
import { storeBatch, readShard, readIndex, purgeShard, monthOf, prevMonth, isMonth, changed } from "./history.js";
import { bearerToken, timingSafeEqual, rateLimited, normalizeId, normalizeText, putArticleText, runSearch, loadHeadlines, MIN_QUERY, MAX_QUERY, MAX_TEXT, _rate } from "./search.js";
import { liveSearch, storeHits, _live, ezproxyConnectTicket, originAllowed, libraryLink as libraryGoFallback } from "./proquest.js";
import { loadCatalog, applyCatalog } from "./sections.js";
import { publicItems, ingestFeed, refreshRecentCatalog, feedResponse, monthResponse, storedSectionsForHits, loadSearchCatalogs } from "./ingest.js";
import { matchLabelsWithCatalog } from "./sections.js";
import { techmemeResponse, resolveArticle } from "./techmeme.js";

const TTL = 300; // seconds
const BY_ID = new Map(FEEDS.map((f) => [f.id, f]));
// Keep in step with [triggers] crons in wrangler.toml.
export const CRON_JOBS = {
  "0,10,20,30,40,50 * * * *": { ingest: "nyt-proquest" },
  "5,15,25,35,45,55 * * * *": { ingest: "wsj-proquest" },
  "26,56 * * * *": { catalog: "NYT" },
  "28,58 * * * *": { catalog: "WSJ" },
};
const memo = new Map(); // per-isolate cache: id -> { at, body }
const stats = { writes: 0 };

function cors(env, origin) {
  const allowed = env.ALLOWED_ORIGIN || "https://johnlichtenberg.github.io";
  const h = { "Access-Control-Allow-Origin": allowed, "Vary": "Origin", "X-Content-Type-Options": "nosniff" };
  return { ok: origin === allowed, h };
}

function json(obj, status, headers, maxAge = TTL) {
  const cache = maxAge === 0 || status !== 200 ? "no-store" : `public, max-age=${maxAge}`;
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cache, ...headers },
  });
}

// A body that is already JSON (stored bytes, concatenated): no parse, no stringify.
function rawJson(text, status, headers, maxAge = TTL) {
  const cache = maxAge === 0 || status !== 200 ? "no-store" : "public, max-age=" + maxAge;
  return new Response(text, { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": cache, ...headers } });
}

function clientKey(request) {
  return request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "anon";
}


// Search hits that came back without a section: use the section stored for that headline, else the recent catalog.
// Both come from compact lookups (sid:<feed>:<month>, rlook:<paper>), never from parsing months or catalogs.
async function enrichSearchSections(env, items) {
  if (!items || !items.length) return items || [];
  const kv = env.NEWS_HISTORY;
  // Only hits from this month or last month are looked up in storage: older months are hundreds of KB each and
  // scanning them blew the free-plan CPU limit. Older hits keep whatever section the search itself returned.
  const recent = new Set([monthOf(Date.now()), prevMonth(monthOf(Date.now()))]);
  const isRecent = (it) => recent.has(String(it.date || "").slice(0, 7));
  const stored = new Map();
  try {
    for (const [id, v] of await storedSectionsForHits(kv, items.filter((it) => it && isRecent(it)))) stored.set(id, v);
  } catch { /* headlines unavailable */ }
  const missing = items.filter((it) => it && !it.section && isRecent(it) && !stored.get(String(it.id)));
  const idx = missing.length && kv ? await loadSearchCatalogs(kv, [...new Set(missing.map((it) => (it.paper === "WSJ" ? "WSJ" : "NYT")))]) : {};
  return items.map((it) => {
    if (!it || it.section) return it;
    const hit = it.id && stored.get(String(it.id));
    if (hit) return { ...it, ...hit };
    if (!isRecent(it)) return it;
    const l = matchLabelsWithCatalog(it, idx);
    return l.section ? { ...it, section: l.section, ...(l.sub ? { sub: l.sub } : {}) } : it;
  });
}

async function handleSearch(request, url, env, h) {
  const q = (url.searchParams.get("q") || "").trim();
  if (q.length < MIN_QUERY || q.length > MAX_QUERY) {
    return json({ ok: false, error: "query too short or too long", items: [] }, 400, h, 0);
  }
  const rl = rateLimited(clientKey(request));
  if (rl.limited) {
    return json({ ok: false, error: "rate limited", items: [] }, 429, { ...h, "Retry-After": String(rl.retryAfter) }, 0);
  }
  let live;
  try { live = await liveSearch(env, q); }
  catch { live = { ok: false, items: [], notice: "Full-text search is unavailable; showing headlines." }; }
  if (live && live.ok) {
    // Cached results are stored already enriched, so a repeat search only reads and returns them.
    let items = live.items;
    if (!(live.cached && live.enriched)) {
      items = await enrichSearchSections(env, items);
      if (env.NEWS_HISTORY) { try { await storeHits(env.NEWS_HISTORY, q, items, Date.now(), true); } catch { /* served anyway */ } }
    }
    return json({ ok: true, q, items, source: "proquest",
      ...(live.cached ? { cached: true } : {}), ...(live.notice ? { notice: live.notice } : {}) }, 200, h, 0);
  }
  const items = env.NEWS_HISTORY ? await runSearch(env.NEWS_HISTORY, q) : [];
  const notice = (live && live.notice) || "Full-text search is unavailable; showing headlines.";
  return json({ ok: true, q, items, source: "headlines", notice }, 200, h, 0);
}


function noStoreRedirect(to, headers = {}) {
  return new Response(null, {
    status: 302,
    headers: {
      Location: to,
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Pragma: "no-cache",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
}

// Top-level navigation from the Techmeme tab: 302 to the Arlington library copy of a covered paywalled article,
// or to the original URL when it is not covered or not indexed yet. ?format=json returns the decision instead.
async function handleResolve(request, url, env, h) {
  const allowed = env.ALLOWED_ORIGIN || "https://johnlichtenberg.github.io";
  if (!originAllowed(request, allowed)) return json({ error: "forbidden" }, 403, h, 0);
  const asJson = url.searchParams.get("format") === "json";
  const rl = rateLimited("resolve:" + clientKey(request));
  let r;
  if (rl.limited) {
    const to = (() => { try { const u = new URL(url.searchParams.get("url") || ""); return /^https?:$/.test(u.protocol) ? u.href : ""; } catch { return ""; } })();
    r = { to, resolved: false, reason: "rate limited" };
  } else {
    try { r = await resolveArticle(env, url.searchParams, Date.now()); }
    catch { r = { to: "", resolved: false, reason: "failed" }; }
    if (!r.to) {
      const raw = url.searchParams.get("url") || "";
      try { const u = new URL(raw); if ((u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password) r.to = u.href; } catch { /* invalid */ }
    }
  }
  if (!r.to) return json({ error: "invalid url" }, 400, h, 0);
  if (asJson) return json({ ok: true, ...r }, 200, h, 0);
  return noStoreRedirect(r.to);
}

async function handleGo(request, url, env, h) {
  const allowed = env.ALLOWED_ORIGIN || "https://johnlichtenberg.github.io";
  if (!originAllowed(request, allowed)) return json({ error: "forbidden" }, 403, h, 0);
  const id = normalizeId(url.searchParams.get("id"));
  if (!id) return json({ error: "invalid id" }, 400, h, 0);
  const fallback = libraryGoFallback(id);
  const rl = rateLimited("go:" + clientKey(request));
  if (rl.limited) return noStoreRedirect(fallback, { "Retry-After": String(rl.retryAfter) });
  const user = env.LIB_USER, pin = env.LIB_PIN;
  if (!user || !pin) return noStoreRedirect(fallback);
  try {
    const ticket = await ezproxyConnectTicket(user, pin, id);
    if (ticket.ok && ticket.url) return noStoreRedirect(ticket.url);
  } catch { /* fall through */ }
  return noStoreRedirect(fallback);
}

async function handlePostText(request, env, h) {
  const token = env.TEXT_TOKEN || "";
  if (!token || !timingSafeEqual(bearerToken(request), token)) {
    return json({ error: "unauthorized" }, 401, h, 0);
  }
  if (!env.NEWS_HISTORY) return json({ error: "storage unavailable" }, 503, h, 0);
  const raw = await request.text();
  if (raw.length > MAX_TEXT + 4096) return json({ error: "payload too large" }, 413, h, 0);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: "invalid json" }, 400, h, 0); }
  const id = normalizeId(body && body.id);
  const text = normalizeText(body && body.text);
  if (!id || !text) return json({ error: "id and text required" }, 400, h, 0);
  const st = await putArticleText(env.NEWS_HISTORY, id, text);
  if (!st.ok) return json({ error: "write failed" }, 500, h, 0);
  return json({ ok: true, id: st.id, month: st.month, found: st.found }, 200, h, 0);
}

// Fetch one feed, merge into history (writes only the current month's shard, only if changed) and return
// the recent history: this month's and last month's shards, plus the list of all stored months.
export async function refreshFeed(feed, env, now = Date.now(), { force = false } = {}) {
  const hit = memo.get(feed.id);
  if (!force && hit && now - hit.at < TTL * 1000) return hit.body;
  const kv = env.NEWS_HISTORY;
  let fresh = null, error = "";
  try {
    const r = await fetch(feed.url, {
      headers: { "User-Agent": "news-feeds-relay (personal RSS reader)", "Accept": "application/rss+xml, application/xml, text/xml" },
      cf: { cacheTtl: TTL, cacheEverything: true },
    });
    if (!r.ok) throw new Error("upstream " + r.status);
    fresh = parseProquest(await r.text(), feed);
  } catch (e) {
    error = String(e.message || e).slice(0, 100);
  }
  // Section tabs come from the papers' public sitemaps (URL path), cached in KV. Never fetched from paywalled pages.
  let catalog = null;
  try { catalog = await loadCatalog(env, now); } catch { catalog = null; }
  if (fresh && catalog && catalog.ok) fresh = applyCatalog(fresh, catalog);
  let st;
  try {
    st = await storeBatch(kv, feed.id, fresh, now, keepItem(feed));
    stats.writes += st.writes;
    // Do not rematch the whole stored month here. Slug-scoring hundreds of
    // unmatched headlines against the monthly sitemap catalog exceeds the
    // free-plan CPU limit on the NYT feed. History is classified by backfill
    // and by applyCatalog on the live batch when each item first arrives.
  } catch (e) {
    error = error || "history write failed";
    st = { months: [], month: monthOf(now), current: fresh || [], previous: [], failed: true };
  }
  // Without a KV binding (or if storage failed) serve the live batch.
  const current = kv && !st.failed ? st.current : (fresh || []);
  const loaded = [st.month, st.previousMonth].filter(Boolean);
  const body = { id: feed.id, paper: feed.paper, ok: !!fresh, fetched: new Date(now).toISOString(),
    latest: fresh ? fresh.length : 0, months: st.months, loaded,
    older: st.months.filter((m) => !loaded.includes(m)),
    items: publicItems([...current, ...(st.previous || [])].filter(keepItem(feed))) };
  if (error) body.error = error;
  if (fresh) memo.set(feed.id, { at: now, body });
  return body;
}

export default {
  async fetch(request, env = {}, ctx) {
    const url = new URL(request.url);
    const { ok, h } = cors(env, request.headers.get("Origin"));
    if (request.method === "OPTIONS") {
      return new Response(null, { status: ok ? 204 : 403, headers: { ...h,
        "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Max-Age": "86400" } });
    }
    // Server-to-server ingest: bearer token, no browser Origin required. Never from the public page.
    if (url.pathname === "/text" && request.method === "POST") return handlePostText(request, env, h);
    // Top-level navigation from the News page. Origin/Referer are checked when present (Focus often sends none).
    if (url.pathname === "/resolve" && request.method === "GET") return handleResolve(request, url, env, h);
    if (url.pathname === "/go" && request.method === "GET") return handleGo(request, url, env, h);
    if (request.method !== "GET") return json({ error: "method not allowed" }, 405, h);
    if (!ok) return json({ error: "forbidden" }, 403, h);

    if (url.pathname === "/search") return handleSearch(request, url, env, h);
    if (url.pathname === "/techmeme") {
      // Stored Techmeme clusters; refreshed lazily when older than 15 minutes (no extra cron trigger).
      const res = await techmemeResponse(env, ctx, Date.now());
      return rawJson(res.body, res.status, h, res.status === 200 ? 120 : 0);
    }
    if (url.pathname === "/text") return json({ error: "method not allowed" }, 405, h);
    if (url.pathname === "/feeds") {
      return json({ feeds: FEEDS.map(({ id, paper }) => ({ id, paper })) }, 200, h, 3600);
    }
    const mm = url.pathname.match(/^\/feed\/([a-z0-9-]{1,40})\/(\d{4}-\d{2})$/);
    if (mm) {
      const feed = BY_ID.get(mm[1]);
      if (!feed || !isMonth(mm[2])) return json({ error: "unknown feed or month" }, 404, h);
      const past = mm[2] < monthOf(Date.now());
      return rawJson(await monthResponse(feed, env, mm[2]), 200, h, past ? 3600 : TTL);
    }
    const m = url.pathname.match(/^\/feed\/([a-z0-9-]{1,40})$/);
    if (m) {
      const feed = BY_ID.get(m[1]);
      if (!feed) return json({ error: "unknown feed" }, 404, h);
      // Served from stored text that the cron keeps current. Without a KV binding (or if storage fails) fetch it live.
      if (env.NEWS_HISTORY) {
        try {
          let res = await feedResponse(feed, env, Date.now());
          if (!res) { await ingestFeed(feed, env, Date.now()); res = await feedResponse(feed, env, Date.now()); }
          if (res) return rawJson(res.body, 200, h, res.ok ? TTL : 30);
        } catch { /* fall through to a live fetch */ }
      }
      const body = await refreshFeed(feed, env, Date.now());
      return json(body, 200, h, body.ok ? TTL : 30);
    }
    return json({ error: "not found" }, 404, h);
  },

  // Free cron triggers (wrangler.toml; each run gets its own 10 ms CPU budget, so the work is split):
  //   ingest runs fetch ONE feed every 10 minutes and splice the few new items into the stored text;
  //   catalog runs add the newest entries of that paper's news sitemap (for section tabs) twice an hour.
  // A trigger this code does not know (a manual or test run) ingests both feeds.
  async scheduled(event, env, ctx) {
    const now = Date.now();
    const job = CRON_JOBS[event && event.cron];
    const work = (async () => {
      if (job && job.catalog) await refreshRecentCatalog(job.catalog, env, now);
      else if (job) await ingestFeed(BY_ID.get(job.ingest), env, now);
      else for (const f of FEEDS) await ingestFeed(f, env, now);
    })();
    if (ctx && ctx.waitUntil) ctx.waitUntil(work);
    await work;
  },
};

export const _test = { memo, stats, rate: _rate, live: _live };

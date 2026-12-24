// node worker/techmeme.test.mjs   (no network: global fetch is mocked)
import assert from "node:assert/strict";
import worker from "./worker.js";
import * as T from "./techmeme.js";

const ORIGIN = "https://johnlichtenberg.github.io";
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const LIB = (id) => "/go?id=" + id; // resolved links open through /go

function makeKV(init = {}) {
  const store = new Map(Object.entries(init));
  const kv = { store, puts: [], gets: [],
    async get(k, type) { kv.gets.push(k); const v = store.get(k); return v == null ? null : type === "json" ? JSON.parse(v) : v; },
    async put(k, v, opts) { kv.puts.push(k); store.set(k, typeof v === "string" ? v : new TextDecoder().decode(v)); kv.lastOpts = opts; } };
  return kv;
}

// A small Techmeme-shaped page: two clusters in Top News, one in More News, a sidebar item that must be ignored.
const item = (id, pml, cite, href, title, level, summary, expanded) =>
  '<DIV CLASS="item" ID="' + id + '" pml="' + pml + '"><DIV CLASS="ii"><CITE>' + cite + '</CITE> <STRONG CLASS="' + level + '"><A CLASS="ourh" HREF="' + href + '">' + title + '</A></STRONG>' +
  (summary ? ' &mdash; ' + summary : '') + '</DIV>' + (expanded || '') + '</DIV>';
const expanded = '<DIV ID="0p1" STYLE="display: none;"><DIV CLASS="drhed">More:</DIV>' +
  '<DIV CLASS="di"><CITE>Jane Doe / <A HREF="https://www.washingtonpost.com/">Washington Post</A>:</CITE> &nbsp; <A HREF="https://www.washingtonpost.com/technology/2026/12/23/sec/">SEC pressed Anthropic</A></DIV>' +
  '<DIV CLASS="di"><CITE><A HREF="https://www.reuters.com/">Reuters</A>:</CITE> &nbsp; <A HREF="https://www.reuters.com/tech/a">Reuters story &amp; more</A></DIV>' +
  '<DIV CLASS="drhed">Forums:</DIV><DIV CLASS="di"><CITE><A HREF="https://news.ycombinator.com/">Hacker News</A>:</CITE> &nbsp; <A HREF="https://news.ycombinator.com/item?id=1">HN thread</A></DIV>' +
  '<DIV CLASS="drhed">X:</DIV><DIV CLASS="di"><CITE>Kai / <A HREF="https://x.com/kai">@kai</A>:</CITE> &nbsp; <A HREF="https://x.com/kai/status/1">Post one</A></DIV>' +
  '<DIV CLASS="di"><CITE><A HREF="https://x.com/b">@b</A>:</CITE> &nbsp; <A HREF="javascript:alert(1)">bad</A></DIV></DIV>';
const PAGE = (extra = '') => '<HTML><BODY><DIV ID="thisdate"><SPAN>December 24, 2026, 12:05 PM</SPAN></DIV>' +
  '<H2>Top News</H2><DIV CLASS="clus">' +
  item("1i1", "261224p5", '<A HREF="https://openai.com/">OpenAI</A>', "https://openai.com/index/a/", "OpenAI details agent behavior", "L1", "- The agents began making art.", expanded) +
  item("1i2", "261224p3", 'Rachel Metz / <A HREF="https://www.bloomberg.com/">Bloomberg</A>', "https://www.bloomberg.com/news/a", "OpenAI resumes model", "L2", "Summary two") +
  '</DIV><DIV CLASS="clus">' +
  item("2i1", "261224p7", '<A HREF="https://www.wsj.com/">Wall Street Journal</A>', "https://www.wsj.com/tech/ai/sk-hynix-41ec24cd?st=abc&amp;reflink=desktop", "SK Hynix to Begin Next Year With $10 Billion AI Bet", "L2", "") +
  '</DIV><H2>More News</H2><DIV CLASS="clus">' +
  item("3i1", "261223p38", '<A HREF="https://www.nytimes.com/">New York Times</A>', "https://www.nytimes.com/2026/12/23/business/x.html", "Singapore &euro; charges &amp; more", "L3", "") +
  '</DIV><H2>Sponsor Posts</H2><DIV CLASS="clus">' +
  item("9i1", "261224p99", '<A HREF="https://sponsor.example/">Sponsor</A>', "https://sponsor.example/post", "Sponsored thing", "L3", "") +
  '</DIV>' + extra + '</BODY></HTML>';

// ---- parser ----
{
  const p = T.parseTechmeme(PAGE());
  eq(p.updated, "December 24, 2026, 12:05 PM", "page snapshot time");
  eq(p.clusters.length, 3, "sidebar sections ignored");
  eq(p.clusters.map((c) => c.section), ["Top News", "Top News", "More News"]);
  const lead = p.clusters[0].lead;
  eq([lead.id, lead.source, lead.title, lead.url, lead.level, lead.date], ["261224p5", "OpenAI", "OpenAI details agent behavior", "https://openai.com/index/a/", "L1", "2026-12-24"]);
  eq(lead.summary, "The agents began making art.", "summary without leading dash");
  eq(p.clusters[0].more.length, 1, "second item joins its cluster");
  eq(p.clusters[0].more[0].author, "Rachel Metz");
  eq(lead.relatedCount, 2);
  eq(lead.related.map((r) => [r.source, r.author, r.title, r.lib]), [["Washington Post", "Jane Doe", "SEC pressed Anthropic", "WAPO"], ["Reuters", undefined, "Reuters story & more", undefined]]);
  eq(Object.keys(lead.discussion), ["Forums", "X"]);
  eq(lead.discussion.X.count, 1, "non-http discussion links dropped");
  eq(lead.discussion.Forums.links[0].url, "https://news.ycombinator.com/item?id=1");
  const wsj = p.clusters[1].lead;
  eq(wsj.lib, "WSJ", "covered paywalled outlet marked for library resolve");
  ok(!lead.lib && !p.clusters[0].more[0].lib, "free outlets not marked");
  eq(p.clusters[2].lead.lib, "NYT");
  eq(p.clusters[2].lead.title, "Singapore \u20ac charges & more", "named entities decoded");
  eq(p.clusters[2].lead.date, "2026-12-23");
  eq(T.parseTechmeme("").clusters, []);
  eq(T.parseTechmeme("<DIV CLASS=\"item\" ID=\"1i1\">no link</DIV>").clusters, []);
}
{
  eq(T.decodeEntities("a&#8217;b &#x41; &unknown; &nbsp;c"), "a\u2019b A &unknown;  c");
  for (const [u, pub] of [["https://www.nytimes.com/a", "NYT"], ["https://cooking.nytimes.com/a", "NYT"], ["https://www.wsj.com/a", "WSJ"],
    ["https://www.washingtonpost.com/a", "WAPO"], ["https://www.barrons.com/articles/a", "BARRONS"], ["https://www.businessinsider.com/a", "BI"],
    ["https://www.economist.com/a", "ECONOMIST"]]) eq((T.libraryOutletFor(u) || {}).pub, pub, u);
  for (const u of ["https://www.ft.com/content/a", "https://www.bloomberg.com/a", "https://www.wired.com/a", "https://notnytimes.com/a",
    "https://nytimes.com.evil.example/a", "javascript:alert(1)", ""]) eq(T.libraryOutletFor(u), null, "not covered: " + u);
  eq(T.safeHttpUrl("javascript:alert(1)"), "");
  eq(T.safeHttpUrl("https://example.com/a"), "https://example.com/a");
  const packed = T.packSnapshot({ hash: "x", at: 1 }, '{"a":1}');
  eq(T.unpackSnapshot(packed), { meta: { hash: "x", at: 1 }, body: '{"a":1}' });
  eq(T.unpackSnapshot("garbage"), null);
  eq(T.unpackSnapshot(null), null);
}

// ---- GET /techmeme: lazy refresh, KV writes only on change, stale fallback ----
const realFetch = globalThis.fetch;
function tmFetch(pages) {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const next = pages.length > 1 ? pages.shift() : pages[0];
    if (next instanceof Error) throw next;
    if (typeof next === "number") return new Response("err", { status: next });
    return new Response(next, { status: 200, headers: { "Content-Type": "text/html" } });
  };
  return calls;
}
const get = (path, { origin = ORIGIN, headers = {} } = {}) => {
  const h = { ...headers };
  if (origin) h.Origin = origin;
  return new Request("https://news-feeds-relay.example.workers.dev" + path, { headers: h });
};
{
  T._tm.reset();
  const kv = makeKV();
  const env = { ALLOWED_ORIGIN: ORIGIN, NEWS_HISTORY: kv };
  const calls = tmFetch([PAGE()]);
  let r = await worker.fetch(get("/techmeme"), env, {});
  eq(r.status, 200);
  let j = await r.json();
  eq(j.ok, true); eq(j.clusters.length, 3, "first request fetches and stores");
  eq(calls.length, 1);
  eq(kv.puts.filter((k) => k === T.TM_KEY).length, 1, "first snapshot written");
  ok(/max-age=120/.test(r.headers.get("Cache-Control")));
  eq(r.headers.get("Access-Control-Allow-Origin"), ORIGIN);

  r = await worker.fetch(get("/techmeme"), env, {});
  eq((await r.json()).clusters.length, 3);
  eq(calls.length, 1, "fresh snapshot served without refetching");

  // 16 minutes later: refetch; unchanged content -> no KV write.
  const t0 = Date.now();
  T._tm.memo.checkedAt = t0 - 16 * 60 * 1000;
  T._tm.memo.snap.meta.checked = t0 - 16 * 60 * 1000;
  const stored = JSON.parse(kv.store.get(T.TM_KEY).split("\n")[0]);
  stored.checked = t0 - 16 * 60 * 1000; stored.at = t0 - 16 * 60 * 1000;
  kv.store.set(T.TM_KEY, T.packSnapshot(stored, kv.store.get(T.TM_KEY).split("\n").slice(1).join("\n")));
  r = await worker.fetch(get("/techmeme"), env, {});
  eq(r.status, 200);
  eq(calls.length, 2, "stale snapshot triggers a refresh");
  eq(kv.puts.filter((k) => k === T.TM_KEY).length, 1, "unchanged snapshot is not rewritten");

  // Changed content -> one write.
  T._tm.memo.checkedAt = Date.now() - 16 * 60 * 1000;
  T._tm.memo.snap.meta.checked = T._tm.memo.checkedAt;
  tmFetch([PAGE('<H2>Earlier Picks</H2><DIV CLASS="clus">' + item("4i1", "261223p1", "X", "https://example.com/z", "Older pick", "L3", "") + '</DIV>')]);
  r = await worker.fetch(get("/techmeme"), env, {});
  j = await r.json();
  eq(j.clusters.length, 4, "changed page stored");
  eq(kv.puts.filter((k) => k === T.TM_KEY).length, 2);

  // Fetch failure -> last snapshot, marked stale; no write.
  T._tm.memo.checkedAt = Date.now() - 16 * 60 * 1000;
  T._tm.memo.snap.meta.checked = T._tm.memo.checkedAt;
  tmFetch([new Error("down")]);
  r = await worker.fetch(get("/techmeme"), env, {});
  j = await r.json();
  eq(r.status, 200); eq(j.stale, true, "failure falls back to the stored snapshot"); eq(j.clusters.length, 4);
  eq(kv.puts.filter((k) => k === T.TM_KEY).length, 2);
  const before = T._tm.memo.failedAt;
  ok(before > 0);
  r = await worker.fetch(get("/techmeme"), env, {});
  eq((await r.json()).stale, true, "recent failure is not retried on every request");

  // Unparseable page is treated as a failure.
  T._tm.reset();
  const kv2 = makeKV({ [T.TM_KEY]: kv.store.get(T.TM_KEY) });
  tmFetch(["<html>maintenance</html>"]);
  r = await worker.fetch(get("/techmeme"), { ALLOWED_ORIGIN: ORIGIN, NEWS_HISTORY: kv2 }, {});
  eq((await r.json()).clusters.length, 4, "garbage page keeps the stored snapshot");
  eq(kv2.puts.length, 0);

  // No snapshot and Techmeme down -> 503.
  T._tm.reset();
  tmFetch([503]);
  r = await worker.fetch(get("/techmeme"), { ALLOWED_ORIGIN: ORIGIN, NEWS_HISTORY: makeKV() }, {});
  eq(r.status, 503);

  // Stale-while-revalidate: with ctx.waitUntil, a stale snapshot is returned before the refresh finishes.
  T._tm.reset();
  const kv3 = makeKV({ [T.TM_KEY]: kv.store.get(T.TM_KEY) });
  const meta3 = JSON.parse(kv3.store.get(T.TM_KEY).split("\n")[0]);
  meta3.checked = Date.now() - 20 * 60 * 1000;
  kv3.store.set(T.TM_KEY, T.packSnapshot(meta3, kv3.store.get(T.TM_KEY).split("\n").slice(1).join("\n")));
  let release;
  globalThis.fetch = () => new Promise((res) => { release = () => res(new Response(PAGE(), { status: 200 })); });
  const pending = [];
  r = await worker.fetch(get("/techmeme"), { ALLOWED_ORIGIN: ORIGIN, NEWS_HISTORY: kv3 }, { waitUntil: (p) => pending.push(p) });
  eq((await r.json()).clusters.length, 4, "stale snapshot returned immediately");
  eq(pending.length, 1, "refresh scheduled in the background");
  release();
  await Promise.all(pending);

  r = await worker.fetch(get("/techmeme", { origin: "https://evil.example" }), env, {});
  eq(r.status, 403, "other origins refused like the other JSON endpoints");
  r = await worker.fetch(get("/techmeme", { origin: null }), env, {});
  eq(r.status, 403);
}

// ---- fuzzy matching ----
{
  ok(T.titleScore("Singapore to Bring Criminal Charges Against Megaspeed", "Singapore to Bring Criminal Charges Against Megaspeed") > 0.95);
  ok(T.titleScore("SpaceX Acknowledges Throttling Ukraine Drone Forces", "SpaceX Acknowledges Throttling Ukraine Drone Forces; Elon Musk's company says it throttled") > 0.6);
  ok(T.titleScore("Dust Off Your Printer. The Hard Copy Is Making a Comeback.", "Dust Off Your Printer . The Hard Copy Is Making a Comeback . Tech outages have driven offices") >= T.RES_MIN_SCORE);
  ok(T.titleScore("A letter shows the SEC pressed Anthropic to use super intelligence, Trump's preferred term", "SEC pressed Anthropic to comply with Trump's order renaming AI to super intelligence") >= T.RES_MIN_SCORE);
  ok(T.titleScore("Palo Alto Networks Stock Faces New Risks After Cybersecurity Buying Spree", "AI Hacks Are Surging. How to Profit From 'Buying a Fire Extinguisher From the Arsonists.'") < T.RES_MIN_SCORE, "different story rejected");
  ok(T.titleScore("SpaceX Acknowledges Throttling Ukraine Drone Forces", "The Morning Risk Report: U.S. and China Renew Trade Pause") < T.RES_MIN_SCORE);
  ok(T.titleScore("Xerox shares rose in five days", "Xerox") < T.RES_MIN_SCORE, "one shared word is not enough");
  eq(T.titleScore("", "x"), 0);
  ok(T.dateAdjust("2026-12-24", "2026-12-23") > 0);
  ok(T.dateAdjust("2026-12-24", "2026-12-01") < 0);
  eq(T.dateAdjust("", "2026-12-01"), 0);
  const best = T.bestMatch("SpaceX Acknowledges Throttling Ukraine Drone Forces", "2026-12-23", [
    { id: "1", title: "SpaceX Acknowledges Throttling Ukraine Drone Forces", date: "2025-12-23", pub: "WSJ" },
    { id: "2", title: "SpaceX Acknowledges Throttling Ukraine Drone Forces", date: "2026-12-23", pub: "WSJ" },
    { id: "3", title: "SpaceX Acknowledges Throttling Ukraine Drone Forces", date: "2026-12-23", pub: "NYT" },
  ], T.libraryOutletFor("https://www.wsj.com/x"));
  eq(best.id, "2", "same outlet, closest date");
  eq(T.bestMatch("Completely unrelated words here", "", [{ id: "1", title: "Something else entirely", pub: "WSJ" }], null), null);
  eq(T.searchTerms("Why Meta's Smart Glasses Sales Ban Is a Warning Shot for the Stock", 3), ["glasses", "warning", "smart"]);
  ok(!T.searchTerms("Xerox shares rose, closing on December 23").includes("december"), "month names are not search terms");
  eq(T.normalizeArticleUrl("https://www.wsj.com/a?st=1&reflink=x&mod=y&utm_source=z#c"), "https://www.wsj.com/a");
  eq(T.normalizeArticleUrl("ftp://x"), "");
  eq(T.citeDate("Wall Street Journal, Eastern edition; New York, N.Y.. 24 Dec 2026: A7."), "2026-12-24");
  eq(T.citeDate("The Washington Post (Online). Dec 23, 2026."), "2026-12-23");
  eq(T.outletOfCitation("Insider Insider, Inc. Dec 24, 2026."), "BI");
  eq(T.outletOfCitation("The Economist (Online); London (Dec 23, 2026)."), "ECONOMIST");
  eq(T.outletOfCitation("Barron's (Online) ; New York . 24 Dec 2026."), "BARRONS");
  eq(T.outletOfCitation("New York Times en Español"), "");
}

// ---- provider routing ----
{
  const nyt = T.libraryOutletFor("https://www.nytimes.com/a");
  eq(T.providersFor(nyt).map((p) => p.id), ["arlington-proquest"]);
  eq(T.providersFor(T.libraryOutletFor("https://www.ft.com/a")), [], "FT is not routed (30-day embargo)");
  eq(T.providersFor(null), []);
  const gale = { id: "alexandria-gale", covers: (o) => o.pub === "WAPO", find: async () => null };
  eq(T.providersFor(T.libraryOutletFor("https://www.washingtonpost.com/a"), [...T.PROVIDERS, gale]).map((p) => p.id), ["arlington-proquest", "alexandria-gale"],
    "a future provider plugs in without changing routing");
}

// ---- GET /resolve ----
const RESULTS = (rows) => '<html><ul class="resultItems">' + rows.map(([id, title, cite]) =>
  '<li class="resultItem ltr"><div class="resultHeader"><h3><a href="/docview/' + id + '"><div class="truncatedResultsTitle">' + title +
  '</div></a></h3><span class="webPage"><em>' + cite + '</em></span></div><div class="results-item-usetools"></div></li>').join("") + '</ul></html>';
const FORM = '<html><form id="searchForm" action="/globalnews/search"><input type="hidden" name="_csrf" value="x"><textarea name="searchTerm"></textarea><input type="checkbox" name="fullTextLimit"></form></html>';
function pqMock(resultsHtml, log) {
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    log.push((init.method || "GET") + " " + u.slice(0, 90));
    if (u.includes("/login")) return new Response("", { status: 302, headers: { Location: "https://www-proquest-com.library.access.arlingtonva.us/globalnews/", "Set-Cookie": "ezproxy=abc; Path=/" } });
    if ((init.method || "GET") === "POST") return new Response(resultsHtml, { status: 200 });
    if (u.includes("/globalnews/")) return new Response(FORM, { status: 200 });
    return new Response("", { status: 404 });
  };
}
const resolve = (params, env, opts) => worker.fetch(get("/resolve?" + new URLSearchParams(params).toString(), opts), env, {});
{
  const kv = makeKV({ "pub:nyt-proquest:2026-12": JSON.stringify([
    { paper: "NYT", title: "Singapore to Bring Criminal Charges Against Megaspeed", date: "2026-12-24", link: "https://library.access.arlingtonva.us/login?url=https://www.proquest.com/docview/3435651022?accountid=57895" }]) });
  const env = { ALLOWED_ORIGIN: ORIGIN, NEWS_HISTORY: kv, LIB_USER: "u", LIB_PIN: "p" };
  T._resolve.resMemo.clear();
  const log = [];
  pqMock(RESULTS([["3435586798", "SEC pressed Anthropic to comply with Trump\u2019s order renaming AI to super intelligence", "The Washington Post (Online) Dec 23, 2026."],
    ["3433246698", "How a bumbling government turned the country against AI", "The Washington Post (Online) Dec 17, 2026."]]), log);

  // NYT found in stored headlines: library link, no ProQuest search.
  let r = await resolve({ url: "https://www.nytimes.com/2026/12/24/business/singapore-megaspeed-nvidia.html", title: "Singapore to Bring Criminal Charges Against Megaspeed", date: "2026-12-24" }, env, { origin: null });
  eq(r.status, 302);
  eq(r.headers.get("Location"), LIB(3435651022), "stored NYT headline resolves to the library copy");
  ok(!log.some((l) => l.startsWith("POST")), "no live search needed (only the sitemap headline lookup)");
  eq(r.headers.get("Cache-Control"), "no-store, no-cache, must-revalidate");

  // WaPo via live ProQuest search.
  const wapo = { url: "https://www.washingtonpost.com/technology/2026/12/23/sec-pressed-anthropic/", title: "A letter shows the SEC pressed Anthropic to use super intelligence, Trump's preferred term for AI", date: "2026-12-23" };
  r = await resolve(wapo, env, { origin: null });
  eq(r.headers.get("Location"), LIB(3435586798), "WaPo resolved through ProQuest");
  ok(log.some((l) => l.startsWith("POST")), "live search ran");
  const writes = kv.puts.filter((k) => k.startsWith(T.RES_PREFIX)).length;
  eq(writes, 2, "stored NYT hit and WaPo hit cached in KV");

  // Cached: no further ProQuest traffic, even from a new isolate (memo cleared).
  log.length = 0; T._resolve.resMemo.clear();
  r = await resolve({ ...wapo, format: "json" }, env, { origin: null });
  let j = await r.json();
  eq([j.resolved, j.id, j.cached, j.provider], [true, "3435586798", true, "arlington-proquest"]);
  eq(log.length, 0, "cached resolve does no live search");

  // Not indexed: fall back to the original URL; miss cached.
  const missing = { url: "https://www.barrons.com/articles/meta-stock-smart-glasses-ban", title: "Why Meta's Smart Glasses Sales Ban Is a Warning Shot for the Stock", date: "2026-12-24" };
  pqMock(RESULTS([["3122303527", "Meta Earnings Sparkled. But There's a Warning for the Stock.", "Barron's (Online) ; New York . 30 Oct 2024."]]), log);
  log.length = 0;
  r = await resolve(missing, env, { origin: null });
  eq(r.status, 302);
  eq(r.headers.get("Location"), missing.url, "unindexed article falls back to the publisher URL");
  const missKey = [...kv.store.keys()].find((k) => k.startsWith(T.RES_PREFIX) && JSON.parse(kv.store.get(k)).miss);
  ok(missKey, "miss cached");
  log.length = 0; T._resolve.resMemo.clear();
  r = await resolve({ ...missing, format: "json" }, env, { origin: null });
  j = await r.json();
  eq([j.resolved, j.to, j.cached, j.reason], [false, missing.url, true, "not indexed"]);
  eq(log.length, 0);

  // Uncovered outlet: straight to the original URL.
  r = await resolve({ url: "https://www.ft.com/content/abc", title: "FT story" }, env, { origin: null });
  eq(r.headers.get("Location"), "https://www.ft.com/content/abc");

  // Provider error (no credentials): fallback, and the error is not cached.
  T._resolve.resMemo.clear();
  const econ = { url: "https://www.economist.com/leaders/2026/12/23/x", title: "Who was the best CEO of 2026?" };
  r = await resolve({ ...econ, format: "json" }, { ALLOWED_ORIGIN: ORIGIN, NEWS_HISTORY: kv }, { origin: null });
  j = await r.json();
  eq([j.resolved, j.to, j.reason], [false, econ.url, "lookup failed"]);
  ok(![...kv.store.values()].some((v) => v.includes('"miss":true') && v.length < 5));
  const before = kv.puts.length;
  pqMock(RESULTS([]), log);
  globalThis.fetch = async () => { throw new Error("network"); };
  T._resolve.resMemo.clear();
  r = await resolve(econ, env, { origin: null });
  eq(r.headers.get("Location"), econ.url, "network failure falls back to the publisher URL");

  // Bad URLs.
  r = await resolve({ url: "javascript:alert(1)", title: "x" }, env, { origin: null });
  eq(r.status, 400);
  r = await resolve({ title: "x" }, env, { origin: null });
  eq(r.status, 400);

  // Foreign referer refused.
  r = await resolve(wapo, env, { origin: null, headers: { Referer: "https://evil.example/page" } });
  eq(r.status, 403);
  r = await resolve(wapo, env, { origin: null, headers: { Referer: ORIGIN + "/news/" } });
  eq(r.status, 302);

  // Provider list injection: a second provider is tried when the first misses.
  T._resolve.resMemo.clear();
  const calls = [];
  const first = { id: "a", covers: () => true, find: async () => { calls.push("a"); return null; } };
  const second = { id: "b", covers: () => true, find: async () => { calls.push("b"); return { id: "555", library: LIB(555) }; } };
  const res = await T.resolveArticle({ NEWS_HISTORY: makeKV() }, new URLSearchParams({ url: "https://www.economist.com/x", title: "Some economist story" }), Date.now(), [first, second]);
  eq([res.resolved, res.provider, res.to], [true, "b", LIB(555)]);
  eq(calls, ["a", "b"]);
}

// ---- existing routes still behave ----
{
  const r = await worker.fetch(get("/feeds"), { ALLOWED_ORIGIN: ORIGIN, NEWS_HISTORY: makeKV() }, {});
  eq(r.status, 200);
  eq((await r.json()).feeds.map((f) => f.paper), ["NYT", "WSJ"]);
}

globalThis.fetch = realFetch;

// ---- exact-headline-first resolution ----
{
  eq(T.stripPublisherSuffix("Pentagon Seeks Bigger Role - The New York Times"), "Pentagon Seeks Bigger Role");
  eq(T.stripPublisherSuffix("Chip Rally | Barron's"), "Chip Rally");
  eq(T.stripPublisherSuffix("A Story - WSJ"), "A Story");
  eq(T.headlineFromHtml('<html><head><meta property="og:title" content="SEC pressed Anthropic &amp; Trump"><title>Other - The Washington Post</title></head>'), "SEC pressed Anthropic & Trump", "og:title first");
  eq(T.headlineFromHtml('<head><meta content="Tw Title" name="twitter:title"><title>Other</title></head>'), "Tw Title", "twitter:title before <title>");
  eq(T.headlineFromHtml('<head><title>Watch Tesla&#39;s Cybercab - Business Insider</title></head>'), "Watch Tesla's Cybercab", "<title> with suffix stripped");
  eq(T.headlineFromHtml('<head><meta property="og:title"\n content="Watch the Tesla Cybercab deliver itself" ></head>'), "Watch the Tesla Cybercab deliver itself");
  eq(T.headlineFromHtml("<html><head><title>nytimes.com</title></head>"), "", "block page is not a headline");
  eq(T.headlineFromHtml("<html><head><title>Just a moment...</title></head>"), "");
  eq(T.headlineFromHtml(""), "");

  eq(await T.fetchPublisherHeadline("https://www.barrons.com/x", async () => new Response("<title>barrons.com</title>", { status: 401 })), "");
  eq(await T.fetchPublisherHeadline("https://www.businessinsider.com/x", async () => new Response('<head><meta property="og:title" content="Real BI Headline"></head><body>x</body>', { status: 206 })), "Real BI Headline");
  eq(await T.fetchPublisherHeadline("https://www.washingtonpost.com/x", async () => { throw new Error("timeout"); }), "");

  const rlook = "rlook1\npentagon seeks bigger role for industry in military cyber operations\tpentagon cyberattacks military war\tpolitics\t\t2026-12-24\n" +
    "singapore to bring criminal charges against megaspeed\tsingapore megaspeed nvidia\tbusiness\t\t2026-12-24\n";
  eq(T.catalogHeadline(rlook, "pentagon-cyberattacks-military-war"), { key: "pentagon seeks bigger role for industry in military cyber operations", date: "2026-12-24" });
  eq(T.catalogHeadline(rlook, "not-there"), null);
  const sm = '<urlset><url><loc>https://www.wsj.com/tech/ai/sk-hynix-to-begin-next-year-with-10-billion-ai-bet-41ec24cd</loc><news:news><news:publication_date>2026-12-24T01:26:00Z</news:publication_date><news:title>SK Hynix to Begin Next Year With $10 Billion AI Bet</news:title></news:news></url></urlset>';
  eq(T.sitemapHeadline(sm, "https://www.wsj.com/tech/ai/sk-hynix-to-begin-next-year-with-10-billion-ai-bet-41ec24cd", "WSJ"), { title: "SK Hynix to Begin Next Year With $10 Billion AI Bet", date: "2026-12-24" });
  eq(T.sitemapHeadline(sm, "https://www.wsj.com/other-story-12345678", "WSJ"), null);

  const nyt = T.libraryOutletFor("https://www.nytimes.com/a");
  const cands = [
    { id: "3435704455", title: "Pentagon Seeks Bigger Role for Industry in Military Cyber Operations", date: "2026-12-24", pub: "NYT" },
    { id: "3000000001", title: "Pentagon Seeks Bigger Role for Industry in Military Cyber Operations", date: "2024-12-24", pub: "NYT" },
    { id: "3434891861", title: "Pentagon Ignores Own Rules to Approve a Musical Performance", date: "2026-12-22", pub: "NYT" },
  ];
  eq(T.exactMatch("pentagon seeks bigger role for industry in military cyber operations", "2026-12-24", cands, nyt).id, "3435704455", "Pentagon cyber article exact match, old-year duplicate rejected");
  eq(T.exactMatch("pentagon seeks bigger role for industry in military cyber operations", "2026-12-24", [cands[1]], nyt), null);
  eq(T.exactMatch("something else", "2026-12-24", cands, nyt), null);
  eq(T.exactMatch("spacex acknowledges throttling ukraine drone forces", "2026-12-23",
    [{ id: "5", title: "World News: SpaceX Acknowledges Throttling Ukraine Drone Forces", date: "2026-12-24", pub: "WSJ" }], T.libraryOutletFor("https://www.wsj.com/a")).id, "5", "section prefix ignored");

  ok(!T.dateNear("2026-12-24", "2024-10-30", T.FUZZY_MAX_DAYS));
  ok(T.dateNear("2026-12-24", "2026-12-22", T.FUZZY_MAX_DAYS));
  ok(T.dateNear("2026-12-24", "", T.FUZZY_MAX_DAYS));
  eq(T.bestMatch("Why Meta's Smart Glasses Sales Ban Is a Warning Shot for the Stock", "2026-12-24",
    [{ id: "3122303527", title: "Why Meta's Smart Glasses Sales Ban Is a Warning Shot for the Stock", date: "2024-10-30", pub: "BARRONS" }], null), null,
    "identical headline from 2024 never passes");
  eq(T.slugText("https://www.nytimes.com/2026/12/24/us/politics/pentagon-cyberattacks-military-war.html", "NYT").trim(), "pentagon cyberattacks military war");
  eq(T.slugText("https://www.wsj.com/tech/ai/sk-hynix-to-begin-next-year-with-10-billion-ai-bet-41ec24cd", "WSJ").trim(), "sk hynix to begin next year with 10 billion ai bet");

  // End to end: Pentagon case, catalog headline -> stored exact match, no network.
  T._resolve.resMemo.clear();
  const kv = makeKV({
    "rlook:NYT": rlook,
    "pub:nyt-proquest:2026-12": JSON.stringify([
      { paper: "NYT", title: "Pentagon Seeks Bigger Role for Industry in Military Cyber Operations", date: "2026-12-24",
        link: "https://library.access.arlingtonva.us/login?url=https://www.proquest.com/docview/3435704455?accountid=57895" }]),
  });
  const log = [];
  globalThis.fetch = async (u) => { log.push(String(u)); return new Response("", { status: 404 }); };
  const env = { ALLOWED_ORIGIN: ORIGIN, NEWS_HISTORY: kv, LIB_USER: "u", LIB_PIN: "p" };
  let r = await resolve({ url: "https://www.nytimes.com/2026/12/24/us/politics/pentagon-cyberattacks-military-war.html",
    title: "The Pentagon releases a cyber strategy that aims to embed private contractors more deeply into its cyberattack operations via \u201cCyber Effects as a Service\u201d",
    date: "2026-12-24", format: "json" }, env, { origin: null });
  let j = await r.json();
  eq([j.resolved, j.id, j.to], [true, "3435704455", "/go?id=3435704455"], "Pentagon rewritten summary resolves to the ProQuest article");
  eq(log.length, 0, "catalog + stored headlines: no network");
  ok([...kv.store.keys()].some((k) => k.startsWith("res4:")), "new cache prefix res4");
  eq(T.RES_PREFIX, "res4:");

  // WaPo: og:title from the article head -> exact match in ProQuest results.
  T._resolve.resMemo.clear();
  const log2 = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    log2.push((init.method || "GET") + " " + u.slice(0, 80));
    if (u.startsWith("https://www.washingtonpost.com/")) return new Response('<head><meta property="og:title" content="SEC pressed Anthropic to comply with Trump\u2019s order renaming AI to super intelligence - The Washington Post"></head>', { status: 200 });
    if (u.includes("/login")) return new Response("", { status: 302, headers: { Location: "https://www-proquest-com.library.access.arlingtonva.us/globalnews/", "Set-Cookie": "ezproxy=abc; Path=/" } });
    if ((init.method || "GET") === "POST") return new Response(RESULTS([["3435586798", "SEC pressed Anthropic to comply with Trump\u2019s order renaming AI to super intelligence", "The Washington Post (Online) Dec 23, 2026."]]), { status: 200 });
    if (u.includes("/globalnews/")) return new Response(FORM, { status: 200 });
    return new Response("", { status: 404 });
  };
  r = await resolve({ url: "https://www.washingtonpost.com/technology/2026/12/23/sec-pressed-anthropic/", title: "A letter shows the SEC pressed Anthropic to use super intelligence", date: "2026-12-23" },
    { ALLOWED_ORIGIN: ORIGIN, NEWS_HISTORY: makeKV(), LIB_USER: "u", LIB_PIN: "p" }, { origin: null });
  eq(r.headers.get("Location"), "/go?id=3435586798", "WaPo resolved by its og:title");
  ok(log2.some((l) => l.startsWith("GET https://www.washingtonpost.com/")), "article head fetched");

  // Barron's refuses head fetches: slug words join the fuzzy fallback; old look-alike rejected by date.
  T._resolve.resMemo.clear();
  pqMock(RESULTS([["3122303527", "Meta Earnings Sparkled. But There's a Warning for the Stock.", "Barron's (Online) ; New York . 30 Oct 2024."]]), log);
  r = await resolve({ url: "https://www.barrons.com/articles/meta-stock-smart-glasses-ban-3c58d326", title: "Why Meta's Smart Glasses Sales Ban Is a Warning Shot for the Stock", date: "2026-12-24", format: "json" },
    { ALLOWED_ORIGIN: ORIGIN, NEWS_HISTORY: makeKV(), LIB_USER: "u", LIB_PIN: "p" }, { origin: null });
  j = await r.json();
  eq([j.resolved, j.to], [false, "https://www.barrons.com/articles/meta-stock-smart-glasses-ban-3c58d326"], "2024 Barron's look-alike is not used");
}


// ---- real headline known: related earlier stories are not accepted ----
{
  const wsj = T.libraryOutletFor("https://www.wsj.com/a");
  eq(T.exactMatch("dust off your printer the hard copy is making a comeback", "2026-12-24",
    [{ id: "3435550069", title: "Dust Off Your Printer. The Hard Copy Is Making a Comeback. Tech outages have driven office workers to print.", date: "2026-12-24", pub: "WSJ" }], wsj).id, "3435550069",
    "ProQuest deck after the headline still counts as exact");
  eq(T.exactMatch("inside the burgeoning business of marketing hope to estranged parents", "2026-12-23",
    [{ id: "3435712470", title: "Inside the Burgeoning Business of Marketing Hope to Estranged Parents ; Plus, online retailers struggle", date: "2026-12-24", pub: "WSJ" }], wsj).id, "3435712470");
  eq(T.exactMatch("openai agents", "2026-12-24", [{ id: "7", title: "OpenAI Agents Wrote Poetry", date: "2026-12-24", pub: "NYT" }], null), null, "short keys need a full match");
  ok(T.titleScore("openai reveals what caused its ai agents to hold a virtual wedding", "OpenAI Agents Wrote Poetry and Held Virtual Wedding in Experiment Gone Awry") < T.REAL_FUZZY_MIN,
    "earlier related story is below the real-headline fuzzy threshold");

  T._resolve.resMemo.clear();
  const kv = makeKV({
    "rlook:NYT": "rlook1\nopenai reveals what caused its ai agents to hold a virtual wedding\topenai agents wedding cause\tbusiness\t\t2026-12-24\n",
    "pub:nyt-proquest:2026-12": JSON.stringify([
      { paper: "NYT", title: "OpenAI Agents Wrote Poetry and Held Virtual Wedding in Experiment Gone Awry", date: "2026-12-22",
        link: "https://library.access.arlingtonva.us/login?url=https://www.proquest.com/docview/3434219572?accountid=57895" }]),
  });
  const log = [];
  pqMock(RESULTS([["3434219572", "OpenAI Agents Wrote Poetry and Held Virtual Wedding in Experiment Gone Awry", "New York Times (Online) Dec 22, 2026."]]), log);
  let r = await resolve({ url: "https://www.nytimes.com/2026/12/24/business/openai-agents-wedding-cause.html",
    title: "OpenAI Reveals What Caused Its A.I. Agents to Hold a Virtual Wedding", date: "2026-12-24", format: "json" },
    { ALLOWED_ORIGIN: ORIGIN, NEWS_HISTORY: kv, LIB_USER: "u", LIB_PIN: "p" }, { origin: null });
  let j = await r.json();
  eq([j.resolved, j.to], [false, "https://www.nytimes.com/2026/12/24/business/openai-agents-wedding-cause.html"],
    "known publisher headline with no matching record falls back instead of an earlier related story");
}

console.log("techmeme tests: " + n + " passed");

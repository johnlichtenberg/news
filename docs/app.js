import { combineFeeds, filterItems, filterByQuery, mergeSearchHits, dayLabel, clockET, feedLists, nextOlderMonth, monthLabel, sectionsFor, subsectionsFor, isKnownSection, resolveSection, canonicalSection, resolveSub, paperFromHash, xtextSrc } from "./lib.js";
import { tmHref, tmPermalink, tmClusters, tmFilter, tmDiscussionSummary } from "./techmeme.js";

const RELAY = "https://news-feeds-relay.johnlichtenberg.workers.dev";
const LIB_PREFIX = "https://library.access.arlingtonva.us/login?url=https://www.proquest.com/docview/";
const LIB_SUFFIX = "?accountid=57895";
const libraryLink = (id) => LIB_PREFIX + id + LIB_SUFFIX;
const goLink = (id) => RELAY + "/go?id=" + encodeURIComponent(id);
// Prefer the Worker sign-in bounce; fall back to the plain library docview URL when the id is missing.
const articleHref = (it) => {
  const id = it && (it.doc || it.id);
  return id && /^\d{3,15}$/.test(id) ? goLink(id) : (it && it.link) || libraryLink(id || "");
};
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// results: feed id -> latest /feed/<id> response (this month + last month).
// extra: feed id -> Map(month -> items) for months fetched with "Load older" (or all months, when searching).
const state = { results: new Map(), extra: new Map(), items: [], paper: "All", section: "All", sub: "All", q: "", hits: [], notice: "",
  loading: false, loadingOlder: false, loadingAllOlder: false, searching: false,
  loadedAt: 0, failed: [], total: 0 };

function recompute() { state.items = combineFeeds(feedLists([...state.results.values()], state.extra)); }
const olderMonth = () => nextOlderMonth([...state.results.values()], state.extra);

async function loadMonth(month) {
  await Promise.all([...state.results.values()].filter((res) => (res.older || []).includes(month)).map(async (res) => {
    const r = await getJSON(`/feed/${encodeURIComponent(res.id)}/${month}`, false);
    if (!state.extra.has(res.id)) state.extra.set(res.id, new Map());
    state.extra.get(res.id).set(month, r.items || []);
  }));
}

async function loadOlder() {
  const month = olderMonth();
  if (!month || state.loadingOlder || state.loadingAllOlder) return;
  state.loadingOlder = true; render();
  try {
    await loadMonth(month);
  } catch (e) {
    state.failed = ["older articles (" + e.message + ")"];
  } finally {
    state.loadingOlder = false; recompute(); render();
  }
}

// History is small: when a search is active, load every remaining month so headlines are searchable.
async function loadAllOlder() {
  if (state.loadingAllOlder || !olderMonth()) return;
  state.loadingAllOlder = true; render();
  try {
    while (olderMonth()) {
      await loadMonth(olderMonth());
      recompute(); render();
    }
  } catch (e) {
    state.failed = ["older articles (" + e.message + ")"];
  } finally {
    state.loadingAllOlder = false; recompute(); render();
  }
}

function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const s = h.get("section"), sub = h.get("sub");
  state.paper = paperFromHash(location.hash);
  state.section = s && isKnownSection(s) ? (canonicalSection(s, state.paper) || "All") : "All";
  state.sub = resolveSub(state.section, sub, state.paper);
}
function writeHash() {
  const h = new URLSearchParams();
  if (state.paper !== "All") h.set("paper", state.paper);
  if (state.section !== "All") h.set("section", state.section);
  if (state.sub && state.sub !== "All") h.set("sub", state.sub);
  const next = h.toString() ? "#" + h.toString() : location.pathname + location.search;
  history.replaceState(null, "", next);
}

function card(it, now) {
  const a = el("article", "story " + it.paper.toLowerCase());
  const meta = el("div", "meta");
  meta.append(el("span", "paper", it.paper));
  if (it.date) { const t = el("time", "when", dayLabel(it.date, now)); t.dateTime = it.date; meta.append(t); }
  if (it.section) meta.append(el("span", "section", it.section));
  if (it.sub) meta.append(el("span", "subsection", it.sub));
  const h = el("h2");
  const link = el("a", null, it.title);
  link.href = articleHref(it); link.target = "_blank"; link.rel = "noopener noreferrer";
  link.referrerPolicy = "no-referrer";
  link.title = "Open in ProQuest (Arlington library sign-in)";
  h.append(link);
  a.append(meta, h);
  if (it.snippet) a.append(el("p", "snippet", it.snippet));
  return a;
}

function visibleList() {
  const q = (state.q || "").trim();
  let list = filterItems(state.items, state.paper, state.section, state.sub);
  if (q) list = filterByQuery(list, q);
  if (q.length >= 3) list = mergeSearchHits(list, state.hits, state.paper, libraryLink, state.section, state.sub);
  return list;
}

function renderSectionTabs() {
  const nav = $("#sections");
  if (!nav) return;
  const tabs = sectionsFor(state.items, state.paper);
  if (state.section !== "All" && !tabs.includes(state.section)) {
    state.section = "All";
    state.sub = "All";
    writeHash();
  }
  nav.hidden = tabs.length === 0;
  const labels = ["All", ...tabs];
  const have = [...nav.querySelectorAll("button")].map((b) => b.dataset.section);
  if (have.join("|") !== labels.join("|")) {
    nav.replaceChildren(...labels.map((name) => {
      const b = el("button");
      b.type = "button";
      b.dataset.section = name;
      b.textContent = name;
      return b;
    }));
  }
  for (const b of nav.querySelectorAll("button")) {
    b.setAttribute("aria-pressed", String(b.dataset.section === state.section));
  }
  const on = nav.querySelector('button[aria-pressed="true"]');
  if (on && typeof on.scrollIntoView === "function") {
    try { on.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "instant" }); } catch { /* ignore */ }
  }
}

function renderSubTabs() {
  const nav = $("#subs");
  if (!nav) return;
  const names = subsectionsFor(state.items, state.paper, state.section);
  if (state.sub !== "All" && !names.includes(state.sub)) {
    state.sub = "All";
    writeHash();
  }
  nav.hidden = names.length === 0;
  if (!names.length) {
    nav.replaceChildren();
    return;
  }
  const labels = [["All", "All " + state.section], ...names.map((n) => [n, n])];
  const have = [...nav.querySelectorAll("button")].map((b) => b.dataset.sub + ":" + b.textContent);
  const want = labels.map(([v, t]) => v + ":" + t);
  if (have.join("|") !== want.join("|")) {
    nav.replaceChildren(...labels.map(([value, text]) => {
      const b = el("button");
      b.type = "button";
      b.dataset.sub = value;
      b.textContent = text;
      return b;
    }));
  }
  for (const b of nav.querySelectorAll("button")) {
    b.setAttribute("aria-pressed", String(b.dataset.sub === state.sub));
  }
  const on = nav.querySelector('button[aria-pressed="true"]');
  if (on && typeof on.scrollIntoView === "function") {
    try { on.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "instant" }); } catch { /* ignore */ }
  }
}

// ---- Techmeme tab -------------------------------------------------------------
async function loadTechmeme(fresh = false) {
  if (state.tmLoading) return;
  if (!fresh && state.tm && Date.now() - state.tmLoadedAt < 5 * 60 * 1000) return;
  state.tmLoading = true; state.tmError = ""; render();
  try {
    const j = await getJSON("/techmeme", fresh);
    state.tm = { clusters: tmClusters(j), updated: typeof j.updated === "string" ? j.updated : "", stale: !!j.stale };
    state.tmLoadedAt = Date.now();
  } catch (e) {
    state.tmError = e.message;
  } finally {
    state.tmLoading = false; render();
  }
}

function tmLink(link, cls, text, clusterDate) {
  const a = el("a", cls, text);
  const href = tmHref(link, RELAY, clusterDate);
  a.href = href || "#";
  a.target = "_blank"; a.rel = "noopener noreferrer";
  a.referrerPolicy = "no-referrer";
  if (link.lib) {
    a.classList.add("lib");
    a.title = "Opens the Arlington library copy when it is available, otherwise the publisher page";
  }
  return a;
}

function tmLibBadge(link) {
  if (!link.lib) return null;
  const b = el("span", "libbadge", "Library");
  b.title = "Available through the Arlington library";
  return b;
}

function tmDiscussion(it) {
  const groups = tmDiscussionSummary(it.discussion);
  if (!groups.length) return null;
  const d = el("details", "tmdisc");
  const total = groups.reduce((n, g) => n + g.count, 0);
  d.append(el("summary", null, "Discussion (" + total + "): " + groups.map((g) => g.label + " " + g.count).join(" \u00b7 ")));
  for (const g of groups) {
    const row = el("div", "tmdiscgroup");
    row.append(el("span", "tmlabel", g.label + ":"));
    g.links.forEach((l, i) => {
      if (i) row.append(document.createTextNode(" \u00b7 "));
      row.append(tmLink(l, "tmdisclink", l.source || l.title || "post"));
    });
    if (g.count > g.links.length) row.append(el("span", "tmmore", " +" + (g.count - g.links.length) + " more"));
    d.append(row);
  }
  return d;
}

function tmRelated(it, clusterDate) {
  const rel = (Array.isArray(it.related) ? it.related : []).filter((r) => r && r.url);
  if (!rel.length) return null;
  const d = el("div", "tmrelated");
  d.append(el("span", "tmlabel", "More:"));
  rel.forEach((r, i) => {
    const span = el("span", "tmrel");
    if (i) d.append(document.createTextNode(" \u00b7 "));
    span.append(tmLink(r, null, r.source || r.title, clusterDate));
    const b = tmLibBadge(r);
    if (b) span.append(b);
    span.title = r.title || "";
    d.append(span);
  });
  const n = Number(it.relatedCount) || rel.length;
  if (n > rel.length) d.append(el("span", "tmmore", " +" + (n - rel.length) + " more"));
  return d;
}

function tmItem(it, lead, clusterDate) {
  const box = el("div", lead ? "tmlead" : "tmmoreitem");
  const meta = el("div", "meta");
  meta.append(el("span", "tmsource", it.source || ""));
  if (it.author && lead) meta.append(el("span", "tmauthor", it.author));
  const b = tmLibBadge(it);
  if (b) meta.append(b);
  const h = el(lead ? "h2" : "h3", lead ? "tmheadline" : "tmsubhead");
  h.append(tmLink(it, null, it.title, clusterDate));
  box.append(meta, h);
  if (it.summary) box.append(el("p", "snippet tmsummary", it.summary));
  const rel = tmRelated(it, clusterDate);
  if (rel) box.append(rel);
  const disc = tmDiscussion(it);
  if (disc) box.append(disc);
  return box;
}

function tmCluster(c) {
  const art = el("article", "story tmcluster");
  const date = c.lead.date || "";
  art.append(tmItem(c.lead, true, date));
  for (const m of c.more) art.append(tmItem(m, false, m.date || date));
  if (c.lead.id) {
    const foot = el("div", "tmfoot");
    foot.append(tmLink({ url: tmPermalink(c.lead.id) }, "tmpermalink", "Techmeme"));
    art.append(foot);
  }
  return art;
}

function renderTechmeme() {
  const box = $("#list");
  const clusters = state.tm ? tmFilter(state.tm.clusters, state.q) : [];
  const nodes = [];
  let section = "";
  for (const c of clusters) {
    if (c.section !== section) { section = c.section; nodes.push(el("h2", "tmsection", section)); }
    nodes.push(tmCluster(c));
  }
  box.replaceChildren(...nodes);
  const empty = $("#empty");
  empty.hidden = clusters.length > 0 || state.tmLoading;
  empty.textContent = state.tmError && !state.tm ? "Couldn't load Techmeme (" + state.tmError + ")."
    : (state.q || "").trim() ? "No matching Techmeme stories." : "No Techmeme stories right now.";
  $("#count").textContent = clusters.length ? clusters.length + (clusters.length === 1 ? " story" : " stories") : "";
  $("#older").hidden = true;
  const s = $("#status");
  if (state.tmLoading && !state.tm) s.textContent = "Loading Techmeme\u2026";
  else if (state.tm) s.textContent = (state.tm.updated ? "Techmeme page: " + state.tm.updated : "Techmeme")
    + (state.tm.stale ? " \u00b7 showing the last saved copy" : "") + (state.tmError ? " \u00b7 couldn't refresh: " + state.tmError : "");
  else s.textContent = "";
}

// x-text tab: lazily embed same-origin /x-text/ and keep the iframe mounted when hidden.
let newsScroll = 0;
function syncXtext() {
  const on = state.paper === "x-text";
  const was = document.body.classList.contains("xtext-on");
  if (on && !was) newsScroll = scrollY;
  const frame = $("#xtext");
  if (frame) {
    const next = xtextSrc(frame.getAttribute("src"), state.paper);
    if (next && frame.getAttribute("src") !== next) frame.setAttribute("src", next);
    frame.hidden = !on;
  }
  document.body.classList.toggle("xtext-on", on);
  if (!on && was) scrollTo(0, newsScroll);
}

function render() {
  for (const b of document.querySelectorAll("#papers button")) b.setAttribute("aria-pressed", String(b.dataset.paper === state.paper));
  if (state.paper === "x-text") {
    $("#sections").hidden = true;
    $("#subs").hidden = true;
    $("#older").hidden = true;
    syncXtext();
    return;
  }
  syncXtext();
  if (state.paper === "Techmeme") {
    $("#sections").hidden = true;
    $("#subs").hidden = true;
    $("#q").placeholder = "Filter Techmeme stories";
    renderTechmeme();
    return;
  }
  $("#q").placeholder = "Search (press Search for full text)";
  renderSectionTabs();
  renderSubTabs();
  const now = Date.now();
  const q = (state.q || "").trim();
  const list = visibleList();
  const box = $("#list");
  box.replaceChildren(...list.map((it) => card(it, now)));
  const empty = $("#empty");
  empty.hidden = list.length > 0 || state.loading;
  empty.textContent = q ? "No matching articles." : "No articles right now.";
  $("#count").textContent = list.length ? `${list.length} ${q ? "match" + (list.length === 1 ? "" : "es") : "article" + (list.length === 1 ? "" : "s")}` : "";
  const older = olderMonth(), btn = $("#older");
  btn.hidden = !older || state.loading || !!q;
  btn.disabled = state.loadingOlder || state.loadingAllOlder;
  btn.textContent = state.loadingOlder ? "Loading\u2026" : older ? `Load older (${monthLabel(older)})` : "";
  const s = $("#status");
  if (state.loading) s.textContent = `Loading feeds\u2026 ${state.results.size}/${state.total || "?"}`;
  else if (state.loadingAllOlder) s.textContent = "Loading older months for search\u2026";
  else if (state.searching) s.textContent = "Searching full text\u2026";
  else if (state.notice) s.textContent = state.notice;
  else if (state.loadedAt) s.textContent = `Updated ${clockET(state.loadedAt)}` + (state.failed.length ? ` \u00b7 couldn't load: ${state.failed.join(", ")}` : "");
  else s.textContent = "";
}

async function getJSON(path, fresh, signal) {
  const r = await fetch(RELAY + path, { cache: fresh ? "no-cache" : "default", mode: "cors", credentials: "omit", signal });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}

async function load(fresh = false) {
  if (state.loading) return;
  state.loading = true; state.failed = [];
  const btn = $("#refresh"); btn.disabled = true; btn.classList.add("spin");
  try {
    const { feeds } = await getJSON("/feeds", false);
    state.total = feeds.length;
    render();
    await Promise.all(feeds.map(async (f) => {
      let res;
      try { res = await getJSON("/feed/" + encodeURIComponent(f.id), fresh); } catch { res = { ...f, ok: false, items: [] }; }
      if (!res.ok) { state.failed.push(f.paper); const old = state.results.get(f.id); if (old) res = old; }
      state.results.set(f.id, res);
      recompute();
      render();
    }));
    for (const k of [...state.results.keys()]) if (!feeds.some((f) => f.id === k)) state.results.delete(k);
    state.loadedAt = Date.now();
    if ((state.q || "").trim()) loadAllOlder();
  } catch (e) {
    state.failed = ["feeds (" + e.message + ")"];
  } finally {
    state.loading = false; btn.disabled = false; btn.classList.remove("spin");
    recompute();
    render();
  }
}

let searchAbort = null, searchGen = 0;
function onQueryInput() {
  if (state.paper === "Techmeme") { state.q = $("#q").value; render(); return; }
  state.q = $("#q").value;
  const q = state.q.trim();
  // Typing filters saved headlines only. Full-text results from an earlier query no longer apply.
  if (q !== state.hitsQ) { state.hits = []; state.notice = ""; state.searching = false; searchGen++; if (searchAbort) searchAbort.abort(); }
  render();
  if (q) loadAllOlder();
}

// Full-text (relay) search runs only when the keyboard's Search / Enter key is pressed.
function submitSearch(e) {
  if (e) e.preventDefault();
  const q = ($("#q").value || "").trim();
  state.q = $("#q").value;
  if (state.paper === "Techmeme") { $("#q").blur(); render(); return; }
  if (q.length < 3) return;
  $("#q").blur();
  remoteSearch(q);
}

async function remoteSearch(q) {
  if (searchAbort) searchAbort.abort();
  const ac = new AbortController();
  searchAbort = ac;
  const gen = ++searchGen;
  state.searching = true; render();
  try {
    const j = await getJSON("/search?q=" + encodeURIComponent(q), true, ac.signal);
    if (gen !== searchGen || state.q.trim() !== q) return;
    state.hits = Array.isArray(j.items) ? j.items : [];
    state.hitsQ = q;
    state.notice = typeof j.notice === "string" ? j.notice : "";
    if (/\bbusy\b/i.test(state.notice)) {
      await new Promise((r) => setTimeout(r, 3000));
      if (gen !== searchGen || state.q.trim() !== q) return;
      const j2 = await getJSON("/search?q=" + encodeURIComponent(q), true, ac.signal);
      if (gen !== searchGen || state.q.trim() !== q) return;
      state.hits = Array.isArray(j2.items) ? j2.items : [];
      state.notice = typeof j2.notice === "string" ? j2.notice : "";
    }
  } catch (e) {
    if (e.name === "AbortError") return;
    if (gen !== searchGen) return;
    // Headline matches stay; body-text hits are skipped when the relay fails.
  } finally {
    if (gen === searchGen) state.searching = false;
    render();
  }
}

function init() {
  readHash();
  $("#papers").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-paper]"); if (!b) return;
    const next = b.dataset.paper;
    const prev = state.paper;
    if (next === "Techmeme") loadTechmeme(false);
    state.section = resolveSection(state.section, state.paper, next);
    state.paper = next;
    state.sub = resolveSub(state.section, state.sub, state.paper);
    writeHash(); render();
    if (next === "x-text") scrollTo(0, 0);
    else if (prev !== "x-text") scrollTo(0, 0);
  });
  $("#sections").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-section]"); if (!b) return;
    state.section = b.dataset.section;
    state.sub = "All";
    writeHash(); render(); scrollTo(0, 0);
  });
  $("#q").addEventListener("input", onQueryInput);
  $("#q").addEventListener("keydown", (e) => { if (e.key === "Enter") submitSearch(e); });
  $("#refresh").addEventListener("click", () => (state.paper === "Techmeme" ? loadTechmeme(true) : load(true)));
  $("#older").addEventListener("click", loadOlder);
  $("#subs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-sub]"); if (!b) return;
    state.sub = b.dataset.sub || "All";
    writeHash(); render(); scrollTo(0, 0);
  });
  addEventListener("hashchange", () => { readHash(); if (state.paper === "Techmeme") loadTechmeme(false); render(); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (state.paper === "Techmeme") { if (Date.now() - state.tmLoadedAt > 5 * 60 * 1000) loadTechmeme(true); }
    else if (state.paper !== "x-text" && Date.now() - state.loadedAt > 5 * 60 * 1000) load(true);
  });
  render();
  load(false);
  if (state.paper === "Techmeme") loadTechmeme(false);
}

init();

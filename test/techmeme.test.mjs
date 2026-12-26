// node test/techmeme.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmHref, tmPermalink, tmClusters, tmFilter, tmDiscussionSummary, TM_SECTIONS } from "../docs/techmeme.js";

let n = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const ok = (c, m) => { assert.ok(c, m); n++; };
const RELAY = "https://news-feeds-relay.johnlichtenberg.workers.dev";

const free = { source: "Reuters", title: "A free story", url: "https://www.reuters.com/a" };
const wapo = { source: "Washington Post", title: "SEC & Anthropic", url: "https://www.washingtonpost.com/technology/2026/12/23/sec/", lib: "WAPO", date: "2026-12-23" };
eq(tmHref(free, RELAY), free.url, "free publications open directly");
const h = tmHref(wapo, RELAY);
ok(h.startsWith(RELAY + "/resolve?"), "covered paywalled publication opens through /resolve");
const q = new URL(h).searchParams;
eq([q.get("url"), q.get("title"), q.get("date")], [wapo.url, wapo.title, "2026-12-23"]);
eq(new URL(tmHref({ ...wapo, date: undefined }, RELAY, "2026-12-24")).searchParams.get("date"), "2026-12-24", "related links use the cluster date");
eq(tmHref({ url: "javascript:alert(1)", lib: "NYT" }, RELAY), "", "non-http links are not rendered");
eq(tmHref(null, RELAY), "");
eq(tmPermalink("261224p5"), "https://www.techmeme.com/261224/p5#a261224p5");
eq(tmPermalink("bad"), "https://www.techmeme.com/");

const data = { clusters: [
  { section: "Top News", lead: { ...free, id: "261224p5", related: [wapo], discussion: { X: { count: 5, links: [{ source: "@a", url: "https://x.com/a/1" }, { url: "javascript:x" }] } } },
    more: [{ source: "Bloomberg", title: "More coverage", url: "https://www.bloomberg.com/b" }, { title: "no url" }] },
  { section: "Sponsor Posts", lead: { title: "Sponsor", url: "https://sponsor.example/" }, more: [] },
  { section: "More News", lead: { title: "bad", url: "ftp://x" } },
  null,
] };
const cs = tmClusters(data);
eq(cs.length, 2);
eq(cs[0].more.map((m) => m.title), ["More coverage"], "malformed items dropped");
eq(cs[1].section, "Top News", "unknown section falls back");
eq(tmClusters(null), []);
eq(tmFilter(cs, "anthropic").length, 1, "filter looks into related coverage");
eq(tmFilter(cs, "bloomberg").length, 1, "filter looks into cluster items");
eq(tmFilter(cs, "").length, 2);
eq(tmFilter(cs, "zzz").length, 0);
eq(tmDiscussionSummary(data.clusters[0].lead.discussion), [{ label: "X", count: 5, links: [{ source: "@a", url: "https://x.com/a/1" }] }]);
eq(tmDiscussionSummary(undefined), []);
eq(TM_SECTIONS, ["Top News", "More News", "Earlier Picks"]);

// static page checks
const app = readFileSync(new URL("../docs/app.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../docs/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../docs/style.css", import.meta.url), "utf8");
const helpers = readFileSync(new URL("../docs/techmeme.js", import.meta.url), "utf8");
ok(html.includes('data-paper="Techmeme"'), "Techmeme tab beside the paper tabs");
ok(html.indexOf('data-paper="WSJ"') < html.indexOf('data-paper="Techmeme"'), "Techmeme follows WSJ");
ok(/from "\.\/techmeme\.js"/.test(app), "app loads the Techmeme helpers");
ok(/getJSON\("\/techmeme"/.test(app), "tab loads GET /techmeme");
const lib = readFileSync(new URL("../docs/lib.js", import.meta.url), "utf8");
ok(/p === "NYT" \|\| p === "WSJ" \|\| p === "Techmeme"/.test(lib) && /paperFromHash\(location\.hash\)/.test(app), "#paper=Techmeme is remembered in the hash");
ok(/Library/.test(app) && /libbadge/.test(app) && /\.libbadge/.test(css), "library indicator rendered and styled");
ok(/tmLink\(/.test(app) && /noopener noreferrer/.test(app), "links open safely");
ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(app + helpers), "Techmeme DOM built with textContent only");
ok(!/nytimes\.com|wsj\.com/.test(app + html + helpers), "no publisher links for NYT/WSJ in page sources");
ok(/\.tmcluster/.test(css) && /\.tmrelated/.test(css) && /\.tmdisc/.test(css), "cluster layout styled");
ok(/if \(state\.paper === "Techmeme"\) \{ state\.q/.test(app), "typing on the Techmeme tab filters locally");
ok(/state\.paper === "Techmeme" \? loadTechmeme\(true\) : load\(true\)/.test(app), "refresh reloads Techmeme on its tab");

console.log("techmeme page tests: " + n + " passed");

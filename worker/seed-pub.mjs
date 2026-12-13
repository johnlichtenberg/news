// One-time (and safe to re-run) seed for the cheap-CPU pipeline. Reads the stored month shards from KV (via wrangler),
// writes pub:<feed>:<month> (public copy), meta:<feed> and rcat:<paper> (recent catalog), after purging any Español
// item still stored. Dry run unless --write.   Usage: node worker/seed-pub.mjs [--write] [--from=<dir with kv dumps>]
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { FEEDS } from "./feeds.js";
import { keepItem } from "./parse.js";
import { pubText, metaKey, pubKey, recentKey } from "./ingest.js";
import { shardKey, indexKey } from "./history.js";
import { NEWS_SITEMAPS, parseUrlset, packEntry, etDay, fetchSitemapText } from "./sections.js";

const NS = "64d4a2262065442ca10a11f79c670480";
const write = process.argv.includes("--write");
const out = fs.mkdtempSync(path.join(process.env.TMPDIR || "/tmp", "seed-"));
fs.writeFileSync(path.join(out, "package.json"), "{}"); // wrangler keeps its cache next to the nearest package.json
const wr = (args) => execFileSync("npx", ["-y", "wrangler", ...args], { cwd: out, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 180000 });
const get = (key) => {
  try { return wr(["kv", "key", "get", key, "--namespace-id", NS, "--remote", "--text"]); }
  catch (e) { console.log("could not read", key, String(e.stderr || e.message).split("\n")[0].slice(0, 120)); return null; }
};
const put = (key, text) => {
  const f = path.join(out, key.replace(/[^a-z0-9-]/gi, "_"));
  fs.writeFileSync(f, text);
  if (write) wr(["kv", "key", "put", key, "--path", f, "--namespace-id", NS, "--remote"]);
};

for (const feed of FEEDS) {
  const idx = JSON.parse(get(indexKey(feed.id)) || '{"months":[]}');
  let latestSeen = 0;
  for (const m of idx.months) {
    const raw = get(shardKey(feed.id, m));
    if (!raw) continue;
    const shard = JSON.parse(raw);
    const keep = keepItem(feed);
    const kept = shard.items.filter(keep);
    if (kept.length !== shard.items.length) {
      console.log(feed.id, m, "purging", shard.items.length - kept.length, "Español items");
      put(shardKey(feed.id, m), JSON.stringify({ updated: new Date().toISOString(), items: kept }));
    }
    put(pubKey(feed.id, m), pubText(kept, feed));
    for (const it of kept) latestSeen = Math.max(latestSeen, it.seen || 0);
    console.log(feed.id, m, kept.length, "items");
  }
  put(metaKey(feed.id), JSON.stringify({ ok: true, fetched: new Date().toISOString(), latest: 0 }));
}

// Recent catalog: the last days of the stored monthly catalog (if any) plus today's news sitemap.
const cutoff = etDay(Date.now() - 5 * 86400000);
const seccat = JSON.parse(get("seccat") || "null");
for (const paper of ["NYT", "WSJ"]) {
  const rows = [];
  const have = new Set();
  const add = (e) => { if (e.slug && !have.has(e.slug) && (!e.date || e.date >= cutoff)) { have.add(e.slug); rows.push(packEntry(e)); } };
  try { for (const e of parseUrlset(await fetchSitemapText(NEWS_SITEMAPS[paper]), paper)) add(e); } catch (e) { console.log(paper, "sitemap failed", String(e.message || e)); }
  if (seccat) for (const r of seccat[paper.toLowerCase()] || []) add({ title: r[0], raw: r[1], slug: r[2], date: r[3], seg: r[4] });
  rows.sort((a, b) => (b[3] || "").localeCompare(a[3] || ""));
  put(recentKey(paper), JSON.stringify({ v: 1, updated: new Date().toISOString(), entries: rows.slice(0, 1200) }));
  console.log(paper, "recent catalog", Math.min(rows.length, 1200), "entries");
}
console.log(write ? "written" : "dry run (nothing written); files in " + out);

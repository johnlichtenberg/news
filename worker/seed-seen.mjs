// Adds "seen" (every sitemap slug looked at) to rcat:<paper> so the catalog cron can stop early. Dry run unless --write.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { NEWS_SITEMAPS, fetchSitemapText, quickSlug, decodeXml } from "./sections.js";
const NS = "64d4a2262065442ca10a11f79c670480";
const write = process.argv.includes("--write");
const dir = fs.mkdtempSync("/tmp/seedseen-"); fs.writeFileSync(path.join(dir, "package.json"), "{}"); fs.mkdirSync(path.join(dir, "node_modules", ".cache"), { recursive: true });
const wr = (a) => execFileSync("npx", ["-y", "wrangler", ...a], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 180000 });
for (const paper of ["NYT", "WSJ"]) {
  const d = JSON.parse(wr(["kv", "key", "get", "rcat:" + paper, "--namespace-id", NS, "--remote", "--text"]));
  const xml = await fetchSitemapText(NEWS_SITEMAPS[paper]);
  const slugs = [...xml.matchAll(/<loc>([^<]*)<\/loc>/gi)].map((m) => quickSlug(decodeXml(m[1].trim()), paper));
  d.seen = [...new Set([...slugs, ...(d.seen || []), ...d.entries.map((r) => r[2])])].slice(0, 4000);
  const f = path.join(dir, paper + ".json"); fs.writeFileSync(f, JSON.stringify(d));
  if (write) wr(["kv", "key", "put", "rcat:" + paper, "--path", f, "--namespace-id", NS, "--remote"]);
  console.log(paper, "entries", d.entries.length, "seen", d.seen.length, write ? "written" : "dry run");
}

// Map NYT and WSJ articles to each paper's own section tabs, using the papers'
// official assignment: the section segment in the official URL (and, when a
// title is known, public news sitemaps / official section RSS). ProQuest feeds
// have no section field and their links are docview URLs, so headlines are
// matched to those public URLs. Publisher URLs are never added to the public
// page or API items. Stored labels from the earlier shared vocabulary are
// remapped to official names when a URL match (or an unambiguous rename) exists.

const ET_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
});

export const SECTION_ORDER = [
  "U.S.", "Politics", "New York", "World", "Business", "Economy", "Technology",
  "Tech", "Markets & Finance", "Personal Finance", "Arts", "Books", "Lifestyle",
  "Style", "Food", "Travel", "Magazine", "Opinion", "Science", "Climate", "Health",
  "Well", "Sports", "The Athletic", "Real Estate", "Games", "Other",
];

export const sectionRank = (s) => {
  const i = SECTION_ORDER.indexOf(s);
  return i < 0 ? 99 : i;
};

// NYT path segment after /yyyy/mm/dd/ (or the effective section, e.g. us/politics -> politics).
// Labels are the paper's own section names, not a shared vocabulary.
const NYT_MAP = {
  world: "World",
  us: "U.S.",
  nyregion: "New York",
  education: "U.S.",
  politics: "Politics",
  elections: "Politics",
  business: "Business",
  economy: "Business",
  dealbook: "Business",
  technology: "Technology",
  personaltech: "Technology",
  science: "Science",
  climate: "Climate",
  space: "Science",
  weather: "Climate",
  energyenvironment: "Science",
  health: "Health",
  well: "Well",
  opinion: "Opinion",
  "sunday-review": "Opinion",
  arts: "Arts",
  movies: "Arts",
  music: "Arts",
  theater: "Arts",
  dance: "Arts",
  television: "Arts",
  artanddesign: "Arts",
  books: "Books",
  sports: "The Athletic",
  athletic: "The Athletic",
  style: "Style",
  fashion: "Style",
  "t-magazine": "Magazine",
  tmagazine: "Magazine",
  magazine: "Magazine",
  dining: "Food",
  food: "Food",
  cooking: "Food",
  travel: "Travel",
  realestate: "Real Estate",
  "your-money": "Business",
  yourmoney: "Business",
  upshot: "U.S.",
  obituaries: "U.S.",
  crosswords: "Games",
  games: "Games",
  quiz: "Games",
};

// WSJ first path segment (wsj.com/<section>/...). Labels match the live top nav.
const WSJ_MAP = {
  world: "World",
  "us-news": "U.S.",
  us: "U.S.",
  politics: "Politics",
  business: "Business",
  economy: "Economy",
  pro: "Business",
  "cio-journal": "Business",
  "cfo-journal": "Business",
  "cmo-today": "Business",
  "logistics-report": "Business",
  "risk-compliance-journal": "Business",
  tech: "Tech",
  technology: "Tech",
  science: "Science",
  health: "Health",
  opinion: "Opinion",
  "arts-culture": "Arts",
  arts: "Arts",
  sports: "Sports",
  style: "Style",
  lifestyle: "Lifestyle",
  "life-arts": "Lifestyle",
  food: "Lifestyle",
  travel: "Lifestyle",
  "real-estate": "Real Estate",
  finance: "Markets & Finance",
  markets: "Markets & Finance",
  "personal-finance": "Personal Finance",
  "market-data": "Markets & Finance",
};

// Newsletter / desk prefixes the papers put on some ProQuest headlines.
// Used only when no official URL is found. "Breaking news:" is stripped, not assigned.
const PREFIX_RE = /^(breaking news|the world|the morning|the evening|the gift|n\.?y\.? today|today'?s headlines|quote of the day|the daily|the local|from the front page|dealbook|on tech|opinion today|the opinions|the book review|science times|climate(?: forward| alert)?|the fashions|the good list|travel dispatch|where to eat|the veggie|watching|watch live|watch|shows|movies update|theater update|extra credit|word of the day|15-minute lesson plan|gameplay|special gameplay|upshot|corrections|opinion|daily briefing|well|your money|the t list|canada letter|the ethicist|learning network|ask the morning|on politics|politics)\s*:\s*/i;

// After prefixKey() (punctuation stripped): "n.y. today" -> "ny today".
const PREFIX_SECTION = {
  dealbook: "Business",
  "on tech": "Technology",
  "your money": "Business",
  "opinion today": "Opinion",
  "the opinions": "Opinion",
  opinion: "Opinion",
  "the book review": "Books",
  "science times": "Science",
  climate: "Climate",
  "climate forward": "Climate",
  "climate alert": "Climate",
  "the fashions": "Style",
  "the gift": "Style",
  "the good list": "Style",
  "beauty school": "Style",
  "travel dispatch": "Travel",
  "where to eat": "Food",
  "the veggie": "Food",
  watching: "Arts",
  "watch live": "Arts",
  watch: "Arts",
  shows: "Arts",
  "movies update": "Arts",
  "theater update": "Arts",
  "ny today": "New York",
  "the local": "New York",
  well: "Well",
  "the t list": "Magazine",
  "the ethicist": "Magazine",
  "canada letter": "World",
  "on politics": "Politics",
  politics: "Politics",
  gameplay: "Games",
  "special gameplay": "Games",
  "the morning": "Other",
  "the evening": "Other",
  "the world": "Other",
  "todays headlines": "Other",
  "quote of the day": "Other",
  "from the front page": "Other",
  "extra credit": "Other",
  "word of the day": "Other",
  "15-minute lesson plan": "Other",
  "learning network": "Other",
  corrections: "Other",
  upshot: "U.S.",
  "daily briefing": "Other",
  "ask the morning": "Other",
};

// Official NYT Opinion columnists listed on the Times RSS/Opinion page.
// A ProQuest headline ending ": Michelle Goldberg" is that column, not a guessed topic.
const OPINION_BYLINES = new Set([
  "Charles M. Blow", "Jamelle Bouie", "David Brooks", "Frank Bruni", "Gail Collins",
  "Ross Douthat", "Maureen Dowd", "Thomas L. Friedman", "Michelle Goldberg", "Ezra Klein",
  "Nicholas D. Kristof", "Paul Krugman", "Farhad Manjoo", "Bret Stephens", "The Editorial Board",
]);

export function bylineSection(title, paper) {
  if (paper && paper !== "NYT") return "";
  const m = /:\s*([^:]+)$/.exec(String(title || "").trim());
  if (!m) return "";
  const name = m[1].replace(/\s+/g, " ").trim();
  if (/^letters$/i.test(name)) return "Opinion";
  return OPINION_BYLINES.has(name) ? "Opinion" : "";
}

const STOP = new Set(("a an the of and to in for on with at by from as is are was were be or but this that it its " +
  "his her their up out over into about not").split(" "));

export function etDay(isoOrMs) {
  const t = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  return Number.isFinite(t) ? ET_DAY.format(t) : "";
}

// Same result as the original seven-pass version; passes that cannot match are skipped (free-plan CPU time).
const NON_ASCII = /[^\x00-\x7f]/;
export function normTitle(s) {
  let t = String(s || "");
  if (t.includes("&")) t = t.replace(/&amp;/gi, "and").replace(/&nbsp;/gi, " ").replace(/&#(?:x[0-9a-f]+|\d+);/gi, " ");
  if (NON_ASCII.test(t)) {
    t = t.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');
    t = t.replace(/[\u2013\u2014]/g, "-").replace(/\u00a0/g, " ");
  }
  if (t.includes("&")) t = t.replace(/&/g, " and ");
  t = t.toLowerCase();
  // U.S., A.I., D.N.C., N.Y. -> us, ai, dnc, ny so they match slugs.
  if (t.includes(".")) t = t.replace(/\b(?:[a-z]\.)+[a-z]\.?/g, (m) => m.replace(/\./g, ""));
  return t.replace(/[^a-z0-9]+/g, " ").trim();
}

function stem(w) {
  if (w.length <= 3) return w;
  if (w.endsWith("ies") && w.length > 5) return w.slice(0, -3) + "y";
  if (w.endsWith("sses")) return w.slice(0, -2);
  if (w.endsWith("ss")) return w;
  if (w.endsWith("s") && !w.endsWith("us")) return w.slice(0, -1);
  if (w.endsWith("ing") && w.length > 6) return w.slice(0, -3);
  if (w.endsWith("ed") && w.length > 5) return w.slice(0, -2);
  return w;
}

export function titleTokens(s) {
  return normTitle(s).split(" ").filter((w) => w.length > 1 && !STOP.has(w)).map(stem);
}

export function slugKey(slug) {
  let s = String(slug || "");
  s = s.replace(/-[0-9a-f]{8}$/i, "");
  if (s.endsWith(".html")) s = s.slice(0, -5);
  return normTitle(s.replace(/-/g, " "));
}

export function titleVariants(title) {
  const out = [], seen = new Set();
  const add = (t) => {
    t = String(t || "").trim();
    if (t && !seen.has(t)) { seen.add(t); out.push(t); }
  };
  add(title);
  const stripped = String(title || "").replace(PREFIX_RE, "").trim();
  add(stripped);
  if (stripped.includes("; ")) add(stripped.slice(0, stripped.indexOf("; ")).trim());
  if (stripped.includes(":")) {
    const i = stripped.lastIndexOf(":");
    const left = stripped.slice(0, i).trim(), right = stripped.slice(i + 1).trim();
    if (right && right.split(/\s+/).length <= 4 && /^[A-Z]/.test(right)) add(left);
  }
  const parts = stripped.split(/(?<=[.!?])\s+/);
  if (parts.length > 1 && parts[0].split(/\s+/).length >= 4) add(parts[0].replace(/[.!?]$/, ""));
  if (parts.length > 2) {
    const two = (parts[0] + " " + parts[1]).replace(/[.!?]$/, "");
    if (two.split(/\s+/).length >= 6) add(two);
  }
  add(stripped.replace(/:\s*(News Analysis|Review|Opinion|Editorial|Comment|Late Night ROUNDUP)\s*$/i, "").trim());
  return out;
}

export function prefixSection(title) {
  const m = /^([^:]{1,40}):\s+\S/.exec(String(title || ""));
  if (!m) return "";
  const key = m[1].toLowerCase().replace(/['’]/g, "").replace(/\./g, "").replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  return PREFIX_SECTION[key] || "";
}


// Official NYT masthead "SECTIONS" (and Opinion "TOPICS") from the public
// subnavmenu-usa menu, fetched 2026-12-02. A path's first segment is `raw`;
// the next segment is only treated as a subsection when it is one of these
// official children (article slugs are ignored). Cross-links to other
// top-level sections (Health under U.S., Science under World, and so on)
// are not stored as subsections; those stories keep their own section tab.
//
// raw-only desks whose section page is a child of a parent tab:
const NYT_RAW_SUB = {
  upshot: { section: "U.S.", sub: "The Upshot" },
  education: { section: "U.S.", sub: "Education" },
  obituaries: { section: "U.S.", sub: "Obituaries" },
  "your-money": { section: "Business", sub: "Your Money" },
  yourmoney: { section: "Business", sub: "Your Money" },
  dealbook: { section: "Business", sub: "DealBook" },
  economy: { section: "Business", sub: "Economy" },
  personaltech: { section: "Technology", sub: "Personal Tech" },
  weddings: { section: "Style", sub: "Love" },
  movies: { section: "Arts", sub: "Movies" },
  theater: { section: "Arts", sub: "Theater" },
  dance: { section: "Arts", sub: "Dance" },
  music: { section: "Arts", sub: "Music" },
  television: { section: "Arts", sub: "Television" },
  artanddesign: { section: "Arts", sub: "Visual Arts" },
};

// Official child segment under a parent raw (e.g. /world/europe/, /business/dealbook/).
const NYT_CHILD_SUB = {
  world: {
    africa: "Africa", americas: "Americas", asia: "Asia", australia: "Australia",
    canada: "Canada", europe: "Europe", middleeast: "Middle East",
  },
  business: {
    economy: "Economy", media: "Media", dealbook: "DealBook",
    "energy-environment": "Energy Transition",
  },
  technology: { personaltech: "Personal Tech" },
  arts: {
    dance: "Dance", music: "Music", television: "Television", design: "Visual Arts",
  },
  opinion: {
    contributors: "Guest Essays", editorials: "Editorials", letters: "Letters",
    politics: "Politics", "international-world": "World", "business-economics": "Business",
    technology: "Tech", environment: "Climate", health: "Health", culture: "Culture",
  },
  fashion: { weddings: "Love" },
};

// Newsletter prefixes that also name an official subsection.
const PREFIX_SUB = {
  upshot: "The Upshot",
  dealbook: "DealBook",
  "your money": "Your Money",
  "canada letter": "Canada",
};

// Official section + subsection labels from a paper's URL path segments.
export function labelsFor(paper, raw, seg) {
  const key = String(raw || "").toLowerCase();
  const child = String(seg || "").toLowerCase().replace(/\.html$/i, "");
  if (!key) return { section: "", sub: "" };
  if (paper === "WSJ") return { section: tabFor(paper, key), sub: "" };
  if (NYT_RAW_SUB[key]) {
    const hit = NYT_RAW_SUB[key];
    // A raw-level desk can still have a more specific child (fashion/weddings).
    const nested = (NYT_CHILD_SUB[key] || {})[child];
    return { section: hit.section, sub: nested || hit.sub };
  }
  const section = tabFor(paper, key);
  const sub = (NYT_CHILD_SUB[key] || {})[child] || "";
  return { section, sub };
}

export function prefixLabels(title) {
  const section = prefixSection(title);
  if (!section) return { section: "", sub: "" };
  const m = /^([^:]{1,40}):\s+\S/.exec(String(title || ""));
  if (!m) return { section, sub: "" };
  const key = m[1].toLowerCase().replace(/['’]/g, "").replace(/\./g, "").replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  return { section, sub: PREFIX_SUB[key] || "" };
}

export function tabFor(paper, raw) {
  const key = String(raw || "").toLowerCase();
  if (!key) return "";
  const map = paper === "WSJ" ? WSJ_MAP : NYT_MAP;
  return map[key] || "Other";
}

// Official article URL -> { raw, date, slug } using the path the paper itself uses.
export function sectionFromUrl(url, paper) {
  let u;
  try { u = new URL(String(url || "")); } catch { return null; }
  const host = u.hostname.replace(/^www\./, "");
  const path = u.pathname || "";
  if (paper === "NYT" || host === "nytimes.com") {
    if (host && host !== "nytimes.com") return null;
    if (/\/espanol\//.test(path)) return null;
    return nytFromPath(path);
  }
  if (paper === "WSJ" || host === "wsj.com") {
    if (host && host !== "wsj.com") return null;
    return wsjFromPath(path);
  }
  return null;
}

function nytFromPath(path) {
  const m = /^\/(?:(interactive|live|video)\/)?(\d{4})\/(\d{2})\/(\d{2})\/([^/]+)(?:\/([^/]+))?/.exec(path);
  if (m) {
    let raw = m[5].toLowerCase();
    let sub = (m[6] || "").toLowerCase();
    if (sub.endsWith(".html")) sub = sub.slice(0, -5);
    // Politics is a top-level NYT section whose articles live under /us/politics/ and /us/elections/.
    if (raw === "us" && (sub === "politics" || sub === "elections")) { raw = "politics"; sub = ""; }
    const slug = lastSeg(path);
    return { paper: "NYT", raw, date: `${m[2]}-${m[3]}-${m[4]}`, slug, seg: sub || "", kind: m[1] || "dated" };
  }
  if (path.startsWith("/athletic/")) {
    const d = /\/(\d{4})\/(\d{2})\/(\d{2})\//.exec(path);
    return { paper: "NYT", raw: "athletic", date: d ? `${d[1]}-${d[2]}-${d[3]}` : "", slug: lastSeg(path), seg: "", kind: "athletic" };
  }
  const parts = path.split("/").filter(Boolean);
  if (!parts.length) return null;
  const raw0 = parts[0].toLowerCase();
  const seg0 = (parts[1] || "").toLowerCase().replace(/\.html$/i, "");
  return { paper: "NYT", raw: raw0, date: "", slug: lastSeg(path), seg: seg0 === lastSeg(path).toLowerCase() ? "" : seg0, kind: "other" };
}

function wsjFromPath(path) {
  const parts = path.split("/").filter(Boolean);
  if (!parts.length) return null;
  return { paper: "WSJ", raw: parts[0].toLowerCase(), date: "", slug: lastSeg(path).replace(/-[0-9a-f]{8}$/i, ""), seg: "", kind: "wsj" };
}

function lastSeg(path) {
  let s = path.replace(/\/+$/, "").split("/").pop() || "";
  if (s.endsWith(".html")) s = s.slice(0, -5);
  return s;
}

// ---- sitemap / RSS catalog -------------------------------------------------

export function parseLocs(xml) {
  return [...String(xml || "").matchAll(/<loc>([^<]+)<\/loc>/gi)].map((m) => decodeXml(m[1].trim()));
}

export function decodeXml(s) {
  return s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

const TAG_RES = new Map();
function tagText(block, name) {
  let re = TAG_RES.get(name);
  if (!re) { re = new RegExp(`<${name}(?:\\s[^>]*)?>([^<]*)</${name}\\s*>`, "i"); TAG_RES.set(name, re); }
  const m = re.exec(block);
  return m ? decodeXml(m[1].trim()) : "";
}

// urlset (monthly or Google news sitemap) -> catalog entries.
// skipSlug (optional): called with the URL's slug before anything else is parsed; true skips the entry.
export function quickSlug(url, paper) {
  const path = String(url).replace(/^https?:\/\/[^/]+/i, "").replace(/[?#].*$/, "").replace(/\/+$/, "");
  let seg = path.slice(path.lastIndexOf("/") + 1);
  if (seg.endsWith(".html")) seg = seg.slice(0, -5);
  return paper === "WSJ" ? seg.replace(/-[0-9a-f]{8}$/i, "") : seg;
}

export function parseUrlset(xml, paper, skipSlug) {
  const out = [];
  const blocks = String(xml || "").match(/<url\b[\s\S]*?<\/url\s*>/gi) || [];
  for (const block of blocks) {
    const url = tagText(block, "loc");
    if (!url) continue;
    if (skipSlug && skipSlug(quickSlug(url, paper))) continue;
    const info = sectionFromUrl(url, paper);
    if (!info) continue;
    const title = tagText(block, "news:title");
    const pub = tagText(block, "news:publication_date") || tagText(block, "lastmod");
    if (pub && !info.date) info.date = etDay(pub);
    out.push({ title, url, ...info });
  }
  return out;
}

// RSS / Atom section feeds (titles + links) -> catalog entries. The feed's
// section is not used when the URL names a different home section: section
// fronts often feature stories from other desks.
export function parseRssEntries(xml, paper) {
  const out = [];
  const items = String(xml || "").match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item\s*>/gi) || [];
  for (const block of items) {
    let title = tagText(block, "title");
    title = title.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    let url = tagText(block, "link") || tagText(block, "guid");
    if (!/^https?:/i.test(url)) {
      const href = /<link[^>]+href="([^"]+)"/i.exec(block);
      url = href ? decodeXml(href[1]) : "";
    }
    const info = sectionFromUrl(url, paper);
    if (!title || !info) continue;
    const pub = tagText(block, "pubDate") || tagText(block, "dc:date");
    if (pub && !info.date) info.date = etDay(pub);
    out.push({ title, url, ...info });
  }
  return out;
}

export function catalogMonthUrl(paper, month) {
  const m = /^(\d{4})-(\d{2})$/.exec(month || "");
  if (!m) return "";
  const year = m[1], mo = +m[2];
  if (paper === "NYT") return `https://www.nytimes.com/sitemaps/new/sitemap-${year}-${String(mo).padStart(2, "0")}.xml.gz`;
  if (paper === "WSJ") return `https://www.wsj.com/sitemaps/web/wsj/en/sitemap_wsj_en_m${mo}_${year}.xml`;
  return "";
}

export const NEWS_SITEMAPS = {
  NYT: "https://www.nytimes.com/sitemaps/new/news.xml.gz",
  WSJ: "https://www.wsj.com/wsjsitemaps/wsj_google_news.xml",
};

// Official section RSS used by the Worker catalog (kept modest so one /feed
// refresh stays under the Cloudflare free-plan subrequest limit of 50).
// The backfill script can fetch a larger set from the box.
export const OFFICIAL_RSS = {
  NYT: [
    "https://rss.nytimes.com/services/xml/rss/nyt/HomePage.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/World.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/US.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/Politics.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/NYRegion.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/Business.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/Technology.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/Science.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/Health.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/Climate.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/Well.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/Opinion.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/Arts.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/Books.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/FashionandStyle.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/DiningandWine.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/Travel.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/Sports.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/Magazine.xml",
    "https://rss.nytimes.com/services/xml/rss/nyt/RealEstate.xml",
  ],
  WSJ: [
    "https://feeds.content.dowjones.io/public/rss/RSSWorldNews",
    "https://feeds.content.dowjones.io/public/rss/RSSUSnews",
    "https://feeds.content.dowjones.io/public/rss/socialpoliticsfeed",
    "https://feeds.content.dowjones.io/public/rss/WSJcomUSBusiness",
    "https://feeds.content.dowjones.io/public/rss/socialeconomyfeed",
    "https://feeds.content.dowjones.io/public/rss/RSSMarketsMain",
    "https://feeds.content.dowjones.io/public/rss/RSSWSJD",
    "https://feeds.content.dowjones.io/public/rss/RSSOpinion",
    "https://feeds.content.dowjones.io/public/rss/RSSArtsCulture",
    "https://feeds.content.dowjones.io/public/rss/RSSLifestyle",
    "https://feeds.content.dowjones.io/public/rss/latestnewsrealestate",
    "https://feeds.content.dowjones.io/public/rss/RSSPersonalFinance",
    "https://feeds.content.dowjones.io/public/rss/socialhealth",
    "https://feeds.content.dowjones.io/public/rss/rsssportsfeed",
  ],
};



// ---- matching --------------------------------------------------------------

function dayNum(d) {
  return /^\d{4}-\d{2}-\d{2}$/.test(d || "") ? +d.replace(/-/g, "") : 0;
}

function scoreSlug(title, slug, tt = titleTokens(title), st = titleTokens(slug)) {
  if (!tt.length || !st.length) return 0;
  const ts = new Set(tt), ss = new Set(st);
  let n = 0;
  for (const w of ss) if (ts.has(w)) n++;
  if (!n) return 0;
  const cov = n / ss.size, prec = n / ts.size;
  if (ss.size <= 2) return (cov === 1 && prec >= 0.5 && n >= 2) ? 1.3 : 0;
  const ok = (cov >= 0.75 && n >= 3) || (prec >= 0.8 && n >= 4) || (cov >= 0.6 && prec >= 0.5 && n >= 4);
  return ok ? cov * 1.5 + prec * 1.5 + Math.min(n, 8) * 0.08 : 0;
}

export function buildIndex(entries) {
  const titles = new Map(); // normTitle -> [entry]
  const slugs = new Map();
  const inv = new Map();
  for (const e of entries || []) {
    if (e.title) {
      const k = normTitle(e.title);
      if (k) {
        if (!titles.has(k)) titles.set(k, []);
        titles.get(k).push(e);
      }
    }
    if (e.slug) {
      const k = slugKey(e.slug);
      if (k) {
        if (!slugs.has(k)) slugs.set(k, []);
        slugs.get(k).push(e);
        for (const t of titleTokens(e.slug)) {
          if (!inv.has(t)) inv.set(t, []);
          inv.get(t).push(e);
        }
      }
    }
  }
  return { titles, slugs, inv };
}


// ---- precomputed index (free-plan CPU) ---------------------------------------
// A recent-catalog entry carries its normalized title key, slug key and slug tokens, so the Worker never
// re-normalizes the catalog on a request or a cron run. Row: [title, raw, slug, date, seg, key, skey, tokens].
export function packEntry(e) {
  return [e.title || "", e.raw || "", e.slug || "", e.date || "", e.seg || "",
    e.title ? normTitle(e.title) : "", e.slug ? slugKey(e.slug) : "", e.slug ? titleTokens(e.slug) : []];
}

export function unpackEntries(rows, paper) {
  return (rows || []).map((r) => ({ title: r[0], raw: r[1], slug: r[2], date: r[3], seg: r[4] || "", paper, k: r[5], sk: r[6], tk: r[7] || [] }));
}

// Same maps as buildIndex, from the precomputed keys.
export function buildIndexPre(entries) {
  const titles = new Map(), slugs = new Map(), inv = new Map();
  for (const e of entries || []) {
    if (e.k) {
      if (!titles.has(e.k)) titles.set(e.k, []);
      titles.get(e.k).push(e);
    }
    if (e.slug && e.sk) {
      if (!slugs.has(e.sk)) slugs.set(e.sk, []);
      slugs.get(e.sk).push(e);
      for (const t of e.tk) {
        if (!inv.has(t)) inv.set(t, []);
        inv.get(t).push(e);
      }
    }
  }
  return { titles, slugs, inv };
}

function pickSameRaw(list, date) {
  if (!list || !list.length) return null;
  let pick = list;
  const dn = dayNum(date);
  if (dn) {
    const close = list.filter((e) => e.date && Math.abs(dayNum(e.date) - dn) <= 3);
    if (close.length) pick = close;
  }
  const raws = new Set(pick.map((e) => e.raw));
  return raws.size === 1 || pick.length === 1 ? pick[0] : null;
}

// Match a ProQuest headline to a catalog entry. Returns { section, raw, how } or null.
function labelsFromHit(paper, hit, how) {
  const { section, sub } = labelsFor(paper, hit.raw, hit.seg);
  return { section, sub, raw: hit.raw, seg: hit.seg || "", how, url: hit.url };
}

export function matchHeadline(title, date, paper, index) {
  if (!title || !index) return null;
  for (const v of titleVariants(title)) {
    const hit = pickSameRaw(index.titles.get(normTitle(v)), date);
    if (hit) return labelsFromHit(paper, hit, "title");
    const slugHit = pickSameRaw(index.slugs.get(normTitle(v)), date);
    if (slugHit) return labelsFromHit(paper, slugHit, "slug-exact");
  }
  const cands = [];
  const seen = new Set();
  for (const v of titleVariants(title)) {
    const vt = titleTokens(v);
    const rare = [...new Set(vt)].sort((a, b) => (index.inv.get(a) || []).length - (index.inv.get(b) || []).length).slice(0, 12);
    for (const t of rare) {
      for (const rec of index.inv.get(t) || []) {
        const id = rec.url || rec.slug;
        if (seen.has(id)) continue;
        seen.add(id);
        let sc = scoreSlug(v, rec.slug, vt, rec.tk || titleTokens(rec.slug));
        if (sc <= 0) continue;
        if (date && rec.date) {
          const dd = Math.abs(dayNum(date) - dayNum(rec.date));
          if (dd <= 1) sc += 0.4;
          else if (dd <= 3) sc += 0.1;
          else if (dd > 10) sc -= 1.0;
        }
        cands.push([sc, rec]);
      }
    }
  }
  cands.sort((a, b) => b[0] - a[0]);
  if (!cands.length) return null;
  const best = cands[0], second = cands[1];
  const same = second && best[1].raw === second[1].raw;
  if (best[0] >= 2.2 && (!second || best[0] >= second[0] + 0.3 || same)) {
    return labelsFromHit(paper, best[1], "slug-score");
  }
  if (same && best[0] >= 2.0) {
    return labelsFromHit(paper, best[1], "slug-tied");
  }
  return null;
}

export function assignLabels(item, index) {
  if (!item) return { section: "", sub: "" };
  if (item.section) return { section: item.section, sub: item.sub || "" };
  const paper = item.paper || "";
  const found = index ? matchHeadline(item.title, item.date || "", paper, index) : null;
  if (found && found.section) return { section: found.section, sub: found.sub || "" };
  const prefixed = prefixLabels(item.title);
  if (prefixed.section) return prefixed;
  const byline = bylineSection(item.title, item.paper);
  return { section: byline || "", sub: "" };
}

export function assignSection(item, index) {
  return assignLabels(item, index).section;
}

function withLabels(it, labels) {
  if (!labels || !labels.section) return it;
  const next = { ...it, section: labels.section };
  if (labels.sub) next.sub = labels.sub;
  else if ("sub" in next) delete next.sub;
  return next;
}

// Fill missing section on a list. Does not overwrite an already stored section.
export function assignSections(items, index) {
  if (!items || !items.length) return items || [];
  return items.map((it) => {
    if (!it || it.section) return it;
    return withLabels(it, assignLabels(it, index));
  });
}

export const CATALOG_KEY = "seccat";
export const CATALOG_TTL_MS = 3 * 60 * 60 * 1000;
const UA = "news-feeds-relay (personal RSS reader)";

export async function fetchSitemapText(url) {
  const got = await fetchSitemap(url);
  if (got.unchanged) throw new Error("sitemap 304");
  return got.text;
}

// Same fetch, but with the validators of the previous fetch: a 304 means the sitemap is byte-identical to last time.
// Returns { unchanged: true } or { unchanged: false, text, etag, lastModified }.
export async function fetchSitemap(url, validators = null) {
  // Ask for the uncompressed body: inflating a gzip/br response costs several ms of the free plan's 10 ms CPU.
  const headers = { "User-Agent": UA, "Accept": "application/xml, text/xml, application/gzip, */*", "Accept-Encoding": "identity" };
  if (validators && validators.etag) headers["If-None-Match"] = validators.etag;
  else if (validators && validators.lastModified) headers["If-Modified-Since"] = validators.lastModified;
  const r = await fetch(url, { headers });
  if (r.status === 304 && validators) return { unchanged: true };
  if (!r.ok) throw new Error("sitemap " + r.status);
  const meta = { unchanged: false, etag: r.headers.get("etag") || "", lastModified: r.headers.get("last-modified") || "" };
  const buf = new Uint8Array(await r.arrayBuffer());
  // Some NYT ".gz" sitemaps are served as plain XML.
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    if (typeof DecompressionStream === "function") {
      const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
      return { ...meta, text: await new Response(stream).text() };
    }
  }
  return { ...meta, text: new TextDecoder("utf-8").decode(buf) };
}

// Build a matcher index from already-parsed catalog entries (tests / backfill).
export function indexFromEntries(nytEntries, wsjEntries) {
  return {
    NYT: buildIndex(nytEntries || []),
    WSJ: buildIndex(wsjEntries || []),
  };
}

export function matchLabelsWithCatalog(item, catalogs) {
  if (!item) return { section: "", sub: "" };
  const idx = catalogs && catalogs[item.paper];
  const found = idx ? matchHeadline(item.title, item.date || "", item.paper, idx) : null;
  if (found && found.section) return { section: found.section, sub: found.sub || "" };
  const prefixed = prefixLabels(item.title);
  if (prefixed.section) return prefixed;
  const byline = bylineSection(item.title, item.paper);
  return { section: byline || "", sub: "" };
}

export function matchWithCatalog(item, catalogs) {
  return matchLabelsWithCatalog(item, catalogs).section;
}

export const _catalog = { memo: null, inflight: null, reset() { this.memo = null; this.inflight = null; } };

export async function loadCatalog(env, now = Date.now(), month) {
  const mo = month || ET_DAY.format(now).slice(0, 7);
  if (_catalog.memo && _catalog.memo.month === mo && now - (_catalog.memo.at || 0) < CATALOG_TTL_MS) {
    return _catalog.memo.value;
  }
  if (_catalog.inflight) return _catalog.inflight;
  _catalog.inflight = loadCatalogFresh(env, now, mo).then((value) => {
    _catalog.memo = { month: mo, at: now, value };
    return value;
  }).finally(() => { _catalog.inflight = null; });
  return _catalog.inflight;
}

async function loadCatalogFresh(env, now, mo) {
  const kv = env && env.NEWS_HISTORY;
  if (kv) {
    try {
      const cached = await kv.get(CATALOG_KEY, "json");
      if (cached && cached.v === 2 && cached.month === mo && cached.updated && now - Date.parse(cached.updated) < CATALOG_TTL_MS) {
        return thawCatalog(cached);
      }
    } catch { /* rebuild */ }
  }
  const entries = { NYT: [], WSJ: [] };
  const jobs = [];
  for (const paper of ["NYT", "WSJ"]) {
    const news = NEWS_SITEMAPS[paper];
    const monthUrl = catalogMonthUrl(paper, mo);
    // Official section RSS is fetched by the backfill script, not here: a /feed
    // refresh must stay under the Cloudflare free-plan subrequest limit (redirects
    // on those feeds can push a parallel sitemap+RSS fetch over 50).
    if (news) jobs.push(fetchSitemapText(news).then((xml) => { entries[paper].push(...parseUrlset(xml, paper)); }).catch(() => {}));
    if (monthUrl) jobs.push(fetchSitemapText(monthUrl).then((xml) => { entries[paper].push(...parseUrlset(xml, paper)); }).catch(() => {}));
  }
  await Promise.all(jobs);
  const catalog = { month: mo, updated: new Date(now).toISOString(), entries };
  if (kv && (entries.NYT.length || entries.WSJ.length)) {
    try {
      // Store a compact form (no publisher URLs) so KV stays small and public dumps wouldn't leak links.
      await kv.put(CATALOG_KEY, JSON.stringify(freezeCatalog(catalog)));
    } catch { /* ignore */ }
  }
  return { month: mo, NYT: buildIndex(entries.NYT), WSJ: buildIndex(entries.WSJ), ok: !!(entries.NYT.length || entries.WSJ.length) };
}

function freezeCatalog(catalog) {
  const pack = (list) => (list || []).map((e) => [
    e.title || "", e.raw || "", e.slug || "", e.date || "", e.seg || "",
  ]);
  return { v: 2, month: catalog.month, updated: catalog.updated, nyt: pack(catalog.entries.NYT), wsj: pack(catalog.entries.WSJ) };
}

function thawCatalog(cached) {
  const unpack = (paper, rows) => (rows || []).map((r) => ({
    title: r[0], raw: r[1], slug: r[2], date: r[3], seg: r[4] || "", paper,
  }));
  return {
    month: cached.month,
    NYT: buildIndex(unpack("NYT", cached.nyt)),
    WSJ: buildIndex(unpack("WSJ", cached.wsj)),
    ok: true,
    cached: true,
  };
}

// Unambiguous renames from the first shared-tab vocabulary to official names.
// Ambiguous leftovers (NYT "U.S." may be U.S. or New York; "Science" may be
// Science or Climate; WSJ "Business" may be Business or Economy) are left
// until an official URL match overwrites them.
const LEGACY_RENAME = {
  NYT: { Tech: "Technology", Sports: "The Athletic", "Life & Arts": "Lifestyle", Markets: "Markets & Finance" },
  WSJ: { Markets: "Markets & Finance", "Life & Arts": "Lifestyle", Technology: "Tech" },
};

export function migrateSection(section, paper) {
  if (!section) return "";
  return (LEGACY_RENAME[paper] || {})[section] || section;
}

export function isLegacySection(section, paper) {
  if (!section) return false;
  return Object.prototype.hasOwnProperty.call(LEGACY_RENAME[paper] || {}, section);
}

function sameLabels(it, labels) {
  return (it.section || "") === (labels.section || "") && (it.sub || "") === (labels.sub || "");
}

export function applyCatalog(items, catalogs) {
  if (!items || !items.length) return items || [];
  return items.map((it) => {
    if (!it) return it;
    // Skip items that already have an official (non-legacy) label so a /feed
    // refresh does not rematch every stored headline against the full catalog.
    if (it.section && !isLegacySection(it.section, it.paper)) return it;
    const labels = matchLabelsWithCatalog(it, catalogs);
    if (labels.section) return sameLabels(it, labels) ? it : withLabels(it, labels);
    const migrated = migrateSection(it.section, it.paper);
    if (migrated && migrated !== it.section) return { ...it, section: migrated };
    return it;
  });
}

// One-shot / backfill rematch: overwrite section and subsection from the
// official URL catalog. Never used on the live /feed path (that rematch of
// a whole stored month is what previously exceeded the free-plan CPU limit).
export function rematchCatalog(items, catalogs) {
  if (!items || !items.length) return items || [];
  return items.map((it) => {
    if (!it) return it;
    const labels = matchLabelsWithCatalog(it, catalogs);
    if (labels.section) return sameLabels(it, labels) ? it : withLabels(it, labels);
    const migrated = migrateSection(it.section, it.paper);
    if (migrated && migrated !== it.section) return { ...it, section: migrated };
    return it;
  });
}


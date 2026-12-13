# News (NYT + WSJ via ProQuest)

A small personal headlines page: https://johnlichtenberg.github.io/news/

- Shows only John's two ProQuest RSS alert feeds (public, no sign-in needed to read the feeds):
  - NYT: `https://feeds.proquest.com/rss/2310267` ("New York Times (Online)")
  - WSJ: `https://feeds.proquest.com/rss/2310287` ("Wall Street Journal (Online)"; titles are "Headline; subhead",
    only the headline is kept)
- A search box at the top filters headlines instantly (case-insensitive, multi-word AND, quoted phrases). When a search is active, older months are loaded so every stored headline is searchable. Queries of three or more characters also call the Worker’s `/search`, which signs into ProQuest through the Arlington library EZproxy and runs a full-text search of the NYT and WSJ publication pages. Matching results (including ones not already on the page) show the headline plus a short snippet. If live search is unavailable, the box falls back to headlines and shows a quiet notice. Full article text is never on the page, in the repo, or in the API response.
- Each article shows paper · date, then the headline. No time is shown: the feed's pubDate timestamps are
  ProQuest's batch load times (both papers arrive in the same few-minute windows about every 80–90 minutes), not
  article publish times. The Worker reads pubDate as an ET day and keeps the timestamp internally as `ts`.
  Newest date first; within a date, by ProQuest docview id, highest first (numeric, NYT and WSJ mixed), in every filter and in loaded older months. Filters: All / NYT / WSJ, plus a row of section chips that follows the selected paper's own site navigation (NYT: U.S., Politics, New York, World, Business, Technology, Arts, Books, Lifestyle, Style, Food, Travel, Magazine, Opinion, Science, Climate, Health, Well, The Athletic, Real Estate, Games, Other; WSJ: World, Business, U.S., Politics, Economy, Tech, Markets & Finance, Opinion, Arts, Lifestyle, Real Estate, Personal Finance, Health, Style, Sports, Science, Other). Under All, one merged list is shown (shared names stay one tab; Technology also matches WSJ Tech, Sports also matches The Athletic). Empty section tabs are hidden. Switching papers keeps the selected section when the other paper has an equivalent tab, otherwise it returns to All sections. On a single paper, parent tabs include official subsections (NYT U.S. includes Politics and New York; Business includes Technology; Arts includes Books; Lifestyle includes Style, Food, Travel, Magazine, Well, and Real Estate). Selecting a NYT section that has official website subsections (U.S., World, Business, Arts, Lifestyle, Opinion, Technology) shows a second row of chips, including All <Section>, using those menu names and order. The selected subsection is kept in the URL hash as `sub`. The All view does not roll those families up. Paper, section and headline search combine. Each card shows paper · date · section (no times), using that paper's own section name, and the official subsection when there is one.
- Each headline (and each search-result headline) opens `GET /go?id=<docview id>` on the Worker. The Worker signs
  into EZproxy with the `LIB_USER` / `LIB_PIN` secrets and redirects the browser to a short-lived `connect?session=`
  ticket, so the library session cookie is set in the browser and the article opens already signed in. The PIN is
  never on the page, in the repo, or in the `/go` response. If sign-in fails, `/go` falls back to the plain library
  docview URL: `https://library.access.arlingtonva.us/login?url=https://www.proquest.com/docview/<id>?accountid=57895`.
- The feeds only hold ProQuest's newest batch, so the Worker keeps every headline it has ever seen (see below).
  The page loads this month and last month first; "Load older" adds earlier months one at a time.
- NYT en Español items are never shown or stored. The ProQuest feed has no language, source or section field for
  them (they're listed as "New York Times (Online)" like the rest), so `worker/lang.js` detects them from the
  headline: Spanish function words, ¿/¡ and accented letters, after removing Spanish place names common in English
  headlines (Los Angeles, El Paso, La Niña…). The Worker drops them from the live feed before anything is stored, and the public copy
  of every month is built through the same filter (`worker/seed-pub.mjs` also purges any old stored one).
- Section tabs come from the papers' own official URLs, not from a guessed topic and not from ProQuest. The alert feeds have no section field and only link to docview pages, so the Worker matches each headline to public NYT and WSJ news sitemaps, official section RSS, and monthly sitemaps (URL slugs). The stored tab is the official nav label for that URL path (for example NYT `/us/politics/` is Politics, `/nyregion/` is New York, `/technology/` is Technology; WSJ `/finance/` is Markets & Finance, `/economy/` is Economy, `/personal-finance/` is Personal Finance). Items that cannot be matched appear only under All, unless a labeled newsletter prefix (DealBook, N.Y. Today, On Tech, Daily Briefing…) or an official NYT Opinion columnist suffix names a desk. Publisher URLs never appear on the page or in the public API. The NYT Article Search API is not used (it would need a personal signup).
- The public page and the repo store only headline, date, optional section and subsection, and article link. Article text, when a fetcher
  has posted it, is kept privately in Workers KV (`text:<docviewId>`) and is used only for `/search`.
  See `TEXT-INGEST.md`. The RSS parser still never reads descriptions, abstracts, or full text from the feed.

## How it works

- `docs/` is the static site (GitHub Pages, `main` branch, `/docs`).
- `worker/` is the Cloudflare Worker `news-feeds-relay` (free plan). Secrets (not in the repo): `TEXT_TOKEN` guards
  `POST /text`; `LIB_USER` and `LIB_PIN` are the Arlington library username and PIN used only by the Worker to sign
  into EZproxy for live search.
  Browsers can't read RSS cross-origin, so the page asks the Worker. The Worker only fetches the two
  feeds in `worker/feeds.js`, parses them to JSON, and allows only `https://johnlichtenberg.github.io`.
  Results are cached for 5 minutes.
  - `GET /feeds` lists the feed ids.
  - `GET /feed/<id>` returns this month's and last month's history from storage (the cron keeps it current)
    (`items`: paper, title, date, optional `ts` (ISO pubDate), optional `section`, optional `sub`, link; `latest`: items in the live feed now; `months`: all stored months;
    `older`: months not included, for "Load older").
  - `GET /feed/<id>/<YYYY-MM>` returns one stored month (no upstream fetch).
  - `GET /search?q=...` (3–200 characters, rate limited, allowed origin only) runs a live ProQuest full-text search
    of NYT and WSJ (session cookie cached in KV, results cached for an hour, about 1 live search every few seconds,
    daily cap of about 200 upstream requests). It returns only matches: `{ id, paper, date, title, link, snippet?, section?, sub? }`.
    `snippet` is at most ~200 characters around the match. NYT en Español results are dropped. If ProQuest fails,
    it falls back to stored headlines and sets `notice`. Full text is never returned.
  - `POST /text` (bearer token, see `TEXT-INGEST.md`) writes `{ id, text }` to KV as `text:<docviewId>`.
- History (kept forever): Workers KV namespace `news-feeds-relay-NEWS_HISTORY` (binding `NEWS_HISTORY`,
  id `64d4a2262065442ca10a11f79c670480`; not x-text's `ARCHIVE`), sharded by month so no value nears KV's 25 MB limit:
  - `hist:<feed id>:<YYYY-MM>`: `{ updated, items: [{ paper, title, date, ts?, section?, sub?, link, id, seen }] }` (id = docview id, ts = pubDate timestamp
    when the feed gave one, filled in later if the live feed still has the item,
    seen = first-seen time). An item goes in the shard of the month (ET) it was first seen and is never duplicated.
  - `idx:<feed id>`: `{ updated, months: [newest first] }`.
  - `text:<docviewId>`: private article text (written only by `POST /text`). Also a monthly index `textm:<YYYY-MM>`
    so `/search` does not need a KV read per article. These keys are never served in full.
  - Each fetch merges the live batch into the current month's shard only, and writes only when it changed. The
    index is written once per feed per month. If ProQuest is down, the stored history is still served.
- Free Workers cron (4 triggers, see `CRON_JOBS` in worker.js). Cloudflare's free plan gives every request and every cron run
  10 ms of CPU, so nothing big is parsed or built on a request any more:
  - `hist:<feed>:<month>` stays the source of truth, but a run never parses it. `pub:<feed>:<month>` is the same month as the
    public JSON array the page receives. `meta:<feed>` holds the last fetch's state and the newest docview ids
    (`ids`, `unl` = stored without a section), so a run that finds nothing new reads no month at all.
  - Ingest, every 10 minutes, one feed per trigger (NYT at :00, :10, ...; WSJ at :05, :15, ...): fetch the ProQuest feed,
    skip ids already stored, label the new ones, and splice them in front of the stored bytes of `hist` and `pub`
    (nothing else is decoded or re-encoded). Items stored without a section get patched in place once a later catalog
    run can label them.
  - Catalog, at :26/:56 (NYT) and :28/:58 (WSJ): add the newest entries of that paper's public news sitemap to
    `rcat:<paper>` (only the last 5 days, with pre-normalized match keys, no publisher URLs). Section tabs for new items
    are matched against this small catalog. The month-wide sitemap match is the box script
    `node worker/backfill-sections.mjs --write`, which also refreshes the public copy.
  - `GET /feed/<id>` and `/feed/<id>/<month>` only concatenate stored bytes (about 3 ms). They never fetch upstream, so the
    page is at most ~10 minutes behind ProQuest (plus the 5-minute cache). `/search` fills in a missing section from the stored
    shard or the recent catalog. Without a KV binding (tests, local runs) `/feed/<id>` still fetches live.
  - After editing `hist:` by hand or with a script, refresh `pub:` with `node worker/seed-pub.mjs --write`
    (also seeds `meta:` and `rcat:`; dry run without `--write`).
  The page also refreshes when opened, on the Refresh button, and when you come back to the tab after 5 minutes.
- KV write budget (free tier 1,000/day): a feed writes (shard, public copy, state) only when ProQuest delivered something
  new, plus the state about once an hour; ProQuest delivers in batches, so that is a few dozen runs a day per feed. The
  catalogs write only when the sitemap has entries that are not stored yet (at most 96 a day).
  Size: roughly 250 bytes per headline, so even 2,000 headlines a month per feed is ~0.5 MB per shard.

## Importing a day's headlines

`node worker/import-history.mjs <lines.txt> <YYYY-MM-DD> [--write]` (dry run without `--write`). Lines are
`PAPER|ID|TITLE` or `PAPER|ID|SOURCE|TITLE`; rows whose SOURCE contains "Español"/"en Espanol" (or NYT headlines the
Spanish detector flags) are skipped. WSJ titles keep only the part before "; ", NYT titles drop a ": [Desk]" suffix.
Existing items are never overwritten; one `wrangler kv key put` per month key.

## Tests

```
npm test   # worker/worker.test.mjs (parser + Worker, fetch mocked) and test/lib.test.mjs (page logic)
```

## Deploy the Worker

```
cd worker && npx wrangler@3 deploy
```

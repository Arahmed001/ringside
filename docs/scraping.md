# Scraping

The owner decided on 2026-12-14 to gather data by scraping, for four gaps: weigh-ins, corners (with dates), money, and results. Scraped figures are
claims like any other: they go through `npm run research -- check` (the quote must be on the live page word for word, and a second site must agree)
or, for corners and results, through the proposals queue the owner approves. Nothing a scraper reads goes into the database directly.

## Rules the code keeps

- **Honest.** The scraper is the research fetcher: it sends `RingsideResearch/0.1 (+RESEARCH_CONTACT)`, never a browser's name.
- **Slow.** One request every 3 s per site (`RESEARCH_DELAY_MS`), longer if the site's robots.txt asks for a Crawl-delay; pages are cached for 14 days, so
  `check` reads the cached copy instead of asking again.
- **Stops at a refusal.** A 401, 403, 429 or 451, or a bot-challenge page, ends that site for the run: nothing more is asked of it, nothing is retried,
  no challenge is solved, no login, proxy or disguise is used. Tapology, BoxingScene and FightNews answer 403 to an honest scraper, and BoxRec puts a
  challenge in front of it (2026-12-14): those stay out unless they license their data. BoxRec is also on the never-fetch list.
- **robots.txt.** Obeyed, except on sites the owner lists in `data/research/robots-overrides.json`. Each entry names the site, the date, who approved it
  and why. The never-fetch list cannot be overridden (`npm run research -- lint` checks the file). Each run logs, once per site, the first page an
  override let through (on screen and in `data/research/override-log.jsonl`, which is not committed).

```json
[{ "host": "example.com", "approvedOn": "2026-12-14", "by": "owner", "why": "card results pages" }]
```

## Weigh-ins

```
npm run scrape -- weigh-ins [--site fightmag,thering,boxing247,wbc] [--since 2015-01-01] [--limit 200] --database ~/ringside-real/real.db
```

Walks each site's sitemaps for articles whose address is about a weigh-in (`make-weight`, `weigh-in`, `official-for`, `-weights`...; addresses about
MMA and other sports are skipped), and reads the lines those pages print for every bout on the card:

```
Ryan Garcia (145.5 lbs) vs. Conor Benn (146 lbs)
Sunny Edwards (112lbs / 50.80kg) vs. Adrian Curiel (112lbs / 50.80kg)
```

A line becomes two `weigh_in` claims (one per boxer, quote = the line) only when its two boxers meet in the database between two days before and four
days after the page's publication date, and only once there. The claims carry the database's spelling and card date, so two sites' claims for one bout line
up in the check. Pages titled as fight-night weights, second-day checks, ceremonial weigh-ins or rehydration are skipped, as are undated pages.

Output: `data/research/inbox/scraped-weigh-ins-<site>.jsonl`. Lines with no matching bout (other sports, cards the database does not hold, or a
spelling `sameBoxer` cannot match) are listed in `data/research/scrape-reports/` for a person to look at. Then:

```
npm run research -- check data/research/inbox/scraped-weigh-ins-*.jsonl data/research/inbox/weigh-ins*.jsonl
```

(`check FILE...` rewrites `checked.jsonl` with only those files' claims: keep the other kinds' lines, as the round notes in PLAN.md describe.)
A weight is verified when two sites agree within 0.5%; one site alone is held as single-source.

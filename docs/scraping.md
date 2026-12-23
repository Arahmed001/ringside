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
npm run scrape -- weigh-ins [--site fightmag,thering,boxing247,boxingnews,wbc,badlefthook,matchroom,queensberry,toprank,goldenboy,boxingnews24,boxinginsider] [--since 2015-01-01] [--limit 200] [--reread] --database ~/ringside-real/real.db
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

**The promoters' own pages** (round 230): Matchroom, Queensberry and Top Rank publish their cards' official weights. Their lines need no brackets
(`Artur Beterbiev 175 lbs. vs. Dmitry Bivol 174.1 lbs`), may be in stones (`MARK HEFFRON 11st 12lbs 4oz V LEWIS TAYLOR 11st`, read as 166.25 and 154 lb,
and the check reads stones as their pounds), or one boxer to a line with `V` on the line between. Two of them have no usable date:
- Top Rank prints only a weekday and day ("Friday, February 21"): the page is tried on each year that day fell on that weekday.
- Queensberry's posts all carry the date its blog moved (22 October 2024): the date is ignored (`undated` in lib/scrape/sites.ts).
Such a page is dated by its bouts: the date most of its lines' bouts share (a tie, or one match among three or more lines, dates nothing). A prose
report with no lines is dated by the one bout between two boxers named in its title.

**Golden Boy's bout sheets** (round 231, `--site goldenboy`): its "Official Weights" posts have no weights in their text, only a link ("Click HERE for PDF
of Bout Sheet") through an e-mail click counter to a PDF shared on Dropbox. The scraper follows the counter's redirects without reading any page
(lib/scrape/bout-sheets.ts), keeps where each post's link leads in `data/research/bout-sheets.json`, and reads the sheet from Dropbox's download address
(`dl=1`). The fetcher now reads a PDF's text (unpdf), a line to each line of type; a scanned sheet with no text is not read. A sheet gives each bout as the
names, the towns, the records and then "Weight: 159.8 lbs. Weight: 159.6 lbs.", and the claim's quote is those lines together. The post gives the title and
the date; the claim's note names the post. **Dropbox's robots.txt disallows shared links (`/scl/`) to bots**, so the sheets are read only once the owner
lists `dropbox.com` in `data/research/robots-overrides.json`; until then each post is reported as skipped with that reason.

**A sentence set in another fight** (round 231): a sentence is not read for this card's weights when the sentence before it, in the same paragraph, dates
another fight ("on Sept. 20", "at the time"). The Ring's Munguia v Surace report gave his 167.7 for the Bazinyan fight two months earlier.

**A comparison after the weight** (round 232): a sentence with "more than" or "less than" was skipped whole, as about another fight. When a weight in
pounds comes before the comparison ("…at 169.1 pounds (76.7 kilograms), more than a full pound than in each of his wins…"), only the words before it are
read; the quote is still the whole sentence. A comparison before any weight ("hadn't weighed in at more than 140¾ pounds before") is skipped as before.

**Boxing News 24 and Boxing Insider** (round 232, `--site boxingnews24,boxinginsider`): two more news sites whose robots.txt lets an honest bot read
posts. Premier Boxing Champions answers with a Cloudflare challenge, so it is not read. Sky Sports and Seconds Out also allow ordinary bots (only named AI
crawlers are refused); round 233 decides about both (below).

**Seconds Out, and sites that copy another** (round 233, `--site secondsout`): Seconds Out is read. Because it (and frankwarren.com) prints
Queensberry's reports word for word, the check counts them as one publisher with Queensberry (`SAME_PUBLISHER` in `lib/research/check.ts`): a weight on
both is still single-source, and they never outvote a third site together. Sky Sports is not read: its only article sitemap lists the last two days'
news, so its archive cannot be reached without crawling the site's pages.

**More sentences about another fight** (round 233, from the conflicts Boxing News 24 and Boxing Insider brought in). A sentence is skipped when it:
- sets the weight in a fight against someone not in this bout ("weighed 247 lbs for his fight against Dubois", when the bout is Joyce v Hrgovic). A
  title, a nationality or "former champion" before the name is passed over ("fight against WBC champion Devin Haney" still counts);
- says "started at", "the first time around", "for that fight", "last year", "the first time in his career", or reports a claim or a guess
  ("claims he's weighing", "could soon be weighing", "north of 270", "over the past few years");
- states a rule rather than a weight ("can't weigh over 170 lbs tomorrow", "the 170 lb. secondary weigh-in"), or a first try on the scale ("when he
  first stepped on to the scales").

A name before "'s opponent", "'s career" and the like ("Miller's opponent … Dinu came in at 237½") is not the one weighed. A page titled "on pace to make
weight" is a check days before the fight, not the weigh-in. A sentence now also ends after a result in capitals ("…won via seventh round TKO. Rios is…")
and after a fraction ("…with Kopylenko at 159½. There will be…"), so a weight is no longer read with the sentence after it.

The another-opponent rule applies only when the other fight follows this boxer's own weight within a few words; a sentence that gives the weight
and mentions another fight elsewhere ("fresh off a loss to Flanagan, weighed in at 135½") is still read. A bound is not a weight ("weighing in above
129lbs", "just over 260"), nor a limit missed ("failing to make the 118lb"); "failed to make weight, coming in at 169½" is read.

**Weights on the line under the names** (round 233, Seconds Out): "Andy Ruiz Jr vs Anthony Joshua" / "283lbs 7oz vs 237lbs 8oz" is read by the
bout-sheet reader, first weight to the first name; prose leaves such a line alone.

`--reread` reads every page again from the cache, however old, and asks only for pages never fetched: use it after a change to a reader, and after a
vendor load, so lines whose fight was not yet in the database (written to `data/research/scrape-reports/weigh-ins-<site>-unmatched.tsv`) are matched
then, at no cost to the sites. Most unmatched lines are undercard fights the vendor does not list (2 of the Paul vs Perry card's bouts are in its data).

Output: `data/research/inbox/scraped-weigh-ins-<site>.jsonl`. Lines with no matching bout (other sports, cards the database does not hold, or a
spelling `sameBoxer` cannot match) are listed in `data/research/scrape-reports/` for a person to look at. Then:

```
npm run research -- check data/research/inbox/scraped-weigh-ins-*.jsonl data/research/inbox/weigh-ins*.jsonl
```

(`check FILE...` reads those files' pages again; every other inbox file's claims stay in `checked.jsonl` with the last check's reading and are
compared with them, so a weight checked from one site still meets the other sites' (round 184). A claim in another file that was never checked is
left out until its own file is checked; the command says how many.)
A weight is verified when two sites agree within 0.5%; one site alone is held as single-source. Run the check over the `checked.jsonl` the last
check wrote: a page that has since refused the reader or gone keeps the quote that check read on it (round 183), so a re-check does not wear
confirmations away.

Prose weigh-ins (round 178): the same pages are also read for sentences such as "Barrios weighed 147 pounds, while Garcia stepped on the scale at
146.5". Only boxers of a bout in the database that week whose two surnames are on the page can be credited (a surname two of them share is nobody);
a weight counts only in a clause with a weigh-in verb that names that boxer before it ("both" and "respectively" are understood); limits ("the 175lbs
limit"), divisions ("147-pound title"), retries, fight-night and check weights are skipped, and so are sentences about another fight or a rule
("for their first fight", "when he met McBride", "in May", "must stay within", "the maximum he was allowed"); the boxer's first name must be somewhere on
the page and the surname must not follow another first name ("Brayan Leon" is not Juan Leon); two different weights for one boxer on a page give neither.
The quote is the whole sentence. Sites: Fight Mag, The Ring, Boxing247, Boxing News, WBC.

## Purses

```
npm run scrape -- purses [same options]
```

Articles whose address is about pay (not purse bids: a bid is a promoter's offer for the rights, nobody's purse). Prose only, US dollars only, one
amount in a clause, the boxer named before it; "guaranteed" or "base purse" is the guarantee, anything else the purse as reported. Nothing hedged is read
(could, reportedly, estimated, approximate, up to, more than, around, career, Forbes...), nor fees, offers, sums over several fights, yearly or list
earnings, combined or plural purses; the first-name rule of the prose weigh-ins applies. In practice news prose rarely states one purse plainly (one claim
in round 178). Output `scraped-purses-<site>.jsonl`; through `research check` like any claim.

## Results and trainer changes (proposals)

```
npm run watch -- --source news:results     card-results pages: "Filip Hrgovic def. Moses Itauma by TKO (R9, 2:27)"
npm run watch -- --source news:team        trainer-change stories: "Ryan Garcia has hired Derrick James as his new trainer"
```

These do not go through the research check: they become proposals in the admin's update queue, with the page's line and a link, as the Wikipedia
results and corners do. A result is proposed only for a fight we hold with no result, matched by both names within days of the page; the method must be
exact ("by decision" with no scores is not read; scores tell unanimous, split or majority); a decision ends at the scheduled distance we hold; two sites
that tell one fight differently propose nothing (a line that leaves the round out does not disagree with one that gives it). A trainer change names a boxer we hold by full name (one who fought within two years of the story) and
the trainer as the one the sentence calls trainer or coach; hedged sentences (could, reportedly, talks, not) are not read. Approving one fills the start
or end date of the stint with that trainer that has none, or adds the stint; a date already there is never overwritten. `npm run watch -- --replay`
puts approved results and trainer dates back after a reload.

Since round 234 `news:results` reads eight sites by default (`SCRAPE_SITES` narrows it): Fight Mag, The Ring, Boxing247, Boxing News, and the four read for
weigh-ins in rounds 232-233, Boxing News 24, Bad Left Hook, Boxing Insider and Seconds Out. A dry run of 150 pages each gave 21 results for fights we hold with
no result, all read right once "by technical unanimous decision" was read as a technical decision (TD) rather than a full-distance one.

All the readers share one gap per site (3 s) through `data/research/cache/hosts/`, so several running at once still ask each site once per gap.

## New fighters from Wikidata (round 235)

`npm run watch -- --source boxers [--limit N] [--dry-run]` proposes, at `/review/updates`, boxers we do not hold who are in the Wikidata staging table (`wikidata:import`, or the enrich step) **and** are notable: an International Boxing Hall of Fame inductee, or a world champion on the four bodies' Wikipedia lists. The owner chose this on 2026-12-22 (option 5); until then no source made a fighter. An approved one becomes a fighter with no fights, linked to Wikidata and its English article; its title reigns point to it; then `watch --source history` proposes its fights against boxers we hold (Leonard v Hagler once both are approved). A new fighter has no rating, so a `--limit` run (best-rated first) does not reach him: name him with `--boxer <address>` (round 243; e.g. `--boxer muhammad-ali`). `--unrated` reads all of them at once (round 244). `watch --source boxers --boxer <address>` (or `--hall-of-fame`) proposes the opponents a record links to whom we do not hold, from the staging table (round 244); approve them, then read the fights again. An opponent whose division is known no other way takes the division of his fight with the legend (round 245). Two articles that tell a fight differently give two proposals, one per version, in a group with no "Approve all": approve the version you trust (round 245). The Wikipedia pages these commands fetch are kept in `/data/wikipedia-cache` on the server (a link from `data/wikipedia-cache`), so a run after a deploy does not fetch them all again. The country is Wikidata's country for sport, or the one citizenship, and is left blank when they disagree (Durán: "United States" and "Argentina", neither his Panama); never the birthplace. Refused: anyone we seem to hold already (same name, born within a year: a link or a merge is the way), items with no English name or about a career rather than a person, and anyone whose sex Wikidata does not give. Dry run, 2026-12-22: 1,215 candidates, **1,171 proposable**, 34 already held under another spelling, 10 not a person's name.

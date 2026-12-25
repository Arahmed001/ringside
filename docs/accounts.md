# Accounts, the leaderboard and community edits

Built host-agnostic: one more SQLite file next to the sports database, no email service, no third-party sign-in. What it does:

- **Sign in / create account** (`/account`): a name and a password. No email, so there is nothing to verify and nothing personal to lose.
- **Picks follow you** (`/`, `/picks`): signed in, your pick'em picks are kept on the account; signed out they stay in the browser as before, and signing in moves them across (open fights only).
- **Leaderboard** (`/leaderboard`): graded picks scored by one published rule, with the Ringside model on the same fights as the bar to beat.
- **Suggest an edit** (`/contribute`, linked from every fighter page): anyone signed in can propose a trainer or manager (person, role, dates) with a source link and the quoted words from that page. **Review queue** (`/review`): editors check the source (the server can fetch the page and confirm the quote is on it) and approve or reject; approving publishes at once, marked "Community edit" with its link.

## Where things live

`accounts.db` (default: next to `DATABASE_PATH`, override with `ACCOUNTS_DB_PATH`) holds `users`, `sessions`, `resets`, `picks`, `watchlist`, `contributions` and `audit`. It is separate from `ringside.db` on purpose: that file is rebuilt, re-ingested and (for the demo) deleted at will, and nobody's account may go with it. Everything in it points at the sports data by **external id** (a bout's and a boxer's `external_id`), never by row number, so a rebuilt database does not orphan a pick or an edit.

Approved community edits are written into `ringside.db` as `team_stints` rows with `source = "Community edit"` (plus `source_url` and the quote in `note`), and **replayed from `accounts.db` every time the sports database opens** (`applyContributions`, idempotent). Vendor re-ingests replace team history per source, so they never touch the community rows; a database rebuilt from scratch gets them back on the next open. An approved edit about a fighter the current database lacks is skipped, not lost. `npm run accounts -- apply` does the same by hand.

## The rules

**Names**: 3-24 letters, digits or underscores, unique ignoring case, a short reserved list (admin, ringside, ...). **Passwords**: at least 10 characters (counted as characters, so an Arabic passphrase is fine), not on a short common list, not containing the name; stored as a salted scrypt hash (N=2^15), never readable, upgraded on login if the cost is raised. **Sessions**: a random 256-bit token in an `HttpOnly; SameSite=Lax` cookie (`Secure` behind https), only its SHA-256 stored, 30 days, killed on sign-out, password change (all other devices) and deletion.

**Picks lock when fight day begins** (the card is on a later UTC day than today, not cancelled, no result). A locked pick can be neither changed nor deleted, so nobody can pick after the fact or quietly drop the ones they got wrong. Imports from the browser accept open fights only and never overwrite a pick already on the account.

**Scoring**: a right pick scores `1 + (1 - the model's probability for your side)`, a wrong one 0. Favourite right = 1 to 1.5, underdog right = up to 2. The likelier side is always the better pick on average (expected points `p(2-p)` rises with `p`), so there is nothing to gain by backing underdogs to look bold. No ledger prediction on file = the model is taken as 50/50. Only graded picks count (not draws, no-contests, cancellations). Ranked after 10 graded picks; people who turn their picks private (or are disabled) are not listed; the model is scored the same way on every fight a ranked player picked.

**Contributions**: person name (letters only, no links), role (head trainer, assistant, strength coach, cutman, manager), dates (year-month-day, not in the future, end after start), an `http(s)` source link (no credentials, no `file:`/`javascript:`), a 12-300 character quote, an optional note. Ten proposals a day per person; a refused one does not use the allowance. The reviewer sees flags (the quote does not contain the person's name; overlaps someone already in the role; starts long before the fighter's first fight; a person not yet in the data) and the **source check**: the research pipeline's polite fetcher (robots.txt, one request at a time per site, never BoxRec, a 403 is the end) in strict mode, which checks the host and every redirect so a link cannot be used to reach the server's own network, and says whether the quote is on the page. The result is shown to reviewers only (a proposer could otherwise probe addresses). An editor cannot decide their own proposal; an admin can. Rejecting needs a reason. Every decision and source check goes in the `audit` table.

## Attack surface and what covers it

| Risk | Protection | Test |
|---|---|---|
| Cross-site forged requests | every POST/DELETE needs a matching `Origin` (or none, for non-browsers), plus `SameSite=Lax` | `CSRF: a cross-site POST changes nothing` |
| Guessing passwords | 6 failures per name and 20 per address per 15 minutes, counted before any hashing; a success forgives | `repeated wrong passwords are locked out` |
| Telling which names exist | one answer for wrong password and unknown name; the same hashing work for both | `sign up, sign in, sign out` |
| Hashing as a way to keep the CPU busy | 5 sign-ups an hour per address, plus a site-wide budget of 240 hashes a minute that does not depend on the (fakeable) address | `hashing has a site-wide budget` |
| Stolen session | deleting an account or changing the password needs the password again; the latter signs every other device out | `changing the password signs the other devices out` |
| Stored data readable from a copy of the file | passwords scrypt-hashed, session tokens hashed, file mode 0600 | `passwords: salted scrypt` |
| Link as a way to reach internal services | host and redirects checked, same-site redirects only, private ranges refused | `a link cannot be used to reach this server's own network`, `strict redirects` |
| Script or odd links in contributions | `http(s)` only on input and again on output; `rel="noopener noreferrer nofollow ugc"`; text is escaped by React | `proposing an edit`, `links from contributions are only ever http(s)` |
| Backdated or deleted picks | the lock rule above, enforced on the server | `picks: stored on the account, open bouts only, frozen` |

Known limits, said plainly: usernames are not moderated (an operator can `disable` one, which hides it and signs it out); there is no CAPTCHA, so determined bulk sign-up from many addresses is slowed, not stopped; limits live in memory, per process (one instance, as `docs/deploy.md` already requires); the client address comes from `X-Forwarded-For`, which only a proxy you control can be trusted to set; there is no email, so a lost password needs the operator; no two-factor sign-in.

## Sessions and the leaderboard at scale

`/account` lists where the person is signed in (a coarse "Chrome on macOS", the sign-in date, last use recorded at most once an hour; nothing else of the user agent is kept) and can end any other session or all of them but this one. A session id shown there is a short prefix of the stored hash: it names a session but cannot be used to sign in, and ending a session only works on your own.

The leaderboard grades every public player's picks, which measured about 0.2 s at 500 players with 100 picks each and **1.9 s, blocking, at 5,000**. Pages therefore use `leaderboardCached`: one result per language, rebuilt when the day, the sports database, any pick, or the set of public players changes (each of those has a test that fails if it is dropped from the cache key). Beyond tens of thousands of players it needs a database-side aggregate instead.

## Your place and the recap (`/picks`, signed in)

A card shows the person's own place ("#4 of 31 players"), or how many more graded picks they need to be ranked, with their points and points a pick and, when the model called at least three of the same fights, the model's score on those fights. It counts **whether or not they are on the public board**: someone who hid themselves still sees where their score would put them, and is told that only they see it. The place is worked out from the cached leaderboard (`rankIn`: one more than the ranked players strictly ahead; equal points and accuracy share a place, as on the board), and a test checks that a person's own place equals their row on the board.

Under it, a recap of what was graded since they last looked: right and wrong counts and the five newest fights. It is kept by a mark, not a clock: `users.picks_seen_through` holds the date of the latest graded fight they were shown, "Got it" moves it to the latest graded fight, and the recap is the graded picks on fights after the mark (so each fight is reported once, a result that arrives hours late is still reported, and the mark never moves backwards or accepts a junk date). New fights are therefore reported, old ones are not, however long they stay away. `GET /api/account/standing?lang=ar` returns both; `POST {through}` dismisses.

## Reporting a wrong fact, and corrections

Anyone **signed in** can report that a fact is wrong (`POST /api/report`, or the **Report a mistake** page: `/report`, linked from every fighter profile and fight page and from the account page). There are three kinds, and the difference matters. First, the rule for **who is the source**: where a **verified owner** of the data exists, the source is that owner's own publication; otherwise what we ingest stands.

- **A fight's facts** (result, method, end round) belong to the **commission or sanctioning body** that ran it. A correction is accepted only if its source is published by an official host (any `.gov` host, plus the hosts in `data/research/official-hosts.txt`, the same list the research checker uses). A newspaper, a fan site or the fighter's own page is **not** the owner of a fight's result.
- **An administrator may correct a fight that is on the site from any source** (round 249). The official-host rule leaves the old fights, which no commission page covers, with no way to be put right, so an admin has "Correct this fight (administrators)" on the fight's page: who won, how it ended, the round it ended in and the scheduled rounds, with a link, the exact words from that page and a reason (`POST /api/review/correct`, admins only). Each changed field is stored as an accepted correction (`by_admin`, the admin as reviewer, audit `admin_correction`), so it is put back after every update, flagged in **Look again** if the feed later says something else, and can be retired like any other; the fight's page shows it as "corrected by an administrator", with the reason and the source. A result carries its method and replaces any method correction. The change is written, the ratings worked out again and the site rebuilt in the background a moment later (as for approvals, round 248). Reports may now also name the scheduled rounds (`rounds`); they still need an official source.
- **A fighter's own details** (birth date, height, reach, stance, nickname, country) belong to the fighter. An account an **admin has linked to that fighter** (`accounts owner`, after checking out of band) corrects them **at once, with no source**; it is recorded as the fighter's own (`by_owner`), shown to editors in the `owner` tab to look over afterwards, and can be undone. Anyone else needs a source under one of the **fighter's registered official pages**.
- A report with any other source can still be sent, but an editor can only mark it **noted**: the ingested value stands, and nothing is applied. Accepting it is refused (`source_not_owner`).



- **A correction** names one field of one fighter or fight and the value it should have, with a source link and the exact words from that page (the same rule as community edits). The fighter fields it can change are birth date, height, reach, stance, nickname and country (a fighter's linked account needs no source or quote for these); the fight fields are the result, the method and the end round. Each has its own checks (a height of 300 cm is refused; a result that makes the method contradict the winner is refused; a draw corrected to a win must say how it ended). The server records what the site showed at that moment, and refuses a report that changes nothing.
- **Something else** (`field: other`) is a report an editor looks into: a name misspelt, a record one fight short. Nothing is applied.
- **About me** is a fighter, or someone on their behalf, asking about their own details. It carries a note and an optional contact (never shown to the reporter's own list or to editors), is **never applied**, and only an **admin** sees and handles it, because it can raise privacy questions.

Reports are a **private queue**: nothing appears on a fighter's page because someone reported it. An **editor who is not the reporter** reads the source (code can fetch the page and check the quote, as for community edits) and accepts, rejects or **notes** it, with a reason for a rejection or a note. At most 20 reports can be open per person and 10 sent a day; a report that is refused outright does not use the day's allowance.

**What an accepted correction does.** It is a sourced override of the vendor's value. The vendor's data is rewritten every day, so the override is applied again after every ingest (`ingest` does it before ratings are recomputed) and whenever the database opens, and it is kept in `accounts.db` with the rest, keyed by external ids. A corrected **result or method changes ratings**, so they are recomputed. The correction remembers the vendor's own value as it was:

- if the vendor rewrites that same value, the correction is applied again;
- if the vendor changes the field to something **else** since, the sourced value stays in and the correction is **flagged** (`vendor_changed`) for an editor, who either keeps it (the source still holds; the vendor's new value is what to compare against from now on) or retires it. The vendor may have fixed the error, or the source may now be stale. The adapter no longer fills in facts the feed leaves out (they stay unknown), so a flag means the vendor really changed the value. A fact the feed left unknown can be filled by a sourced correction or by the fighter's own confirmed account, and the page then shows it;
- **retiring** a correction puts the vendor's value back;
- a newer correction for the same field retires the older one and puts the vendor's value back first, so it never mistakes the older correction's value for a change by the vendor.

The vendor-record audit (`vendor:backfill`) still compares the loaded fights with the vendor's career totals, so a corrected result will show there as a disagreement with the vendor, which is the truth.

**What people see.** `/report?boxer=SLUG` and `/report?bout=ID` are the form: the field to correct, what it should say, the source and the words from it, with a note of which sources can be used (and, for a confirmed fighter, that no source is needed). Below the form is the person's own list with each report's status (waiting, accepted, not accepted, noted, withdrawn) and a Withdraw button. Editors and admins review at `/review/reports`: tabs for **Corrections** (waiting, accepted, not accepted, noted), **Look again** (corrections the feed has changed under), **Fighters' own changes** (with Undo) and, for admins only, **About me**. A correction whose source is not published by the owner of that fact shows no Accept button, only Note it or Reject. On a fighter's page and a fight page an accepted correction is shown under the data, "corrected from a source" with the link, or "provided by the fighter"; a report that is only waiting, rejected or noted shows nothing.

## Operator commands

```bash
npm run accounts -- list                         # users, roles, picks, contributions
npm run accounts -- role NAME editor             # user | editor | admin (nobody is an editor until an operator says so)
npm run accounts -- disable NAME                 # signed out, cannot sign in, off the leaderboard (enable to undo)
npm run accounts -- reset NAME                   # a one-time code, valid an hour, for someone who forgot their password
npm run accounts -- audit 50                     # the last 50 audit entries
npm run accounts -- check                        # integrity check, counts, expired sessions waiting
npm run accounts -- purge                        # delete expired sessions and reset codes
npm run accounts -- owner NAME BOXER --url https://their-own-site.example/   # this account is that fighter (or authorised by them): their corrections to their own details apply at once; --url is the fighter's official page, a source there counts as theirs for others (repeat --url, add --note)
npm run accounts -- unowner NAME BOXER           # remove the link
npm run accounts -- owners                       # who is linked to which fighter
npm run accounts -- apply                        # replay approved edits and accepted corrections into the sports database by hand (recomputes ratings if a result changed)
```

Run them where the files are (inside the container: `docker exec ringside npm run accounts -- list`).

## Privacy

A person's data is a name, a password hash, their picks, the fighters on their watchlist and the edits they proposed. `/account` offers a download of all of it (`/api/account/export`, no secrets) and deletion (password required): it removes the person, their picks, watchlist and sessions; edits they proposed stay in the record, with no name on them, because what was published rests on a source, not on who found it.

## Source updates (administrators)

`/review/updates` lists changes that a watcher (`npm run watch -- --source champions`, PLAN 253) found between a public source and the data we hold. **Nothing is applied until an administrator approves it**; editors and members cannot decide. Approving writes the change to the live data at once and records who and when (an `update.approve` row in the audit log); rejecting needs a note and is remembered, so the same change is not raised again unless the source says something different. A change that no longer fits what is held (the data moved since it was proposed) is refused and stays waiting. `/api/health` shows `data.updatesWaiting` when anything is waiting.

**Results for fights held with no result.** `npm run watch -- --source results --limit 40` reads the "Professional boxing record" table of the Wikipedia article of fighters who have an article and a past fight held without a result, and proposes a result (method, winner, round) when the opponent's name and the date agree with that fight (a day either way is allowed). Each proposal quotes the table row, links the article and says *single unofficial source*; approving it writes the result and recomputes the ratings once for the batch. A fight that gets a result from the vendor in the meantime makes the proposal stale, so an approval never overwrites a vendor value. Not in the nightly job: run it by hand, a few dozen fighters at a time (PLAN 272).

**Groups, the baseline and standing rules (vendor changes).** On the Waiting tab the changes the vendor's daily update made to rows we hold (when `VENDOR_GATE=hold`, `docs/vendor-gate-plan.md`) are shown **by group**: one card per field with the count, how many were filled, replaced or cleared, the median and largest change, and ten samples. **Approve all** and **Reject all** decide the whole group; the page sends the count it showed and the server refuses (nothing decided) if the group has changed since. **Accept everything waiting** is the baseline for the first night of holding: one logged step with a required note. **Always accept changes like this** makes a **standing rule** (any change, a blank filled, or a change of at most a number); rules are listed at the bottom of the page and can be removed; every night's use is in the audit log. Administrators only.


**A spot check of big groups (round 246).** A group of more than 50 proposals (not a title-reign group, not a field change) shows a random 20 of them,
each with a link to the Wikipedia article(s) it was read from ("article 1", "article 2"); "Draw another 20" draws again. Check a few against the
articles, then decide on the whole group. From round 247 the decision's log entry records the sampled rows shown (every draw), as `shown` and `shownIds`.

**Approving without freezing the site (round 248).** An approval on the review page is written (and marked, and logged) before the answer comes back, and the
answer comes at once. The bookkeeping after it (accepted corrections put back, the ratings worked out again when a result moved, plain addresses for Hall of
Famers) runs a quarter second later, once for everything approved meanwhile, and the site's data is then rebuilt in the background while the pages keep
answering from what they hold: the page says "The pages show it within a few minutes". On 24 December the same approval held the site's only thread for some
ten minutes on a CPU-starved machine; the pages answered 503 and the approval looked broken. If the server is too busy to answer anyway, the page says the
decision may already have gone through and reads the list again by itself (after 5, 10, 15, then every 20 seconds); it never sends a decision again on its
own, and the count it sends with a group decision still refuses a group that changed. When the machine is short of processor time (the host holding it back
30% of the time or more, read from steal time in `/proc/stat`) the page says so, and `/api/health` carries `cpu: {stealPct, short}`. Scripts and the CLI
keep the old order (bookkeeping before the call returns).

**Administrators' corrections and checked rows (round 250).** `/review/reports` has an **Administrators' corrections** tab, for admins only: every
fight an admin corrected from its page, newest first, with the source, the words quoted, the reason, and whether it is in force, retired, or under a feed
that has changed since (Keep or Retire then; retiring puts the feed's value back). Only an admin can keep or retire an admin's correction. On
`/review/updates`, a waiting row an admin has checked and found no trustworthy source for can be marked **Checked: no source** with a note (the reason
field): it stays waiting but moves to its group's checked part, shown last ("Checked, no trustworthy source found: …"), and **Back to deciding** puts it
back (`POST /api/review/updates/checked`, audit `update.checked` / `update.unchecked`). A disputed fight is never approved in bulk, checked or not. The
Wikipedia fight groups now say in a line how many go on a card we hold and how many write a new card, and by decade.

**Retirement rounds (round 250).** `npm run rtd:check` (on the server: `fly ssh console -a ringsidedb -C "su node -c 'cd /app && npm run rtd:check'"`)
reads the fighters' Wikipedia articles from the page cache (no network) and lists the corner retirements whose round the prose counts differently from the
round held: a fighter who did not come out for round N retired after round N-1, the round just finished (the rule chosen on 24 December). It saves the list
as `rtd-check.json` beside the accounts database and changes nothing; correct a fight from its page where the source is good.

**The queue, round 251.** A waiting Wikipedia fight whose fight is already on the site (the same two boxers within three days) says so on its row, with a
link to the fight. Held exactly as the row says: **Reject: already held** closes it (nothing on the site changes), and a group with such rows has **Reject
the N already on the site**. Held differently: **Correct the held fight instead** opens the fight's page with the correction form filled in with the
row's version and its source (check the words, then correct). Neither row can be approved; the Approve button is not shown. A disputed fight also has
**Approve the other article's version**: it writes the version the other fighter's article gives (from the other row, or from what the row carries),
closes this row saying so, and approves the other row when it is still waiting. The top of the page says what last night's watch found, by source: how
many, from how many articles, how many are still waiting, and how many the site has meanwhile. A row the Monday re-check settled shows "Looked at again on
…" with the source and which version it agrees with (docs/nightly.md).

`npm run rtd:check -- --fetch` (round 251) first fetches each retirement's own fight article ("A vs. B", or "A vs. B II" for a rematch) into the page
cache, one a second, remembering the titles Wikipedia does not have; the check then reads, in order, the fighters' articles, the fight's own article and
the title-history lists in the cache, and its last line says how many came from each. On the server:
`fly ssh console -a ringsidedb -C "su node -c 'cd /app && WIKIMEDIA_CONTACT=https://ringsidedb.app npm run rtd:check -- --fetch'"`.

**Retirement rounds (round 252).** `/review/retirements` shows the last retirement check (run on Mondays by the nightly job, or by hand as above):
the corner retirements whose round the words of a Wikipedia article give differently from the site, with the sentence and the article, and those that
agree. **Correct this fight to RTD N** opens the fight's correction form filled in with that round and the article; read the sentence first, since the
check reads words. When the last check found a difference, /review/updates says so at the top (the count only).

**KO or TKO (round 253).** The same run (`rtd:check`, by hand or on Mondays) also reads every KO and TKO with an article: a fighter "counted out" (or who
"failed to beat the count") lost by KO; one "the referee stopped", "stopped by the referee", or who lost by a "technical knockout", by TKO. Only words
within a few words of the opponent's name, in a sentence giving the year, count; records in brackets, picture captions and words that belong to another
name ("a TKO over Jones") are not read. The result is saved as `stoppage-check.json` and shown under **KO or TKO** on /review/retirements, with
"Correct this fight to KO/TKO". On the local data (24 December): 201 of 5,065 described, 109 agree, 92 differ, all of them fights the vendor calls KO that
the articles say the referee stopped.

**Round 254 on the same tab.** The fight article's summary box ("result = Corrales wins via 10th round TKO") is read first, before any sentence: it is
the article's own statement of how the fight ended. Hedged phrases ("was on the verge of losing by TKO", "nearly stopped", "seconds from being
disqualified") and the leftovers of a succession box after a sentence are not read (production's Graziano v Zale and Choi v Peñalosa).
**Disqualifications**: "was disqualified", "won by disqualification", "DQ'd" beside the opponent's name, or a box that says one, against the method
held; sentences about amateurs, trials, doping or a disqualification later undone are left out. **Tick and correct**: each row that differs has a tick
box; "Correct the ticked fights" asks once, then sends one correction per row (as the row says, citing its own article), and shows what each answered.
The quote is the whole sentence when it fits the form's 300 characters, otherwise the clause around the opponent's name, so none is refused as too long.

**Round 255 on the same tab.** A sentence counts only when its date fits the fight: a full date in it within 10 days of the fight's, a month alone the
fight's month or next to it, and when the site holds two fights between the pair that year a sentence with no month is not read (production's six
disqualification differences of 24 December were all other fights: Godfrey v Sharkey, Miller v Paul, Velásquez v Muangsurin, Norris v Santana, Jones v
Griffin, and Tyson's disqualification in the Holyfield v Moorer II article). In a fight's own article a disqualification must name both fighters.
Fight articles are found by the pair of surnames as well as the exact names (Wikipedia writes "Floyd Mayweather Jr."), and only when the article's box
date fits the fight (the 2010 Froch v Kessler article is not their 2013 rematch). **Winner and round** lists what the boxes say about who won and the
round a KO, TKO or disqualification ended in, against the site, with tick-and-correct (the winner as a result correction). Each section says where its
answers came from, and "Only what the fight articles' summary boxes say" shows those rows alone.

**Round 256 on the same tab.** Three listed sections, for a look (the correction form takes none of them): **Titles on the line** (the belts the box
says were at stake against the one body the site holds; a fight is listed when it holds none or one the box does not name), **Venue and city** (listed
when the card has no place or its city is nowhere in the box; Las Vegas and Paradise count as one) and **Judges' scores** (unanimous and majority
decisions whose article gives three scores, against those held, whichever way round). A line says how many fight articles are held and how many linked
and guessed titles are still to fetch; the notice on the updates page counts the listed rows too.

**Round 256 in the approval queue.** Two new groups. *Fights we do not hold, from the fight's own Wikipedia article*: the article's box and a fighter's
record row agree on the winner and round (the record gives the scheduled rounds); approving writes the fight and a card for its night, as the
Wikipedia-records group does. *Judges' scores from the fights' own Wikipedia articles*: three scores for a unanimous or majority decision held without
any; approving writes them on the fight's page (red's first), and the vendor's own, when they come, are kept over them. Both are single sources: read the
quote first.

**Round 257: correcting titles, places and scores.** The fight's correction form (administrators) has a second part: the titles on the line, the
card's venue, city and country, and the judges' three scores (the red corner's first, "115-113, 116-112, 114-114"). Only what is changed there is sent.
On the Retirement rounds tab the listed title, place and scores rows can be ticked and corrected together, or opened in the form filled in; each cites
its article and the box's or the sentence's words. A title becomes the box's words; a place goes on the whole card; scores are refused when they do
not tell the result held (a unanimous decision's three must all favour the winner) or the fight did not go to the cards. These are corrections like the
others (accepted, audited, shown on the fight's page with the reason, put back after a load) but are not in the public report form, and they change no
ratings. A **Referee** section lists held fights whose article names another referee; fights held without one are proposed in the queue (below).

**Round 257 in the approval queue.** *Referees from the fights' own Wikipedia articles*: the box's `referee` field, or a sentence linking the referee
by name, for a fight held without one (an article naming two gives none). Approving adds the referee to the fight, and to the people the site knows if
it did not (a new address when the name's is taken); approved ones are put back after a load. A single source: read the quote first.

**Round 258: another fight's box.** An undercard fight with no article of its own has its title sent to the main event's article, so the checks read
the main event's summary box as this fight's (production listed Tucker v Douglas from "Tyson wins via 6th-round TKO"). Every reader of the fight
articles now leaves a page whose box names two other fighters, and a result line whose winner is neither fighter. **Corrections to look at again**, at
the top of the tab (and counted first in the notice), lists corrections already made from a box's "result:" line that look like this: correct those
fights again from their page after checking a second source. Disqualification sentences that warn, ask for or tell another fight are no longer read;
the judges' scores reader leaves the press's and an undercard's cards; the scores that differ are listed only (the held cards are usually right);
Winchester, Paradise and Las Vegas, and New York City and New York, count as one place.

**Round 259: one surname, early decisions, the titles by body and era, withdrawn proposals.** The box must name this fight's fighters by first name too
where both give one ("KSI vs Jake Paul" is not KSI v Logan Paul); a spelling (Vasiliy, Vasyl), an initial or a ring name the site keeps as the first name
(Canelo, whom boxes call Saúl) still fits. A decision before the scheduled distance ("8 (12)" in a record, a cut ending it) is proposed as a technical
decision (TD; a draw so, TDRAW), not the box's "split" (Holyfield v Rahman 2002). On the Retirement rounds tab the titles list can be narrowed by the
body the box names first (The Ring, WBC, WBA, IBF, WBO, IBO, NBA, NYSAC, lineal) and by decade, and the rows shown ticked at once ("Tick the N shown"):
read a few sentences of the group first. Each check run re-reads the waiting fights it proposed from fight articles and withdraws those the stricter
readers no longer give (marked superseded, so they leave the queue), with the judges' scores and referees as before; the tab and the notice say how
many. A referee added from a fight's article has a person page like any other, listing the fights they refereed.

**Round 260: ticking a summary box's rows together, held cards likely wrong, one place by another name, the referee groups.** In the KO or TKO and
disqualification sections, "Tick the N a summary box gives" ticks every row whose words are the box's own "result:" line (read a few first); rows read
from a sentence are ticked one by one. In the judges' scores, held cards that do not give the result, or that the article's cards beat by 3 points a
card or more (Camacho v Chávez 1992, held 112-114 on all three), are listed first as likely wrong and can be ticked to put the article's cards in;
check a second source. A township, a hamlet or a spelling one letter off counts as the same place (Richfield Township, Uniondale for Hempstead,
Ledyard for Mashantucket, Kreuzberg). On the updates page referees come in two groups: from the summary box's referee field, and named in a sentence.

**Round 261: the last run, boxes set aside, titles by kind.** The Retirement rounds tab opens with the last run of the check: when it started, whether
it finished, was stopped (Ctrl-C, a dropped connection) or went silent (no word for ten minutes: the machine restarted), how far the fetching got, and
what the run printed, so its outcome does not depend on the terminal. "Boxes set aside" lists fight articles whose summary box names both surnames but
a first name that does not fit (KSI v Jake Paul for KSI v Logan Paul); short forms of English first names now fit (Bob and Robert). The titles list
can be narrowed by kind (another body held, the most likely mistake; a title naming no body; no title held), the likely mistakes first; the places
listed can be ticked together, each going on the whole card.

**Round 262: teaching a first name, two articles, cards.** A row under "Boxes set aside" has a button for each fighter whose first name does not fit
("kid is gerardo: the same fighter", administrators only): it is kept in the accounts database (`first_names`, audited) and the next run of the check
reads such boxes as that fighter. Only where the article is about the same man; a box of another fight between the same surnames stays set aside. In
KO or TKO and disqualifications, rows read from sentences that a second article agrees on say so and can be ticked together ("Tick the N two articles
agree on"). A place row says how many fights its card holds, and the confirmation adds up the fights the ticked places change.

**Round 263: the names taught, a second source in other languages.** "First names taught" lists each name taught: the surname, what the box says, the
name it is read as, and who taught it when (administrators and editors). An administrator can remove one taught by mistake (audited as
`first_name.removed`); from the next run those boxes show under "Boxes set aside" again. For KO, TKO and DQ rows read from a fight's own article, and the
held cards it calls likely wrong, the check also reads the same fight's page in the Spanish, German, French, Italian and Portuguese Wikipedias (through
the English article's language links). A method counts only when the page's opening names one way of ending and no other; a card only when every score
is there. Each page that gives an answer is shown under the row ("Spanish Wikipedia: agrees", or what it gives instead), and those agreeing count
towards "N articles agree". Nothing is corrected by them.

**Round 264: record tables, the site backed, retirement rounds.** A row read from a fighter's article is checked in the other Wikipedias' article on
the same fighter, by the one row of its record table naming the opponent and the year (none, or two in one year, give nothing). Corner retirements are
checked the same way for their round. When two or more other Wikipedias give what the site holds and none gives what the English article says, the row
says "The other Wikipedias side with the site", sorts last, and is left out of "Tick the N two articles agree on" and "Tick the N shown". The "Last run"
box says how many questions the other Wikipedias were asked, how many answered, and how many pages wait for the next run. While the vendor's allowance
is used up, the Source updates page says beside "Found last night" that nothing was loaded from the vendor and when loads start again.

**Round 265: what counts, referees, the queue, corrections.** Only other-language *fight* articles count towards "N articles agree"; answers from
other-language record tables are shown, marked "record table", but not counted (they are often copied from one another). Referees are read in the other
Wikipedias' fight articles too (a referee word with the surname close after it), for the referees that differ and for those waiting in the queue. The
judges' scores and referees going to the queue are checked first: a proposal another language agrees with says so, with links to the pages ("Single
unofficial source" otherwise), and a proposal already waiting gets the new evidence. A correction opened or ticked from a row the other Wikipedias agree
with names them in its reason ("Also: Spanish Wikipedia …"), so the activity log shows both sources.

**Round 266: the site is right, titles, only in another language, the page's summary.** Each row that can be corrected also has "The site is right"
(administrators): the decision is kept in the accounts database (`site_right`, audited as `site_right.kept`; Undo writes `site_right.undone`) and the
check leaves that row out from its next run, unless the article comes to say something else. "Kept as the site has them" lists the decisions. Title
rows show which sanctioning bodies the other Wikipedias' fight articles name. "Only in another language" lists fights held as KO, TKO or DQ whose
English fight article gives no method and where every other-language fight article read gives another; it is a single source, nothing there is ticked.
The top of the tab lists every section with its count and a link; "KO or TKO, by source" counts how each source calls the knockouts it was compared on.

**Handed over to the vendor (round 253).** A fight added from Wikipedia (through the approval queue) is removed once the vendor's data brings the same
fight. Before that, any accepted correction on the Wikipedia copy moves to the vendor's copy (the corners swapped if the vendor has them the other way
round; audited as `correction.handed_over`), and the two versions are compared: result, method, round and scheduled rounds. `/review/handover`
(administrators and editors) lists every hand-over (`handover.json` beside the accounts database, the last 500): where the vendor tells the fight
differently, with both versions, and where they agree. The vendor's version is the one shown, so a difference is worth reading; /review/updates says how
many in the last 14 days. It runs after every load and with `npm run watch -- --doubles --remove`.

**Champions check (round 247).** `/review/titles/check` shows the last `npm run champions:check`: the world champions as the WBA, WBC and WBO pages name
them, division by division, against the current reigns we hold from Wikipedia's lists, the differences first; and the fighters the WBC rates in another
division than the one we give them. It changes nothing: a body's page has no dates to make a reign from, and either list may be the one behind.

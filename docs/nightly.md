# The nightly job inside the container (optional)

For a host where **no cron can reach the data volume**: Render's Cron Jobs "can't provision or access a persistent disk", and on Fly and Railway the volume belongs to one machine, so a separate scheduled job can never open Ringside's database. The daily update has to run **inside the one container**. This is that: `npm run nightly`, and an optional tiny scheduler that starts it for you. On a plain server (a VPS) you do not need any of this: use the host's cron and `docker exec`, as in [real-data-runbook.md](real-data-runbook.md) section 5.

> Plain words: the *volume* is the permanent disk mounted at `/data`. The *update* is `vendor:backfill -- --update`, which fetches the recent fights from the vendor. *UTC* is the clock hosts use for logs; `03:30` UTC is the middle of the night in Europe and the evening before in the Americas.

**Status of this page:** built and tested on a laptop with a stand-in vendor (`tests/nightly*.test.ts`). The image change was reviewed but **not built here** (no Docker daemon in the sandbox), and nothing has run on a real host. Check the first night on your host by hand (section 5).

## 1. Turn it on

Set these in the host's environment for the one service, next to the ones the update already needs:

| Setting | What | Default |
|---|---|---|
| `NIGHTLY_SCHEDULE` | `HH:MM`, UTC. **Setting it is what turns the scheduler on.** | off |
| `BOXING_API_KEY` | the vendor key (a secret: the host's secret store, never the image) | none: the update step fails, the backup still runs |
| `BOXING_API_STORAGE_CONFIRMED` | `1` once the vendor has agreed in writing, exactly as in the runbook | provisional |
| `NIGHTLY_KEEP` | how many nightly backups to keep | 7 |
| `NIGHTLY_OFFSITE_CMD` | a command that copies the new backup off the host (section 4) | none |
| `NIGHTLY_OFFSITE_TIMEOUT_MIN` | stop that command after this many minutes | 30 |
| `NIGHTLY_JITTER_MIN` | random delay added to the time, 0 to 60 minutes | 5 |
| `NIGHTLY_NODE_OPTIONS` | Node options for the update process only | `--max-old-space-size=768` |
| `WATCH_SOURCES` | which public sources to look at for changes, and how often: `champions`, `champions:nightly` or `champions:weekly` (Mondays, UTC), comma-separated (section 2b). Needs `WIKIMEDIA_CONTACT` in the same environment. | none: nothing is watched |
| `NIGHTLY_ENRICH` | `weekly` (Sundays, UTC) or `nightly` adds the enrichment step (section 2d). Needs `WIKIMEDIA_CONTACT`. A failure is a warning in the status and never fails the night. | off |
| `NIGHTLY_PING_URL` | a heartbeat address from a free monitor, asked once when a night ends (`/fail` added for a failed night); `docs/monitoring.md`. | none |
| `NEWS_REFRESH` | `1` adds the news step: the boxing headlines and the official videos are refreshed each night (docs/news.md). It needs `NEWS_CONTACT`; videos also need `YOUTUBE_API_KEY`. A failure is a warning in the status and never fails the night. |

`DATABASE_PATH` is already `/data/ringside.db` in the image; the job works in `/data` (backups in `/data/backups`, the vendor cache in `/data/vendor-cache`, the status file `/data/nightly-status.json`). The container still runs as the non-root `node` user and opens no new port.

Redeploy. The container's start command (`scripts/docker-entrypoint.sh`) starts the scheduler beside the site when `NIGHTLY_SCHEDULE` is set; without it the command is exactly `npm start`, as before. `npm run doctor -- --production` (inside the container) says whether the schedule is valid and what the last night did.

By hand, any time (it takes the same lock, so it cannot overlap the scheduled one): `npm run nightly`.

## 2. What a night does

One lock (`ringside-nightly.lock` in `RINGSIDE_LOCK_DIR`, default the temp folder) means two nightly jobs never overlap, and a hand-run `vendor:backfill` holds the vendor key's own lock, so it never overlaps the update either (whichever came second stops with 75).

1. **A verified backup** of both databases (and `model-fit.json`) into `/data/backups/<time>/`: the same folder the `npm run backup` command makes, checked with `integrity_check` and the checksum list. Only after it verifies, the oldest dated folders beyond `NIGHTLY_KEEP` are removed. Only folders named like a backup this tool writes are ever removed: `before-restore/` (the safety copies a restore makes), a folder you made by hand, and loose files stay. A copy that fails its checks is discarded and removes nothing.
2. **The update**: `vendor:backfill -- --update --cache-dir /data/vendor-cache --no-backup`, run as a child process with the container's own environment. It is the runbook's in-container form; `--no-backup` is the only addition, because step 1 has just made a better (complete) backup.
3. **The watch**, if `WATCH_SOURCES` is set (section 2b).
3b. **The news**, if `NEWS_REFRESH=1` (section 2c): `npm run news:refresh` reads the outlets' public feeds and the official channels, keeps new headlines and drops old ones; a failure is a warning, not a failed night.
4. **The off-host copy**, if `NIGHTLY_OFFSITE_CMD` is set (an encrypted copy to your own S3-compatible storage is built in: `docs/offsite-backups.md`).
4b. **The enrichment**, if `NIGHTLY_ENRICH` is set and it is its day (section 2d). It runs last, so a long run never delays the off-host copy.
5. **The status file**, rewritten after every step so a job killed half-way leaves a true account of how far it got.

**Why the backup comes first and is always taken.** The update is the only step that changes the data, so the copy that matters is the one from just before it. Taking it only after a successful update would leave no fresh copy on exactly the nights something is wrong with the vendor's data. The update still runs when the backup failed (it is one transaction and repeatable, and a stale site is the worse risk); the failure is recorded and the job exits 1.

### 2-update. Only new and changed fights are fetched

The update reads the vendor's fight list for the last 14 days (so a late result is caught) and the coming weeks. The list is cheap: a few pages. What costs is each **fighter** (about 450 an hour is all the vendor allows). Fighters are fetched only for fights that are **new or changed** compared with the database: a different date, fighters, winner, method, round, rounds, belt, status, knockdowns or round time. A fight already held with the same values is left out, with its fighters. The log says so: `N of M listed fights are already loaded and unchanged: left out, with their fighters; K new or changed`.

- A normal night fetches the fighters of one day's results and any changed fights, plus any fighter whose saved record is **more than 7 days old** (a profile change such as a corrected country never shows in a fight, so each fighter is still fetched again about weekly; `--fighter-max-age-days N` changes the 7). With the window's roughly 1,800 fighters that is about 100 to 150 for new fights and about 260 for the weekly rotation: well under an hour, not four.
- A fighter with no saved record on the volume counts as due: the first nights after a fresh volume fetch more, then it settles.
- The first update after a long gap (or after loading from an old cache) still has many changed fights and is slow, once.
- The comparison errs towards fetching: a result the feed called unsettled, or one an approved source filled in, makes a fight count as changed. It costs a fetch, never a missed update.
- The "records" check after an update covers the fighters fetched that night, so it can say "2 of 2 fighters" on a quiet night.
- To fetch every fighter of the window again (as every earlier version did): `npm run vendor:backfill -- --update --refetch-all`.

### 2-plan. When the plan's date range is shorter than the update's window

A vendor plan covers a date range of its own, and the update's window starts 14 days before the newest card held. When the plan's range starts later, the vendor answers `403 DateOutOfRange`. Until round 181 that stopped the update every night, and since each failed night moved the window no further, the site never moved again (live, 23 October to 16 December 2026).

Now the update finds the plan's first day (about seven one-row requests), updates from there, and counts only the days **after the vendor last answered** as missed (the ones before it were fetched on earlier nights; a late result among them is not seen). Round 355: the day comes from the update's own record, not from the newest card, because a card announced ahead or added from Wikipedia says nothing about what was fetched:

- No missed days (an ordinary night on a short plan): the log says `the plan's date range starts …, after …: updating from …` and the night is `ok`.
- Missed days (after a run of failed nights, or a plan that shrank): the log names them, `fights from A to B (N day(s)) were not fetched`, the update's summary says `N day(s) before the plan's date range not fetched`, and the night is a **warning** (exit 0): the site has moved on, and the gap is a thing to look at. To fill it, a plan that covers those dates, then `npm run vendor:backfill -- --update --since A`.
- A plan that covers nothing up to today, or any other 403 (a key that is not subscribed), still fails the night with the vendor's words (exit 2).

### 2a. Holding the vendor's changes for approval (optional)

With `VENDOR_GATE=hold` the update (step 2) puts back, before it commits, every change the vendor makes to a row the site already holds that the policy says must wait (a corrected height, a result arriving or overturned, a renamed card, a changed ranking list), and stores each as a proposal for an administrator at `/review/updates`. New fighters, fights and cards, odds and picture paths go in at once. The night is still a success. A night that would change one field in a large share of the rows it touched (the usual sign of a format change at the vendor) is refused whole with **exit code 3** and writes nothing. **The first night of holding on a data folder skips the flood guard by itself** (nothing to remember or pass), so the pile left from before is recorded as proposals instead of refused; `--gate-baseline` does the same on any other night. The night's line in the status file says how many changes were held (`N change(s) held for approval`), `/api/health` shows `data.updatesWaiting` and, after `UPDATES_OVERDUE_DAYS` (7) days, `data.updatesOverdueDays`, and the doctor warns. `--accept-all` lets one night through unheld. Use `VENDOR_GATE=observe` first to see the numbers. Standing rules an administrator has made at `/review/updates` are read at the start of the update and applied inside it (a change a rule accepts is not held; each night's use is logged). See [vendor-gate-plan.md](vendor-gate-plan.md).

### 2b. Watching public sources for changes (switching it on)

With `WATCH_SOURCES=champions` (or `champions:weekly`) the job also looks at the Wikipedia lists of world champions after the update: it compares them with the reigns the site holds and stores every difference as a **proposal**. It never changes what the site shows. An administrator decides on each at `/review/updates`; see [accounts.md](accounts.md#source-updates-administrators) and PLAN 253. Weekly means Mondays (UTC). The step is a **warning at worst**: if a list was refused (a page that changed shape, an empty read), the look failed or the contact is missing, the night's result is `warning` with the reason in the step's message, and neither the update before it nor the off-host copy after it is affected. `/api/health` shows `data.updatesWaiting` when proposals are waiting. By hand: `npm run watch -- --source champions` (`--dry-run` shows the differences without storing them).

**To switch it on:** (1) check the server holds reigns: `npm run first-look -- --database /data/real.db` should not list `title_reigns` under "What is empty" (if it does, run `npm run champions:import` once there with `WIKIMEDIA_CONTACT` set; a watcher refuses to run against an empty table); (2) `fly secrets set -a <app> WATCH_SOURCES=champions:weekly WIKIMEDIA_CONTACT=<your address>`; (3) try it without storing anything: `npm run watch -- --source champions --dry-run`; (4) decisions arrive at `/review/updates` (administrators only), and `/api/health` shows `updatesWaiting` while any wait.

`npm run champions:import` follows the same rule once reigns are held: it only proposes. `--apply-all` replaces the stored reigns at once, without approval, and is logged as `update.apply_all` in the audit log.

### 2c. The fight records, a slice a night (round 246)

`WATCH_SOURCES=history:nightly` (set in `fly.toml` from round 246) reads the Wikipedia records of `WATCH_HISTORY_SLICE` fighters a night (default 200),
going on from where the last night stopped (`watch-progress-history-all.json` beside the accounts database); when every fighter has been read the round
starts again. A record row the source cannot place (no division, an opponent it cannot tell) is refused one by one and the watch step still ends "ok"
(exit 3 from `history`, `boxers`, `results` or `fights` is not a failed step). Long runs keep to `WATCH_CPU_SHARE` of one core (default 0.15): on Fly's
shared CPUs a run that spends the allowance slows the whole machine and the site fails its health checks (seen 2026-12-23, 17:21-17:41 UTC).

The owner's own runs save as they go (every 150 fighters) and `watch --source history --resume` (with `--unrated` or not) skips the fighters an earlier run
already read, so a run cut off by a deploy loses at most 150 fighters' work.

### 2c-recent. Last fortnight's results while the vendor is out (round 250)

`WATCH_SOURCES=history:nightly,results:nightly` (fly.toml from round 250) also runs the results source each night on the fights held in the last 14 days
that have no result (`watch --source results --recent 14 --limit 60`: at most 60 fighters' articles, read fresh, not from the cache, since a result a few days
old is only in today's copy). What it finds waits at `/review/updates` as "single unofficial source", like every result from Wikipedia: nothing reaches a page
until an administrator approves it, and a fight the vendor fills in meanwhile makes its proposal stale. It matters most while the vendor's allowance is used
up (December 2026: until 3 January), when nothing else brings last week's results in. Visitors see a quiet line on the home and Data pages while the data
is stale, saying the supplier's next update is due on that day and that recent results are added from public records once checked
(`components/DataLagNotice.tsx`).

### 2d. Enrichment from Wikidata and Commons

With `NIGHTLY_ENRICH=weekly` (Sundays, UTC) or `nightly` the job runs `vendor:enrich --yes` after everything else: the same resumable steps you run by hand (Wikidata staging, linking and Arabic names, honours, champions' reigns, venues, their addresses and places from OpenStreetMap, headshots (1,000 fighters a run since round 234, those linked to Wikidata first), the fighters' social media accounts (round 234), belt and venue pictures), which skip what is done, so a week with few new fighters is quick. It needs `WIKIMEDIA_CONTACT` (sent to Wikimedia with every request) and gives up after 3 hours (it resumes next time). It only fills what is blank or new from those sources; the reigns step proposes rather than overwrites once reigns are held (2b). A failure is a warning in the status, never a failed night. Turn it on: `fly secrets set -a <app> NIGHTLY_ENRICH=weekly WIKIMEDIA_CONTACT=<your address>`. It runs whether or not the vendor update succeeded, so photos still arrive on a night the vendor's allowance is used up; since round 234 `/api/health` shows its exit code (and the news step's) under `nightly.steps`, so you can see from outside that it ran.

## 3. Exit codes (the ones from PLAN.md section 224)

The job's code is the update's own code when the update failed, so a monitor can tell the kinds of failure apart. The same table is in [load-day.md](load-day.md) step 8.

| Code | Meaning |
|---|---|
| 0 | Done. Also when only the off-host copy failed (the status file says `warning`). |
| 1 | Anything else: no `BOXING_API_KEY`, a backup that could not be made or did not verify, the update stopped after 4 hours, a database error. |
| 2 | The vendor is unreachable or refused (network, 4xx/5xx, rate limit or quota). Worth a retry in an hour. |
| 3 | A check refused the data; nothing was written. Needs a look. |
| 75 | Another nightly job is running (nothing was changed), or a hand-run update holds the key's lock (the backup was still taken). Needs nothing. |
| 130 | Stopped by SIGTERM, SIGINT or SIGHUP (a redeploy, a host restart): the update was told to stop and gave its lock back. |

A failed update **leaves the site serving the old data** and records no update, so the 48-hour `stale` alert in `/api/health` keeps counting from the last good one. The job never retries by itself and the scheduler does not run it twice in a day: one failed night is a thing to look at, two raise the alert.

## 4. Copying the backup off the host

A backup on the disk that dies is not one. Set `NIGHTLY_OFFSITE_CMD` to a command; the job runs it through `sh -c` with **the new backup's folder as its one argument** (`$1`), for example `NIGHTLY_OFFSITE_CMD=/app/copy-backup.sh`. It has `NIGHTLY_OFFSITE_TIMEOUT_MIN` minutes; after that it, and everything it started, is stopped. It runs only after a verified backup, and **only reported, never fatal**: a failure, a hang or a missing command is recorded (`warning`, with the command's exit code, 124 for a timeout) and the update is not affected. It gets the container's environment **without `BOXING_API_KEY` and `ANTHROPIC_API_KEY`**, so put its credentials in settings of their own. The job never prints that environment, and the command's own output goes to the log lines marked `offsite:` and nowhere else (not to the status file or `/api/health`).

**The image has no `rclone`, `scp`, `rsync` or `curl`** (it is `node:22-slim`). The command has to exist in your image: add the tool to your Dockerfile (a single `apt-get install` line) or write the copy in Node. Which tool and which storage is your choice; I have not picked one for you (the host guide, PR #165, compares the hosts).

## 5. Reading the result

- **The log.** One line per step, easy to find in the host's log viewer by the prefix:
  ```
  [nightly] started; keep 7 backup(s), schedule 03:30 UTC
  [nightly] step=backup ok exit=0 (done) 1.4s: 2026-10-08T03-31-12Z verified (ringside, accounts); 0 old one(s) removed, newest 7 kept
  [nightly] update: node --import tsx scripts/vendor-backfill.ts --update --cache-dir /data/vendor-cache --no-backup (node options: --max-old-space-size=768, MALLOC_ARENA_MAX 2)
  [nightly]   | 03:31:20  loaded: fighters 41, events 6, bouts 38 ...
  [nightly] step=update ok exit=0 (done) 94.2s: applied: fighters 41, events 6, bouts 38 ...
  [nightly] update peak memory about 331 MB (its own process, beside the site)
  [nightly] step=offsite skipped exit=- (not run) 0s: NIGHTLY_OFFSITE_CMD is not set: the backup stays on this volume only
  [nightly] finished: ok, exit 0 (done); next scheduled 2026-10-09T03:30:00.000Z
  ```
  The vendor key is cut out of every line before it is printed. The scheduler's own lines start `[nightly-scheduler]`.
- **`/data/nightly-status.json`**: `started`, `finished`, `result` (`ok`, `warning`, `failed`, `interrupted`, or `running`), `exitCode` and its meaning, every step's exit code, one-line message and seconds (the update's peak memory too), and `next`. It holds no key and no environment.
- **`/api/health`** gains `data.nightly` once the job has run: `{ result, startedAt, finishedAt, exitCode, steps: { backup, update, offsite }, next }`. No message, no path, no setting (a test checks the whole answer for secrets and paths). **`stale` is unchanged**: it still comes only from the database, so a job that says "ok" cannot hide old data. Point the monitor at `"stale":true` as before; `data.nightly.result` is the reason to look.
- **A start that never came** (round 230): when `next` is more than an hour past and no new run is on record (the machine was stopped or restarted then, or the scheduler is not running), `data.nightly.missed` is `{ due, hoursLate }`, `?strict=1` answers 503 with the reason, and the doctor warns (`nightly-missed`). It clears itself once a run starts, since a run writes its status at once.
- **When a used-up allowance resets** (round 232): RapidAPI's gateway says, on its refusal, how many seconds remain until the plan's allowance resets (`x-ratelimit-requests-reset`). The update adds the time to its last line ("The allowance resets at 2027-01-04T16:41Z"), and the nightly status passes it on as `data.nightly.allowanceResetsAt`, in `?strict=1`'s reason, in the doctor's warning and in the job's sentence, so the owner knows when updates resume without opening the dashboard. Nothing else from the vendor's message is shown. A gateway that does not send the header gives no date.
- **`npm run doctor -- --production`**: warns when the last night failed, its off-host copy failed, or the next start was missed.
- **`/data/nightly-history.json`** (round 237): the last 14 finished nights, newest first (`startedAt`, `finishedAt`, `result`, `exitCode`, the update step's exit
  code). The status file holds only the latest night, so in December 2026 the vendor data went three days stale with one failure on record. `/api/health`
  adds `data.nightly.failedInARow` and `data.nightly.recent` from it, and **the administrators' page `/review/updates` shows a warning** when the last night
  failed or was interrupted (with how many in a row), the start due was missed, the allowance is used up, or a licensed feed's data is stale.

**The first night, by hand.** In the host's shell, with the real environment: `npm run nightly`. Watch the lines above, then `GET /api/health`, then `npm run backup -- verify /data/backups/<newest>`. Do this before relying on the schedule.

## 6. Memory

The site peaks near **1.4 GB** (docs/capacity.md); the update measured **about 340 MB** on a 19,000-fighter test league ([real-data-runbook.md](real-data-runbook.md), the real figure is unknown). Together about 1.75 GB: **on a 2 GB machine the margin is about 0.25 GB for the minutes the update runs, so use 3 to 4 GB if the host offers it, and pick a quiet hour.** What the job does to keep it small:

- The update is **its own process**, never inside the web server. The scheduler and the job are further small processes (the job's own Node is capped at 256 MB of heap).
- The update gets `--max-old-space-size=768` (twice what it measured; an out-of-memory then ends the update, not the site; change it with `NIGHTLY_NODE_OPTIONS`) and `MALLOC_ARENA_MAX=2` (fewer memory arenas in the C library, which is what usually keeps a short-lived Node process from holding more memory than it uses; your own value of `MALLOC_ARENA_MAX` wins).
- Its **peak resident memory is read from `/proc` once a second** while it runs and written to the log and the status file, so after the first night you know the real figure for your league. If the host's out-of-memory killer ends the update it shows as exit 137.

## 7. Restarts, redeploys, and doing it twice

The scheduler decides from the **status file on the volume**, not from memory: it runs the job when today's time (plus the random delay) has passed and **no run has started since it**. So a restart cannot run the job twice in a day (a run that began is recorded even if it failed). A container that was down at the time runs the job when it comes back, ten minutes after starting so the site can finish building its world first. A run cut off by a redeploy is not repeated the same day: it is recorded as interrupted (or, if the container was killed outright, shown as interrupted after six hours); run `npm run nightly` by hand.

SIGTERM (a stop or redeploy) reaches the site, the scheduler and, through it, a running job: the update stops, gives back its lock, and the status says `interrupted`.

## 8. Why no scheduler dependency

The scheduler is about 80 lines of Node (`lib/nightly-schedule.ts`, `scripts/nightly-scheduler.ts`) and a 20-line shell entrypoint. `supercronic` (Fly's blueprint) would add a binary to download in the image build, a checksum to maintain and a crontab file, to say "once a day". It has no memory of whether tonight's run already happened (the status file on the volume is what gives that here), and the random delay needs extra shell. Not worth a dependency.

## Coming fights from the online schedules (round 238)

`npm run watch -- --source fixtures` reads Boxing News 24's fight schedule and the BBC Sport boxing calendar (this month and the next three) and proposes each
coming fight between two boxers we hold, on /review/updates, in three groups: told by both schedules, by one, and those where a name is spelled differently from
ours (check the fighter). An approved fight writes its card (when none is held) and the fight as scheduled, with no result. Every vendor update then takes away
a fight written this way that the vendor has brought (the same two within three days) or whose date is three days gone; `watch --replay` puts back the approved
ones still to come. To look every night, add it to `WATCH_SOURCES` (for example `WATCH_SOURCES=fixtures:nightly`, or `champions:weekly,fixtures:nightly`).
Refused, and counted: a fighter we do not hold (or a name that fits more than one), an opponent still to be named, and a fight with no scheduled rounds given.

## The vendor's allowance (round 242)

When a night's update stopped because the vendor's monthly allowance is used up, and the vendor said when it resets, the following nights skip the update
until that time (recorded as skipped, not failed; the backup and the rest still run). Health gives `cause: "vendor-allowance"` and the reset time.
From round 247 health also says why the data is old while the nights wait: `data.staleReason: "vendor-allowance"` with `data.staleUntil` (the reset
time), and the administrators' page shows a quiet "Waiting for the vendor's allowance" note in place of the red warning. Nothing needs doing.

Once the reset time has passed and before a night has run (round 251), health gives `data.allowanceRenewedAt` (the reset time) and `data.backlogLoadsAt`
(the next nightly job, which asks the vendor again and loads the fights missed meanwhile), and the administrators' page says "The vendor's allowance is
back" instead of the red warning. The visitors' line on the home and Data pages goes by itself once the data is fresh again.

## The checked rows, looked at again on Mondays (round 251)

On Mondays (UTC) the watch step also runs `npm run checked:recheck` (it needs `WIKIMEDIA_CONTACT`): every disputed fight an administrator marked "Checked:
no source" is looked for again in the fight's own English article (its infobox's result) and in the two fighters' articles in Spanish, French, Italian,
German and Portuguese (their record tables). A row one of them tells exactly as one of the two versions (the same method and round; the distance too when
the source gives it) goes back among the ones to decide, with that source shown on the row; nothing is approved. The watch step's message ends
`checked: N looked at, M settled` (round 252: shortened, as a step keeps 200 characters). Run it by hand on the server:
`fly ssh console -a ringsidedb -C "su node -c 'cd /app && WIKIMEDIA_CONTACT=https://ringsidedb.app npm run checked:recheck'"`.

From round 252 the fighters' Russian and Polish articles are read too (Japanese and Dutch were looked at and left out: the articles sampled tell the
fights in prose, with no record table). Every source is read, and a row goes back only when the sources that settle it agree: on 24 December Spanish
Wikipedia gave Bellew v McIntosh as KO 5 and Russian as TKO 5, and two sources on opposite sides settle nothing (the row stays checked, and the line ends
`K disagree`). The row then names every source that agrees ("so do: …").

## The retirement check on Mondays (round 252)

After the checked rows, the watch step runs `rtd-check.ts --fetch` on Mondays (UTC; it needs `WIKIMEDIA_CONTACT`): it fetches only the fight articles
not asked for before, then compares every corner retirement's round with what the articles' words say, and saves the result beside the accounts database
(`rtd-check.json`). The step's message ends `retirements: W of N described, D differ`. A difference is never a failed night: the administrators' page
(/review/updates) shows "Retirement rounds to look at" with the count, and **Retirement rounds** (/review/retirements, administrators and editors) lists
what differs and what agrees, with the sentence, its article and a link that opens the fight's correction form filled in. Nothing is changed by itself.
Round 252 also reads "before the start of the 4th" (and "the beginning of round 4", "stayed on his stool for the 5th", "between the 7th and 8th rounds")
as the round before, ahead of any other round the same sentence names: production's first run read Dempsey v Willard as round 1 from "after the first
round" earlier in the sentence; the site's RTD 3 was right.

## Where an update starts (round 252)

`vendor:backfill --update` starts at the newest card that has happened, less 14 days. From round 252 only the vendor's own cards count: the cards the
Wikipedia queue (`wikipedia:`) and the online fixtures (`online:`) add while the allowance is used up are left out. Rehearsing 3 January on a copy with
the clock moved on showed why: with a Wikipedia card on 2 January and an online card on 3 January, the night of 4 January would have started on 20
December instead of 5 December, the 14 days' overlap gone (and a night that ran late would have missed days). Between the reset and that night, visitors
read "our data supplier's update resumes on …" instead of the plain "last updated" line.

## A long catch-up, the allowance left, KO or TKO (round 253)

- **Over several nights.** The update fetches at most `NIGHTLY_UPDATE_FIGHTERS` fighters a night (default 1,000; `0` = no limit; an
  `--fighters-per-night` in `RINGSIDE_NIGHTLY_UPDATE_ARGS` wins). Past the limit it takes the fighters with the oldest results first, whole fights only,
  and leaves the rest ("N fight(s) left for the next night"): the next night starts from the newest card loaded, so the older days are never skipped. Any
  update of more than 300 fighters paces itself at 400 requests an hour from the start: 1,000 fighters take about two and a half hours, inside the
  four-hour limit. By hand: `npm run vendor:backfill -- --update --fighters-per-night 500`.
- **The allowance left.** RapidAPI's gateway says on every answer how many requests are left of the plan (`x-ratelimit-requests-remaining` and
  `-limit`). The update's last lines say "vendor allowance: R of L requests left (resets at …)"; the nightly job keeps it in the status file (a night that
  did not ask carries the last one on), `/api/health` shows it as `data.nightly.vendorAllowance {remaining, limit, resetsAt, at}`, and the administrators'
  page says "The vendor's allowance is running low" under a tenth. Nothing stops because of it: the allowance itself does.
- **KO or TKO.** The Monday retirement check also compares each KO and TKO with the articles' words (accounts.md); the step's message adds
  `KO or TKO W described, D differ`.

## A catch-up never starts past a fight it left (round 254)

A night that stops at `NIGHTLY_UPDATE_FIGHTERS` writes `catchup.json` beside the database: the date of the oldest past fight it left, and how many. The
next night starts from the newest card loaded less 14 days, or from that date when it is earlier, so a group of fighters reaching late into the window
cannot move the start past fights still waiting; a night that leaves nothing removes the file. The update says "catch-up: the next night starts no later
than …". Rehearsed on the local data's December 2024 fights moved a year on (88 fights): at 40 fighters a night the backlog cleared in four nights, at
20 in eight, oldest days first, no fight left behind; the record is the safeguard for the case the rehearsal did not meet. The Monday retirement check's
message adds `DQ described/differ`.

## More fight articles on Mondays (round 255)

The Monday retirement check's `--fetch` now fetches at most `--fetch-max` titles (500 by default, under ten minutes at one a second): first the fight
articles the cached fighter articles link to, for fights the site holds (they exist: 120 of 120 in the local rehearsal), then the guessed titles of
corner retirements, title fights and fights between two fighters with articles, newest first. Titles Wikipedia does not have are remembered as before.
The step's message adds `boxes read/differ`.

## Fights, titles, scores and places from the fight articles (round 256)

After the linked articles for fights the site holds, the Monday fetch takes those linked for two fighters it holds whose fight it does not. The check
then proposes those fights (into the Wikipedia-records queue, after a fighter's record agrees) and the judges' scores of unanimous and majority
decisions held without them (source `wikipedia:scores`; approved scores are put back after a load from scratch). Titles, places and held scores that
the boxes give otherwise are listed on the Retirement rounds tab, with how many fight articles are held and still to fetch. Nothing is written to the
site's data without an administrator's approval.

## Fetch order and referees (round 257)

The guessed titles now go by what their article could settle: fights with an open question first (a corner retirement's round, a KO, TKO or
disqualification, a unanimous or majority decision held without scores), then the rest, each by title fights between two fighters with articles first
and newest first. A pair two of whose guessed titles Wikipedia does not have is not guessed again (the count of dropped guesses is in the summary and
on the tab). The check also proposes referees for fights held without one (source `wikipedia:referee`) and lists those whose article names another.

## Another fight's box (round 258)

The check leaves any fight article whose summary box names two other fighters (an undercard title redirected to the main event's article) and any box
result naming another winner, and lists corrections already made from such a box ("RECHECK" lines; saved as `recheck` in rtd-check.json and shown
first on the Retirement rounds tab).

## Withdrawn proposals, early decisions (round 259)

Each check re-reads the waiting fights it proposed from fight articles (not the records reader's) and withdraws those it no longer gives; the summary
line "withdrawn from the queue" gives the fights, judges' scores and referees withdrawn, saved as `withdrawn` in rtd-check.json. A decision the record
row says ended before the scheduled distance is proposed as TD (TDRAW for a draw) by both the records reader and the fight-article reader.

## Fetch order and a larger run (round 260)

The guessed fight articles go in this order: corner retirements, title fights with an open question, decisions held without cards, other stoppages,
fights with no referee held, then the rest (within each, the likeliest to have an article first). `--fetch-max N` fetches more in one run, at most
2,000 (about 35 minutes at one request a second):

    fly ssh console -a ringsidedb -C "su node -c 'cd /app && WIKIMEDIA_CONTACT=https://ringsidedb.app npm run rtd:check -- --fetch --fetch-max 1500'"

## Which titles exist, and the run record (round 261)

Before fetching, the check asks Wikipedia which guessed titles exist, 50 to a request (at most 300 requests a run), and fetches only those; a title
that only redirects to a fighter's article counts as missing. `--fetch-max N` now counts articles found, not titles tried. The run is written as it
goes to `rtd-run.json` beside the accounts database (every 50 titles, at the end, and on Ctrl-C or a dropped connection), and shown on the Retirement
rounds tab with what it printed.

## Missing titles asked again; the vendor's allowance is a warning (round 262)

A title Wikipedia did not have is asked again after 90 days (`_missing-since.json` beside the list holds the day; a title on the list from before
counts from the first run that reads it). A night whose update the vendor refused only because its request allowance is used up ends as a warning,
not a failure (exit 0): the backup and the other steps ran, the following nights do not ask until the reset, and "failed in a row" counts real failures.

## Guessing stops when it runs dry; other Wikipedias; the allowance in the history (round 263)

`rtd:check --fetch` checks the titles linked from articles already read every time, then guesses titles until 10 requests in a row (500 guesses) find
no article; the rest wait for another run (`--keep-guessing` goes on to the usual limit). No title is guessed for a fight where neither fighter has an
article. Then, for the KO, TKO, DQ and likely-wrong card rows from fight articles, it fetches up to 200 pages a run from the Spanish, German, French,
Italian and Portuguese Wikipedias (one a second; cached under `wikipedia-cache/_other`; `--no-other-wikis` skips the fetching, cached pages are still
read). The nightly history records a night whose update was refused or not asked only for the vendor's allowance (`cause: "vendor-allowance"`), and
"failed in a row" passes over such nights; the refused nights written before round 263 (update exit 2) are taken the same way while the latest night
says the allowance is used up.

Round 264: the other Wikipedias are also read for rows from fighters' articles (the record table's row for the opponent and year) and for corner
retirements' rounds; one page answers every question about that fighter, and the 200-page budget counts pages, not questions.

Round 265: an English article with no other-language page is asked again after 30 days (`_other/_langlinks-at.json` holds the day), and an other-language
page held for more than 90 days is fetched again (within the budget; the copy held is read if the fetch fails). The queue's scores and referees use at
most half the budget, before the rows.


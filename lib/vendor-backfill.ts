import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { BudgetError, HttpError, NetworkError, type BackfillPlan } from "./providers/boxing-data-api";

/** Every fighter the Boxing Data API adapter creates has an external id starting with this (see fighterId in lib/providers/boxing-data-api.ts). */
export const FEED_FIGHTER_PREFIX = "bda-f-";

/**
 * What is already in a database, against what the vendor feed would put there. Loading real fighters next to the fictional demo league
 * (or another feed's fighters) would mix invented people in with real ones under the same rankings, so the backfill checks first.
 */
export function foreignFighters(db: DatabaseSync): { total: number; fromFeed: number; foreign: number; example: string | null } {
  const q = (sql: string) => (db.prepare(sql).get() as { c: number }).c;
  const total = q("SELECT COUNT(*) c FROM boxers");
  // round 236: fighters added on review from Wikidata (approved Hall of Famers and champions, "wikidata:Q…") belong with the real ones: not foreign. Counting
  // them stopped the nightly update on 22 December, the night after the first 1,171 were approved.
  // round 355 (found rehearsing 4 January): the profiles our own corrections make when two boxers shared one ("split:…") and the ones the online fixtures add
  // ("online:boxer:…") are ours as well. Seven split profiles would have stopped the first night after the vendor's allowance came back.
  const own = `(${[FEED_FIGHTER_PREFIX, "wikidata:", "split:", "online:boxer:"].map((p) => `external_id LIKE '${p}%'`).join(" OR ")})`;
  const fromFeed = q(`SELECT COUNT(*) c FROM boxers WHERE ${own}`);
  const example = (db.prepare(`SELECT name FROM boxers WHERE NOT ${own} LIMIT 1`).get() as { name: string } | undefined)?.name ?? null;
  return { total, fromFeed, foreign: total - fromFeed, example };
}

/**
 * Where a daily update starts: the date of the latest card that has already happened, less an overlap, so a result that arrived late or a
 * card the last run caught before it finished is picked up. Null when nothing has happened yet (there is nothing to update: backfill first).
 */
/**
 * Round 254 (the owner's option 5): a catch-up split over nights leaves fights for the next night; the next night starts from the newest card loaded less
 * the overlap, which a group of fighters reaching late into the window could move past the oldest fight left. The update records that fight's date beside
 * the database and the next start is never later than it; an update that leaves nothing removes the file.
 */
export const catchupPath = (dbFile: string) => path.join(path.dirname(dbFile), "catchup.json");
export function readCatchup(file: string): { since: string; left: number; at: string } | null {
  try { const c = JSON.parse(fs.readFileSync(file, "utf8")) as { since: string; left: number; at: string }; return /^\d{4}-\d\d-\d\d$/.test(c.since) ? c : null; } catch { return null; }
}
export function writeCatchup(file: string, oldestLeft: string | null, left: number, now = new Date()): void {
  if (!oldestLeft || left <= 0) { fs.rmSync(file, { force: true }); return; }
  fs.writeFileSync(file, JSON.stringify({ since: oldestLeft, left, at: now.toISOString() }, null, 1));
}

export function updateSince(db: DatabaseSync, today: string, overlapDays = 14, catchupFile?: string): string | null {
  const held = vendorHeldUntil(db, today);
  if (!held) return null;
  const since = new Date(Date.parse(held) - overlapDays * 86400000).toISOString().slice(0, 10);
  const left = catchupFile ? readCatchup(catchupFile) : null;
  return left && left.since < since ? left.since : since;
}

/**
 * The newest day the vendor's results are held for: its newest past card, but never later than the day before it last answered an update.
 * - Round 252 (found rehearsing 3 January): only the vendor's own cards count. Cards the Wikipedia queue and the online fixtures add while the allowance is
 *   used up would move the start past the first days the vendor was not asked about.
 * - Round 355 (found rehearsing it again): a card announced weeks ahead is held before anyone asks how it ended, so after two weeks without an update the newest
 *   past card says nothing about what was fetched. The update's own record (`ingest_runs`) does. The same day tells the days a short plan left out.
 */
export function vendorHeldUntil(db: DatabaseSync, today: string): string | null {
  const hasExt = (db.prepare("SELECT COUNT(*) n FROM pragma_table_info('events') WHERE name = 'external_id'").get() as { n: number }).n > 0;
  const notWatch = hasExt ? " AND COALESCE(external_id, '') NOT LIKE 'wikipedia:%' AND COALESCE(external_id, '') NOT LIKE 'online:%'" : "";
  const row = db.prepare(`SELECT MAX(date) d FROM events WHERE date <= ? AND COALESCE(status, '') != 'cancelled'${notWatch}`).get(today) as { d: string | null };
  if (!row.d) return null;
  const asked = lastVendorUpdate(db);
  const before = asked ? new Date(Date.parse(asked.slice(0, 10)) - 86400000).toISOString().slice(0, 10) : null;
  return before && before < row.d ? before : row.d;
}

/** When the vendor last answered a load or an update that was written (the run's own stamp), or null. */
export function lastVendorUpdate(db: DatabaseSync): string | null {
  try { return (db.prepare("SELECT at FROM ingest_runs WHERE provider = 'boxing-data-api' ORDER BY id DESC LIMIT 1").get() as { at: string | null } | undefined)?.at ?? null; }
  catch { return null; } // a database from before the table
}

/** Why an update has no starting date: the newest card the database holds (cancelled ones do not count) against today. An empty database, or a clock that is behind. */
export function describeNothingToUpdate(db: DatabaseSync, today: string): string {
  const newest = (db.prepare("SELECT MAX(date) d FROM events WHERE COALESCE(status, '') != 'cancelled'").get() as { d: string | null }).d;
  if (!newest) return "There is nothing to update yet: the database has no completed card. Run the backfill first.";
  const ahead = Math.round((Date.parse(newest) - Date.parse(today)) / 86400000);
  return `There is nothing to update yet: the newest card in the database is dated ${newest} and today is ${today} on this machine${ahead > 0 ? `, so the newest card is ${ahead} day(s) in the future` : ""}. Is this machine's clock right? (\`date\` shows it.) If it is, the database holds no completed card: run the backfill first.`;
}

/** What `--plan` prints: the size of the job and a rough time for it. */
export function describePlan(p: BackfillPlan, o: { gapMs: number; msPerRequest?: number; perHour?: number }): string[] {
  const paced = o.perHour && o.perHour > 0 ? 3_600_000 / o.perHour : 0; // an hourly limit sets the pace when it is slower than the spacing
  const ms = Math.max(o.gapMs + (o.msPerRequest ?? 250), paced); // the wait between requests plus a typical round trip
  const mins = Math.ceil((p.fighterRequests * ms) / 60000);
  const time = (requests: number) => { const m = Math.ceil((requests * ms) / 60000); return m >= 120 ? `${Math.round(m / 6) / 10} hours` : `${m} minute(s)`; };
  const lines = [
    p.allFighters ? `fights ${p.fights}, events ${p.events}, fighters ${p.fighters} chosen of ${p.allFighters} (the most recently active first)` : `fights ${p.fights}, events ${p.events}, fighters ${p.fighters}`,
    `fight list pages fetched to find out: ${p.requestsMade} request(s)`,
    `fighters already in the cache (free): ${p.fightersCached}`,
    paced > 0 ? `fighters still to fetch: ${p.fighterRequests} request(s), about ${time(p.fighterRequests)} at ${o.perHour} requests an hour`
      : `fighters still to fetch: ${p.fighterRequests} request(s), about ${mins} minute(s) at ${o.gapMs} ms between requests`,
    `total still to spend: about ${p.fighterRequests} request(s) (plus any retries)`,
  ];
  if (p.selection && (p.selection.length > 1 || p.allFighters)) {
    lines.push("", "taking only the most recently active fighters (--fighters N) would load, from the fight list alone:");
    for (const s of p.selection) lines.push(`  ${String(s.fighters).padStart(6)} fighters: ${String(s.fights).padStart(6)} fights; ${(s.share * 100).toFixed(0).padStart(3)}% of the fighters have every fight in the list loaded; ${String(s.closed).padStart(6)} sit in groups chosen whole; about ${time(s.fighters)} to fetch`);
    if (p.modes?.length) {
      lines.push("", "the other two ways to choose the same number (fighters asked for, from the fight list alone):");
      for (const m of p.modes) lines.push(`  ${String(m.n).padStart(6)}: --with-opponents asks for ${String(m.opponents).padStart(6)} fighters (each of the ${m.n} has every fight loaded); --whole-groups asks for ${String(m.groups).padStart(6)} (${m.groupsTaken} group(s) taken whole, ${m.groupsSkipped} too big for what was left, the biggest has ${m.largestGroup} fighters)`);
    }
    lines.push("  (A record is right only if every fight is loaded. 'every fight loaded' lets a fighter's opponents show a short record; 'groups chosen whole' is what --complete-only could keep at most, where nobody's record is short. A fighter's career in the list can also be shorter than the vendor's total, which only fetching shows: --check says.)");
  }
  return lines;
}

export interface LockInfo { pid: number; startedAt: string; command: string }
export interface LockOptions { dir?: string; pid?: number; alive?: (pid: number) => boolean; now?: () => Date; command?: string }
const processAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };

/**
 * One backfill at a time per API key on this machine. The plan's hourly allowance belongs to the key, not to a cache directory: a second run (an old one left
 * in another terminal, a --check begun while a load runs) shares the allowance, and the first real run spent hours refused because of exactly that. The lock
 * is a file named by a hash of the key (never the key itself), holding the process id; a lock whose process is gone is stale and is taken over.
 * Returns the path to remove when the run ends; throws, saying which process holds it, when another live run does.
 */
export function acquireBackfillLock(key: string, o: LockOptions = {}): string {
  const dir = o.dir ?? process.env.RINGSIDE_LOCK_DIR ?? os.tmpdir();
  const file = path.join(dir, `ringside-backfill-${crypto.createHash("sha256").update(key).digest("hex").slice(0, 12)}.lock`);
  const pid = o.pid ?? process.pid, alive = o.alive ?? processAlive;
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(file)) {
    let held: Partial<LockInfo> = {};
    try { held = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<LockInfo>; } catch { /* unreadable: treat as stale */ }
    if (typeof held.pid === "number" && held.pid !== pid && alive(held.pid))
      throw new LockHeldError(`Another backfill is already running with this API key (process ${held.pid}, started ${held.startedAt ?? "at an unknown time"}${held.command ? `: ${held.command}` : ""}). They share the plan's hourly allowance, so two runs make each other slow and a rate-limited one refuses most requests. Stop it first (Ctrl-C in its terminal; \`pgrep -fl vendor-backfill\` lists it). If it is not really running, delete ${file}.`);
  }
  const info: LockInfo = { pid, startedAt: (o.now?.() ?? new Date()).toISOString(), command: (o.command ?? "").slice(0, 200) };
  fs.writeFileSync(file, JSON.stringify(info));
  return file;
}

/** Gives the lock back, but only if it is still this process's. */
export function releaseBackfillLock(file: string, pid = process.pid): void {
  try { if ((JSON.parse(fs.readFileSync(file, "utf8")) as LockInfo).pid === pid) fs.rmSync(file, { force: true }); } catch { /* already gone */ }
}

/**
 * How many days a vendor total may trail its results before a surplus counts as a contradiction. The daily update reads fresh fighter records and allows
 * VENDOR_LAG_DAYS (default 7); a load reads a cache that may be days old, and on the first real cache the totals trailed by 9 to 11 days (24 conflicts vanished
 * at 14 days, 3 at 7), so a load allows VENDOR_LOAD_LAG_DAYS, else VENDOR_LAG_DAYS, else 14. A value that is not a whole number of days above 0 is ignored.
 */
export function lagDays(kind: "update" | "load", env: Record<string, string | undefined> = { VENDOR_LAG_DAYS: process.env.VENDOR_LAG_DAYS, VENDOR_LOAD_LAG_DAYS: process.env.VENDOR_LOAD_LAG_DAYS }): number {
  const ok = (x: string | undefined) => { const n = Number(x); return x !== undefined && x !== "" && Number.isInteger(n) && n > 0 ? n : undefined; };
  return kind === "update" ? ok(env.VENDOR_LAG_DAYS) ?? 7 : ok(env.VENDOR_LOAD_LAG_DAYS) ?? ok(env.VENDOR_LAG_DAYS) ?? 14;
}

/** Exit codes of `vendor:backfill` (and so of `vendor:fetch`). Everything not listed is 1. */
export const EXIT_VENDOR = 2, EXIT_REFUSED = 3, EXIT_LOCKED = 75;

/** Thrown when another run holds the lock for this key (exit 75, EX_TEMPFAIL: try again later). */
export class LockHeldError extends Error {}
/** Thrown when a check refused the data: the validator, the record gate, a fighter that could not be fetched (exit 3). */
export class CheckRefusedError extends Error {}

/** The vendor sent something that is not an answer (not JSON, not the envelope, a changed shape, an empty window): a check on the data, not a failure of the network. */
const RUBBISH = /^Boxing Data API (sent something that is not JSON|sent an unexpected answer|error on|changed shape|returned no usable fights)/;

/** 2 the vendor is unreachable or refused (network down, 4xx/5xx, quota, rate limit, request budget); 3 a check refused the data; 75 the lock is held; otherwise 1. */
export function exitCodeFor(e: unknown): number {
  if (e instanceof LockHeldError) return EXIT_LOCKED;
  if (e instanceof CheckRefusedError) return EXIT_REFUSED;
  if (e instanceof HttpError || e instanceof NetworkError || e instanceof BudgetError) return EXIT_VENDOR;
  const m = e instanceof Error ? e.message : String(e);
  if (RUBBISH.test(m)) return EXIT_REFUSED;
  if (/^Boxing Data API unreachable on /.test(m)) return EXIT_VENDOR;
  return 1;
}

/** The notes that mean an update skipped or ignored something, and how each is said. */
const SKIPPED: [string, string][] = [
  ["fightsSkipped", "fight(s) skipped (a field missing)"], ["fightsSkippedUnreadable", "fight(s) skipped as unreadable"], ["boutsDroppedUnknownFighter", "fight(s) left out (a fighter could not be fetched)"],
  ["textCleaned", "text(s) cleaned"], ["outcomeUnreadable", "result(s) kept as unsettled"], ["statusUnknown", "fight(s) with an unknown status kept as unsettled"],
  ["finishedInFuture", "result(s) dropped (dated in the future)"], ["careerTotalImplausible", "implausible career total(s) ignored"], ["physicalsImplausible", "implausible height or reach value(s) ignored"],
["boutsOutsideSelection", "fight(s) left for the next night (--fighters-per-night)"],
    ["roundUnreadable", "unreadable round count(s) read as ten"], ["daysBeforePlan", "day(s) before the plan's date range not fetched"], ["duplicateFightsDisagree", "fight(s) listed twice that disagree"],
];
/** One line for the end of an update that skipped or ignored anything (from the provider's notes); null when every counter is zero. */
export function skippedSummary(notes: Record<string, number>): string | null {
  const parts = SKIPPED.filter(([k]) => (notes[k] ?? 0) > 0).map(([k, w]) => `${notes[k]} ${w}`);
  return parts.length ? `update done, but ${parts.join(", ")}: see "approximated or skipped" above.` : null;
}

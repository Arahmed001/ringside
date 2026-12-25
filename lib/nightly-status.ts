import fs from "node:fs";
import path from "node:path";

/**
 * The optional in-container nightly job (`npm run nightly`, docs/nightly.md) leaves one small file beside the database, `nightly-status.json`: when it started and
 * finished, what each step returned, and when the next run is due. This module only reads and writes that file, with nothing heavy imported, so the health route, the
 * doctor and the scheduler can all use it. Nothing in it is a secret; /api/health still shows only the coarse `publicNightly` part (no message, no path).
 */
export const STATUS_FILE = "nightly-status.json";
/** A run that says it is still running after this long is treated as dead (killed with its container): no real run lasts so long (the update times out at 4 h). */
export const RUNNING_STALE_HOURS = 6;

/** The settings the job and its scheduler read. Listed here (not scattered) so the doctor, the docs and the drift test agree; they are all optional. */
export type NightlyEnv = Record<"NIGHTLY_SCHEDULE" | "NIGHTLY_KEEP" | "NIGHTLY_OFFSITE_CMD" | "NIGHTLY_OFFSITE_TIMEOUT_MIN" | "NIGHTLY_JITTER_MIN" | "NIGHTLY_NODE_OPTIONS" | "RINGSIDE_NIGHTLY_UPDATE_ARGS" | "WATCH_SOURCES" | "NEWS_REFRESH" | "NIGHTLY_ENRICH" | "NIGHTLY_PING_URL" | "NIGHTLY_UPDATE_FIGHTERS", string | undefined>;
export const nightlyEnv = (): NightlyEnv => ({
  NIGHTLY_SCHEDULE: process.env.NIGHTLY_SCHEDULE, NIGHTLY_KEEP: process.env.NIGHTLY_KEEP, NIGHTLY_OFFSITE_CMD: process.env.NIGHTLY_OFFSITE_CMD,
  NIGHTLY_OFFSITE_TIMEOUT_MIN: process.env.NIGHTLY_OFFSITE_TIMEOUT_MIN, NIGHTLY_JITTER_MIN: process.env.NIGHTLY_JITTER_MIN, NIGHTLY_NODE_OPTIONS: process.env.NIGHTLY_NODE_OPTIONS,
  RINGSIDE_NIGHTLY_UPDATE_ARGS: process.env.RINGSIDE_NIGHTLY_UPDATE_ARGS, WATCH_SOURCES: process.env.WATCH_SOURCES, NEWS_REFRESH: process.env.NEWS_REFRESH, NIGHTLY_ENRICH: process.env.NIGHTLY_ENRICH, NIGHTLY_PING_URL: process.env.NIGHTLY_PING_URL,
  NIGHTLY_UPDATE_FIGHTERS: process.env.NIGHTLY_UPDATE_FIGHTERS,
});

/**
 * What an exit code means (PLAN.md section 224; the same table as docs/load-day.md step 8). The first block is the update's own, passed through as the job's code;
 * the job adds nothing of its own except that a failed backup with a good update is 1. 4 and above are not used here.
 */
export const EXIT_MEANING: Record<number, string> = {
  0: "done",
  1: "anything else (a missing key, a bad option, the clock message, a backup or database error)",
  2: "the vendor is unreachable or refused",
  3: "a check refused the data (nothing was written)",
  75: "another run holds the lock (try again later)",
  130: "stopped by SIGINT, SIGTERM or SIGHUP",
};
export const exitMeaning = (code: number | null): string => (code === null ? "not run" : EXIT_MEANING[code] ?? (code > 128 ? `killed by signal ${code - 128}` : "anything else"));

export type StepName = "backup" | "update" | "watch" | "news" | "offsite" | "enrich";
export interface StepResult {
  name: StepName;
  /** null: the step did not run (cut short, or an offsite command was never set) */
  exitCode: number | null;
  ok: boolean;
  skipped?: boolean;
  /** one line, no secret: the key is cut out and an offsite command's own words are never kept */
  message: string;
  meaning: string;
  seconds: number;
  /** the update's largest resident memory seen while it ran, in MB (Linux only) */
  peakMemoryMb?: number;
  /** round 253 (option 3): the update step: the vendor plan's allowance as the gateway last told it (`at`: when it was seen); a night that did not ask the
   * vendor carries the last one on */
  allowance?: VendorAllowance;
}
export interface VendorAllowance { remaining: number; limit: number; resetsAt: string | null; at: string }
/** Below this share of the plan left, the administrators' page says so (calmly; nothing has failed). */
export const ALLOWANCE_LOW_SHARE = 0.1;
export const ALLOWANCE_LINE = /^vendor allowance: (\d+) of (\d+) requests left(?: \(resets at (\S+)\))?/;
export type NightlyResult = "running" | "ok" | "warning" | "failed" | "interrupted";
export interface NightlyStatus {
  version: 1;
  started: string;
  finished: string | null;
  result: NightlyResult;
  /** the job's own exit code: the update's if it failed, else 1 for a failed backup, else 0; null while running */
  exitCode: number | null;
  exitMeaning: string;
  steps: StepResult[];
  /** the next scheduled start, when NIGHTLY_SCHEDULE is on; null when the job is only run by hand */
  next: string | null;
}

/** Where the file lives: in the data folder (the one holding the database), which is the volume. */
export function statusPath(env: Record<string, string | undefined> = { DATABASE_PATH: process.env.DATABASE_PATH }): string {
  return path.join(path.dirname(env.DATABASE_PATH?.trim() || path.join(process.cwd(), "data", "ringside.db")), STATUS_FILE);
}

/** Written whole to a side file and renamed, so a reader never sees half of it. */
export function writeStatus(file: string, s: NightlyStatus): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

const RESULTS = new Set<string>(["running", "ok", "warning", "failed", "interrupted"]);
/** The file, or null when it is missing, unreadable or not the shape this version writes (a reader never throws on it). */
export function readStatus(file: string): NightlyStatus | null {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<NightlyStatus>;
    if (!j || j.version !== 1 || typeof j.started !== "string" || !Number.isFinite(Date.parse(j.started)) || !RESULTS.has(String(j.result)) || !Array.isArray(j.steps)) return null;
    return j as NightlyStatus;
  } catch { return null; }
}

/** What /api/health says: a few facts, no message, no path, no key. */
export interface PublicNightly {
  result: NightlyResult;
  startedAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  /** each step's exit code (null: it did not run) */
  steps: Partial<Record<StepName, number | null>>;
  next: string | null;
  /** why it failed, when that is a known thing the owner acts on (round 217): the vendor's request allowance is used up, so nothing was loaded and the site keeps
   * its data until the allowance resets or the plan is upgraded. Absent otherwise. Says nothing secret: no message, no key. */
  cause?: "vendor-allowance";
  /** round 232: with `cause`, when the gateway said the allowance resets (an ISO time), so the owner knows when updates resume; absent when it did not say */
  allowanceResetsAt?: string;
  /** round 230: the start that was due (`next`) more than MISSED_GRACE_HOURS ago with no new run on record: the scheduler did not start it (a stopped or
   * restarted machine, or the scheduler itself). Absent otherwise. A run that starts writes its own status at once, so this clears itself. */
  missed?: { due: string; hoursLate: number };
  /** round 237: how many of the latest finished runs failed one after another (0 when the last one did not), from the history file; absent without one */
  failedInARow?: number;
  /** round 253 (option 3): the vendor plan's allowance as the last update saw it: how many requests are left of the plan's limit, and when that was */
  vendorAllowance?: VendorAllowance;
  /** round 237: the last nights, newest first (at most HISTORY_KEEP): when each started and how it ended */
  recent?: { startedAt: string; result: NightlyResult; update: number | null; cause?: "vendor-allowance" }[];
}
/** How long after its due time a start may take before it counts as missed: a start writes its status at once, so an hour is generous. */
export const MISSED_GRACE_HOURS = 1;
/** The vendor's own words for a used-up allowance, as the update's last line repeats them ("Boxing Data API quota used up on /v2/fights/: You have exceeded the MONTHLY quota…"). */
export const ALLOWANCE_USED = /quota used up|exceeded the (?:monthly|daily|weekly) quota|allowance is used up/i;
/** Round 232: the update's own words for when the allowance resets ("The allowance resets at 2027-01-05T14:12Z"), from the gateway's header. */
export const ALLOWANCE_RESETS = /allowance resets at (\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z)/;
export function publicNightly(s: NightlyStatus | null, nowMs = Date.now()): PublicNightly | null {
  if (!s) return null;
  const dead = s.result === "running" && nowMs - Date.parse(s.started) > RUNNING_STALE_HOURS * 3_600_000; // killed with its container, never finished
  const steps: PublicNightly["steps"] = {};
  for (const st of s.steps) if (["backup", "update", "watch", "news", "offsite", "enrich"].includes(st.name)) steps[st.name] = typeof st.exitCode === "number" ? st.exitCode : null;
  const text = (x: unknown) => (typeof x === "string" && Number.isFinite(Date.parse(x)) ? x : null);
  const upd = s.steps.find((st) => st.name === "update");
  // round 242: a night that did not ask the vendor because the allowance was known to be used up says so too (the update was skipped, not failed)
  const used = !!upd && (!upd.ok || !!upd.skipped) && ALLOWANCE_USED.test(upd.message ?? "");
  const resets = used ? (upd!.message ?? "").match(ALLOWANCE_RESETS)?.[1] : undefined;
  const cause = used ? { cause: "vendor-allowance" as const, ...(resets && Number.isFinite(Date.parse(resets)) ? { allowanceResetsAt: resets } : {}) } : {};
  const next = text(s.next);
  const late = next && s.result !== "running" ? (nowMs - Date.parse(next)) / 3_600_000 : 0;
  const missed = late > MISSED_GRACE_HOURS ? { missed: { due: next!, hoursLate: Math.round(late * 10) / 10 } } : {};
  const al = upd?.allowance;
  const allowance = al && Number.isFinite(al.remaining) && Number.isFinite(al.limit) && al.limit > 0 ? { vendorAllowance: { remaining: al.remaining, limit: al.limit, resetsAt: al.resetsAt ?? null, at: al.at } } : {};
  return { result: dead ? "interrupted" : s.result, startedAt: s.started, finishedAt: text(s.finished), exitCode: typeof s.exitCode === "number" ? s.exitCode : null, steps, next, ...cause, ...missed, ...allowance };
}

/**
 * Round 237: the last nights, beside the status file (which holds only the latest run), so a run of failures shows: the vendor data went three days stale
 * in December 2026 with nothing but the latest night on record. One entry per finished run, newest first, HISTORY_KEEP kept.
 */
export const HISTORY_FILE = "nightly-history.json";
export const HISTORY_KEEP = 14;
export type HistoryEntry = {
  startedAt: string; finishedAt: string | null; result: NightlyResult; exitCode: number | null; update: number | null;
  /** round 263 (the owner's option 5): the update was refused, or not asked, only because the vendor's allowance is used up */
  cause?: "vendor-allowance";
};
export const historyPath = (statusFile: string) => path.join(path.dirname(statusFile), HISTORY_FILE);
export function readHistory(file: string): HistoryEntry[] {
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); return Array.isArray(j) ? (j as HistoryEntry[]).filter((e) => e && typeof e.startedAt === "string" && RESULTS.has(String(e.result))) : []; }
  catch { return []; }
}
export function appendHistory(file: string, s: NightlyStatus): void {
  const upd = s.steps.find((st) => st.name === "update");
  const allowance = !!upd && (!upd.ok || !!upd.skipped) && ALLOWANCE_USED.test(upd.message ?? "");
  const entry: HistoryEntry = { startedAt: s.started, finishedAt: s.finished ?? null, result: s.result, exitCode: typeof s.exitCode === "number" ? s.exitCode : null, update: upd && typeof upd.exitCode === "number" ? upd.exitCode : null, ...(allowance ? { cause: "vendor-allowance" as const } : {}) };
  const list = [entry, ...readHistory(file).filter((e) => e.startedAt !== s.started)].slice(0, HISTORY_KEEP);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2) + "\n");
  fs.renameSync(tmp, file);
}
/**
 * Failed (or interrupted) runs one after another, counted from the newest. Round 263 (the owner's option 5): a night that failed only because the vendor's
 * allowance was used up is passed over, neither counted nor ending the run: nothing went wrong on the site's side (round 262 makes such nights a warning).
 */
export const failedInARow = (h: HistoryEntry[]): number => {
  let n = 0;
  for (const e of h) { if (e.cause === "vendor-allowance" && e.result === "failed") continue; if (e.result === "failed" || e.result === "interrupted") n++; else break; }
  return n;
};
/**
 * Round 263: the nights written before round 263 carry no cause. While the latest night says the allowance is used up, the failed nights just before it
 * whose update the vendor refused (exit 2) are taken as the same cause (production's 12-23 and 12-24 nights).
 */
export function withLegacyCause(h: HistoryEntry[], latestCause: PublicNightly["cause"]): HistoryEntry[] {
  if (latestCause !== "vendor-allowance") return h;
  let open = true;
  return h.map((e) => {
    if (!open || e.cause) return e;
    if (e.result === "failed" && e.update === 2) return { ...e, cause: "vendor-allowance" as const };
    if (e.result !== "warning" && e.result !== "ok") open = false;
    return e;
  });
}

/** The job's last result for the health route and the doctor: null when the job has never run (or is not used). */
export const lastNightly = (env?: Record<string, string | undefined>, nowMs?: number): PublicNightly | null => {
  const file = statusPath(env), p = publicNightly(readStatus(file), nowMs);
  if (!p) return null;
  const h = withLegacyCause(readHistory(historyPath(file)), p.cause);
  return h.length ? { ...p, failedInARow: failedInARow(h), recent: h.map((e) => ({ startedAt: e.startedAt, result: e.result, update: e.update, ...(e.cause ? { cause: e.cause } : {}) })) } : p;
};

/** `HH:MM` (UTC) or null when it is off or not that. */
export function parseSchedule(text: string | undefined): { hour: number; minute: number } | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec((text ?? "").trim());
  return m ? { hour: +m[1], minute: +m[2] } : null;
}
/** The first start at HH:MM UTC strictly after `from`. */
export function nextSlot(from: Date, s: { hour: number; minute: number }): Date {
  const t = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), s.hour, s.minute);
  return new Date(t > from.getTime() ? t : t + 86_400_000);
}

/**
 * Round 242: when the last night's update said the vendor's allowance is used up and when it resets, and that time is still ahead: the time (ISO). The next
 * nights do not ask the vendor before then (each request would be refused, and the night would count as failed for nothing). Null otherwise.
 */
export function allowanceWait(s: NightlyStatus | null, nowMs = Date.now()): string | null {
  const upd = s?.steps.find((st) => st.name === "update");
  if (!upd || !ALLOWANCE_USED.test(upd.message ?? "")) return null;
  const at = (upd.message ?? "").match(ALLOWANCE_RESETS)?.[1];
  return at && Number.isFinite(Date.parse(at)) && Date.parse(at) > nowMs ? at : null;
}

/**
 * Round 247 (the owner's option 5): the reset time when the data is old only because the nights are waiting for the vendor's allowance (as the last status
 * says, and the time is still ahead); null otherwise. Health and the administrators' warning say "waiting until", not a bare "stale", while it holds.
 */
export const allowanceWaitNow = (env?: Record<string, string | undefined>, nowMs = Date.now()): string | null => allowanceWait(readStatus(statusPath(env)), nowMs);

/**
 * Round 251 (the owner's option 6): the reset time once it has PASSED, while the last night still says the allowance was used up: the allowance is back and
 * the next night will ask the vendor again (and load the backlog). Null otherwise: before the reset (see allowanceWait), or once a night has run since.
 */
export function allowanceRenewed(s: NightlyStatus | null, nowMs = Date.now()): string | null {
  const upd = s?.steps.find((st) => st.name === "update");
  if (!upd || !ALLOWANCE_USED.test(upd.message ?? "")) return null;
  const at = (upd.message ?? "").match(ALLOWANCE_RESETS)?.[1];
  return at && Number.isFinite(Date.parse(at)) && Date.parse(at) <= nowMs ? at : null;
}
export const allowanceRenewedNow = (env?: Record<string, string | undefined>, nowMs = Date.now()): string | null => allowanceRenewed(readStatus(statusPath(env)), nowMs);

/** Round 251: when the next nightly job starts (ISO), from NIGHTLY_SCHEDULE; null when it is off. */
export function nextNightlyAt(schedule: string | undefined = process.env.NIGHTLY_SCHEDULE, nowMs = Date.now()): string | null {
  const s = parseSchedule(schedule);
  return s ? nextSlot(new Date(nowMs), s).toISOString() : null;
}

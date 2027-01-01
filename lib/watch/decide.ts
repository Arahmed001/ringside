import type { DatabaseSync } from "node:sqlite";
import { audit, nowIso } from "../accounts/store";
import type { User } from "../accounts/users";
import { SOURCES } from "./run";
import { applyCorrections } from "../accounts/corrections";
import { recomputeRatings } from "../ingest";
import { giveFamousSlugs } from "../slug-owner";
import { noteDataChanged } from "../db-version";

export const MAX_BATCH = 50;
export type DecideError = "forbidden" | "not_found" | "not_pending" | "unknown_source" | "stale" | "gone" | "bad_proposal" | "note_required" | "too_many" | "failed";
export interface Decided { id: number; ok: boolean; error?: DecideError }
export interface DecideReport { results: Decided[]; approved: number; rejected: number; changedData: boolean; ratingsRecomputed: boolean; cleanupQueued?: boolean }
/**
 * Round 248: when the bookkeeping after a write runs. "now" (scripts, tests): before the call returns. "later" (the review pages): the call returns as soon as the
 * changes are written, and the bookkeeping runs a moment afterwards, once for everything approved meanwhile (`queueCleanup`).
 */
export type After = "now" | "later";

/**
 * An admin's decision on proposed changes. This is the only place a proposal changes the live data, and only an admin may call it (editors keep the report queues).
 *  - approve: the source's `apply` writes the change to the live data, then the proposal is marked approved with who and when, and an audit row names it. A change that no
 *    longer fits what is held (`stale`, `gone`) is refused and stays pending: the next watch run will replace or retire it.
 *  - reject: needs a note (why), and is remembered, so the same change is not raised again while the source says the same.
 * Each id is decided on its own: one that cannot be applied does not stop the others, and the report says which. At most MAX_BATCH ids in a call (a group decision, lib/watch/groups.ts, raises the limit: it decides on exactly the proposals it was shown).
 */
export function decide(admin: User | null, ids: number[], decision: "approved" | "rejected", note: string, main: DatabaseSync, acc: DatabaseSync, limit = MAX_BATCH, after: After = "now"): DecideReport | { error: DecideError } {
  const start = begin(admin, ids, decision, note, limit);
  if ("error" in start) return start;
  const st = { ...start, ratings: false };
  decideSome(st, [...new Set(ids)], main, acc);
  return finish(st, main, acc, after);
}

/**
 * Round 236: the same, for a whole group, in chunks of CHUNK with a pause between them so the site keeps answering visitors. Approving the 1,171 new
 * fighters in one go on 2026-12-22 held the server's only thread for about 90 seconds. Each chunk's bookkeeping (status and audit rows) is one transaction.
 */
export const CHUNK = 50;
export async function decideInChunks(admin: User | null, ids: number[], decision: "approved" | "rejected", note: string, main: DatabaseSync, acc: DatabaseSync, limit = MAX_BATCH, pauseMs = 20, after: After = "now"): Promise<DecideReport | { error: DecideError }> {
  const start = begin(admin, ids, decision, note, limit);
  if ("error" in start) return start;
  const st = { ...start, ratings: false };
  const all = [...new Set(ids)];
  for (let i = 0; i < all.length; i += CHUNK) {
    decideSome(st, all.slice(i, i + CHUNK), main, acc);
    if (i + CHUNK < all.length) await new Promise((r) => setTimeout(r, pauseMs));
  }
  return finish(st, main, acc, after);
}

type State = { admin: User; decision: "approved" | "rejected"; note: string; report: DecideReport; ratings: boolean };

function begin(admin: User | null, ids: number[], decision: "approved" | "rejected", note: string, limit: number): Omit<State, "ratings"> | { error: DecideError } {
  if (!admin || admin.role !== "admin") return { error: "forbidden" };
  if (!ids.length || ids.length > limit) return { error: "too_many" };
  note = note.trim();
  if (decision === "rejected" && !note) return { error: "note_required" };
  return { admin, decision, note, report: { results: [], approved: 0, rejected: 0, changedData: false, ratingsRecomputed: false } };
}

function decideSome(st: State, ids: number[], main: DatabaseSync, acc: DatabaseSync): void {
  const { admin, decision, note, report } = st;
  const get = acc.prepare("SELECT * FROM proposals WHERE id = ?");
  const mark = acc.prepare("UPDATE proposals SET status = ?, decided_by = ?, decided_at = ?, note = ? WHERE id = ? AND status = 'pending'");
  acc.exec("BEGIN IMMEDIATE");
  try {
    for (const id of ids) {
      const p = get.get(id) as Record<string, string | number | null> | undefined;
      if (!p) { report.results.push({ id, ok: false, error: "not_found" }); continue; }
      if (p.status !== "pending") { report.results.push({ id, ok: false, error: "not_pending" }); continue; }
      if (decision === "approved") {
        const src = SOURCES.find((s) => s.id === p.source);
        if (!src) { report.results.push({ id, ok: false, error: "unknown_source" }); continue; }
        let r;
        try {
          r = src.apply(main, { kind: p.kind as string, targetKey: p.target_key as string, label: p.label as string, old: json(p.old_json), new: json(p.new_json), evidence: json(p.evidence_json) });
        } catch { report.results.push({ id, ok: false, error: "failed" }); continue; }
        if (!r.ok) { report.results.push({ id, ok: false, error: r.error }); continue; }
        if (r.changed) report.changedData = true;
        if (r.ok && r.ratings) st.ratings = true;
      }
      mark.run(decision, admin.id, nowIso(), note || null, id);
      audit(acc, admin.username, decision === "approved" ? "update.approve" : "update.reject", `proposal:${id}`, JSON.stringify({ source: p.source, kind: p.kind, key: p.target_key, note: note || undefined }));
      report.results.push({ id, ok: true });
      if (decision === "approved") report.approved++; else report.rejected++;
    }
    acc.exec("COMMIT");
  } catch (e) { acc.exec("ROLLBACK"); throw e; }
}

function finish(st: State, main: DatabaseSync, acc: DatabaseSync, after: After = "now"): DecideReport {
  const { report } = st;
  if (!report.changedData) return report;
  if (after === "later") { queueCleanup(main, acc, st.ratings); report.cleanupQueued = true; return report; }
  report.ratingsRecomputed = cleanUp(main, acc, st.ratings);
  return report;
}

/**
 * What the daily update does after it writes, done once for the whole batch: accepted corrections are put back over what was approved, a moved result moves the
 * ratings, and a Hall of Famer just approved takes his name's address (round 242). Returns whether the ratings were worked out again.
 */
export function cleanUp(main: DatabaseSync, acc: DatabaseSync, ratings: boolean): boolean {
  try { applyCorrections(main, acc); } catch (e) { console.error("corrections not applied:", (e as Error).message); }
  if (ratings) recomputeRatings(main);
  try { giveFamousSlugs(main); } catch (e) { console.error("plain addresses not given:", (e as Error).message); }
  return ratings;
}

/**
 * Round 248: the bookkeeping after an approval made on the review pages, run a moment after the answer has gone. On 24 December approving 68 changes held the
 * site's only thread, and everyone waiting on it, for some ten minutes on a CPU-starved machine; the page gave up and the approval looked broken. Approvals that
 * arrive while it waits or runs are folded into one more run, never two at once. When it is done the site's data is rebuilt in the background (`noteDataChanged`).
 */
type Cleanup = { ratings: boolean; timer?: ReturnType<typeof setTimeout>; running?: Promise<void>; again?: boolean; main?: DatabaseSync; acc?: DatabaseSync; runs: number };
const gc = globalThis as unknown as { __ringsideCleanup?: Cleanup };
export const CLEANUP_DELAY_MS = 250;

export function queueCleanup(main: DatabaseSync, acc: DatabaseSync, ratings: boolean): void {
  const c = (gc.__ringsideCleanup ??= { ratings: false, runs: 0 });
  c.ratings ||= ratings; c.main = main; c.acc = acc;
  if (c.running) { c.again = true; return; }
  if (c.timer) return;
  c.timer = setTimeout(() => { c.timer = undefined; void runCleanup(c); }, CLEANUP_DELAY_MS);
}

async function runCleanup(c: Cleanup): Promise<void> {
  c.running = (async () => {
    do {
      c.again = false;
      const ratings = c.ratings; c.ratings = false;
      const t0 = performance.now();
      try { cleanUp(c.main!, c.acc!, ratings); c.runs++; } catch (e) { console.error("[ringside] bookkeeping after an approval failed:", (e as Error).message); }
      if (process.env.NODE_ENV === "production") console.log(JSON.stringify({ event: "approval_cleanup", ms: Math.round(performance.now() - t0), ratings }));
      noteDataChanged(); // the ratings and addresses just written: the world rebuilds in the background, as for another process's commit
      if (c.again) await new Promise((r) => setTimeout(r, CLEANUP_DELAY_MS));
    } while (c.again);
  })();
  try { await c.running; } finally { c.running = undefined; }
}

/** Resolves once the queued bookkeeping (if any) has run: for tests, and for a script that wants to wait. */
export async function cleanupSettled(): Promise<void> {
  const c = gc.__ringsideCleanup;
  for (let i = 0; c && (c.timer || c.running) && i < 400; i++) { if (c.running) await c.running; else await new Promise((r) => setTimeout(r, 25)); }
}
/** Whether bookkeeping is waiting or running, and how many runs have finished: for the health check and the tests. */
export function cleanupState(): { busy: boolean; runs: number } {
  const c = gc.__ringsideCleanup;
  return { busy: !!(c && (c.timer || c.running)), runs: c?.runs ?? 0 };
}

const json = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : null);

/** How many proposals wait, for /review and /api/health. */
export function pendingCount(acc: DatabaseSync | null): number {
  if (!acc) return 0;
  try { return (acc.prepare("SELECT COUNT(*) c FROM proposals WHERE status = 'pending'").get() as { c: number }).c; } catch { return 0; }
}

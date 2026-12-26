import { getDb, noteDataChanged } from "@/lib/db";
import { accountsDb } from "@/lib/accounts/store";
import { fail, isRole, json, postBody, str, userOf } from "@/lib/accounts/api";
import { limits } from "@/lib/accounts/guard";
import { acceptEverythingWaiting, decideGroup, proposalGroups, type GroupError } from "@/lib/watch/groups";
import { proposalCounts } from "@/lib/watch/proposals";
import { listRules } from "@/lib/watch/rules";
import { cleanupState } from "@/lib/watch/decide";
import { cpuShortage } from "@/lib/cpu-steal";
import { machineSizeIfHosted } from "@/lib/machine-size";
import { SOURCES } from "@/lib/watch/run";
import { heldSameIds } from "@/lib/watch/held";
import { gapFillIds } from "@/lib/watch/gap-fill";
import { lastNightFound } from "@/lib/watch/last-night";
import { lastNightly } from "@/lib/nightly-status";
import { nowMs } from "@/lib/clock";
import { queueBacklog } from "@/lib/watch/backlog";

const status: Record<GroupError, number> = { forbidden: 403, not_found: 404, not_pending: 409, unknown_source: 409, stale: 409, gone: 409, bad_proposal: 409, note_required: 400, too_many: 400, failed: 500, group_changed: 409, group_empty: 409, pick_one: 409 };

/** The waiting changes by group, with counts, statistics and samples, and the standing rules: ADMINS only. ?status=pending (default) | approved | rejected | superseded. */
export async function GET(req: Request) {
  const user = userOf(req);
  if (!isRole(user, "admin")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  const st = new URL(req.url).searchParams.get("status") ?? "pending";
  if (!["pending", "approved", "rejected", "superseded"].includes(st)) return fail("bad_request");
  const acc = accountsDb();
  // round 248: `cpu` when the machine is short of processor time, and `cleaning` while the bookkeeping after an approval is still to run: why a page may be slow just now
  const groups = proposalGroups(acc, st);
  // round 251 (option 1): how many of a "fight added" group are already on the site exactly as they say, for "reject the ones already held"
  if (st === "pending" && groups.some((g) => g.kind === "fight_added")) { const main = await getDb(); for (const g of groups) if (g.kind === "fight_added") { g.heldSame = heldSameIds(main, acc, g.source, g.kind, g.field).length; g.fillsGap = gapFillIds(main, acc, g.source, g.kind, g.field).length; } }
  // round 251 (option 5): what last night's watch found, by source, for the top of the page
  const night = st === "pending" ? lastNightly(undefined, nowMs()) : null;
  const lastNight = night ? lastNightFound(acc, await getDb(), night) : null;
  // round 264 (the owner's option 5): last night did not load from the vendor because its allowance is used up: said beside "Found last night"
  const vendorWait = night?.cause === "vendor-allowance" ? { until: night.allowanceResetsAt ?? null, asked: typeof night.steps.update === "number", at: night.startedAt } : null;
  // round 272 (the owner's option 4): what is waiting, by source and how long, for the top of the page
  const backlog = st === "pending" ? queueBacklog(acc, nowMs()) : null;
  return json({ backlog, lastNight, vendorWait, groups, counts: proposalCounts(acc), rules: listRules(acc), sources: SOURCES.map((s) => ({ id: s.id, label: s.label, kind: s.kind, terms: s.terms })), cpu: cpuShortage(), cleaning: cleanupState().busy, machine: machineSizeIfHosted() });
}

/**
 * {action: "decide", source, kind, field, decision: "approved" | "rejected", note, expectCount}: every waiting proposal of that group. `expectCount` is the number the page showed:
 * if the group has changed since (409 group_changed) nothing is decided, so a proposal that arrived after the page loaded is never approved unseen.
 * `shown` (round 247): the ids of the sampled rows the page showed for that group, over every draw; the log records them (those in the group) with the decision.
 * {action: "baseline", note, expectCount}: accept everything the vendor's feed has waiting, in one logged step (a note is required).
 * Round 248: the changes are written before the answer; the bookkeeping (ratings, corrections) and the rebuild of the site's data follow in the background,
 * and `showsSoon` says the pages will show them within a few minutes.
 */
export async function POST(req: Request) {
  const r = await postBody(req);
  if (r instanceof Response) return r;
  const user = userOf(req);
  if (!isRole(user, "admin")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  if (!limits().write.take(`u${user.id}`)) return fail("rate_limited", 429);
  const b = r.body, expectCount = Number(b.expectCount);
  if (!Number.isInteger(expectCount) || expectCount < 1) return fail("bad_request");
  const main = await getDb(), acc = accountsDb();
  const res = b.action === "baseline" ? await acceptEverythingWaiting(user, { note: str(b.note, 600), expectCount }, main, acc, "later")
    : b.action === "decide" && typeof b.source === "string" && typeof b.kind === "string" && typeof b.field === "string" && (b.decision === "approved" || b.decision === "rejected")
      ? await decideGroup(user, { source: b.source, kind: b.kind, field: b.field, decision: b.decision, note: str(b.note, 600), expectCount, shown: Array.isArray(b.shown) ? b.shown.filter((x): x is number => Number.isInteger(x)).slice(0, 500) : [] }, main, acc, "later")
      : null;
  if (!res) return fail("bad_request");
  if ("error" in res) return fail(res.error, status[res.error]);
  // round 248: the answer goes at once; the bookkeeping follows in a moment and the site's data is rebuilt in the background (lib/watch/decide.ts), so nobody waits
  if (res.report.changedData) noteDataChanged();
  return json({ ok: true, approved: res.report.approved, rejected: res.report.rejected, failed: res.failed, ratingsRecomputed: res.report.ratingsRecomputed, showsSoon: !!res.report.changedData });
}

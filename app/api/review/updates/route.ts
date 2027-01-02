import { getDb, noteDataChanged } from "@/lib/db";
import { accountsDb } from "@/lib/accounts/store";
import { fail, isRole, json, postBody, str, userOf } from "@/lib/accounts/api";
import { limits } from "@/lib/accounts/guard";
import { proposalCounts } from "@/lib/watch/proposals";
import { queuePage, PAGE_STEP } from "@/lib/watch/queue-page";
import { decide, MAX_BATCH, type DecideError } from "@/lib/watch/decide";
import { SOURCES } from "@/lib/watch/run";
import { heldFight } from "@/lib/watch/held";
import { recordRoom } from "@/lib/watch/gap-fill";
import { totalsSay } from "@/lib/watch/totals-say";

const status: Record<DecideError, number> = { forbidden: 403, not_found: 404, not_pending: 409, unknown_source: 409, stale: 409, gone: 409, bad_proposal: 409, note_required: 400, too_many: 400, failed: 500 };

/**
 * Round 251: a waiting "fight added" item has `held` (lib/watch/held.ts) when the fight is already on the site.
 * Changes that public sources seem to have made to data we hold, for ADMINS only: ?status=pending (default) | approved | rejected | superseded, ?group= (source|kind|group),
 * ?q= (words of the line, or an update's number), ?offset= and ?limit= (100; 0 for the counts alone). `total` and `kinds` count every match, shown or not (round 356). */
export async function GET(req: Request) {
  const user = userOf(req);
  if (!isRole(user, "admin")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  const q = new URL(req.url).searchParams, acc = accountsDb();
  const st = q.get("status") ?? "pending";
  if (!["pending", "approved", "rejected", "superseded"].includes(st)) return fail("bad_request");
  const sources = SOURCES.map((s) => ({ id: s.id, label: s.label, kind: s.kind, terms: s.terms }));
  const whole = (k: string, or: number) => { const v = q.get(k); return v === null ? or : /^\d{1,6}$/.test(v) ? Number(v) : NaN; };
  const offset = whole("offset", 0), limit = whole("limit", PAGE_STEP);
  if (Number.isNaN(offset) || Number.isNaN(limit)) return fail("bad_request");
  const { items, total, kinds } = queuePage(acc, { status: st, group: q.get("group") ?? undefined, q: str(q.get("q"), 200), offset, limit });
  // round 251 (option 1): a waiting "fight added" row whose fight is already on the site says so, and whether the site says the same
  if (st === "pending" && items.some((i) => i.kind === "fight_added")) {
    const main = await getDb(), room = recordRoom(main);
    for (const i of items) if (i.kind === "fight_added") {
      i.held = heldFight(main, i);
      // round 275 (the owner's option 5): a disputed fight says what the fighters' official totals make of its two versions
      const say = totalsSay(main, acc, { id: i.id, source: i.source, target_key: i.targetKey, evidence: i.evidence, checkedAt: i.checked ? i.checked.at ?? "" : null }, room);
      if (say) i.totals = say;
    }
  }
  return json({ items, total, kinds, counts: proposalCounts(acc), sources, max: MAX_BATCH });
}

/**
 * {ids: number[], decision: "approved" | "rejected", note}. Approving writes each change to the live data (and only an admin can); a change that no longer fits what is held
 * is refused with its own error in `results` and stays pending. Rejecting needs a note. At most 50 ids per call.
 */
export async function POST(req: Request) {
  const r = await postBody(req);
  if (r instanceof Response) return r;
  const user = userOf(req);
  if (!isRole(user, "admin")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  if (!limits().write.take(`u${user.id}`)) return fail("rate_limited", 429);
  const { ids, decision } = r.body;
  if (!Array.isArray(ids) || !ids.every((x) => Number.isInteger(x)) || (decision !== "approved" && decision !== "rejected")) return fail("bad_request");
  const res = decide(user, ids as number[], decision, str(r.body.note, 600), await getDb(), accountsDb(), MAX_BATCH, "later");
  if ("error" in res) return fail(res.error, status[res.error]);
  // round 248: the site's data is rebuilt in the background (as for another process's write), so approving never makes visitors wait; the pages show it within minutes
  if (res.changedData) noteDataChanged();
  return json({ ok: true, approved: res.approved, rejected: res.rejected, results: res.results, showsSoon: res.changedData });
}

import { getDb, noteDataChanged } from "@/lib/db";
import { accountsDb, audit } from "@/lib/accounts/store";
import { fail, isRole, json, postBody, userOf } from "@/lib/accounts/api";
import { limits } from "@/lib/accounts/guard";
import { decideInChunks, type DecideError } from "@/lib/watch/decide";
import { GAP_NOTE, gapFillIds } from "@/lib/watch/gap-fill";

const status: Record<DecideError | "group_changed" | "group_empty", number> = { forbidden: 403, not_found: 404, not_pending: 409, unknown_source: 409, stale: 409, gone: 409, bad_proposal: 409, note_required: 400, too_many: 400, failed: 500, group_changed: 409, group_empty: 409 };

/**
 * Round 273 (the owner's option 4), ADMINS only: {source, kind, field, expectCount}: approves the waiting rows of that "fight added" group that fill a gap in
 * both fighters' official records (lib/watch/gap-fill.ts), with a note saying so. `expectCount` is the number the page showed; if it has changed since (409
 * group_changed) nothing is decided, so nothing is approved unseen. The fights are added and counted as any approval adds them.
 */
export async function POST(req: Request) {
  const r = await postBody(req);
  if (r instanceof Response) return r;
  const user = userOf(req);
  if (!isRole(user, "admin")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  if (!limits().write.take(`u${user.id}`)) return fail("rate_limited", 429);
  const b = r.body, expectCount = Number(b.expectCount);
  if (typeof b.source !== "string" || typeof b.kind !== "string" || typeof b.field !== "string" || !Number.isInteger(expectCount) || expectCount < 1) return fail("bad_request");
  const main = await getDb(), acc = accountsDb(), ids = gapFillIds(main, acc, b.source, b.kind, b.field);
  if (!ids.length) return fail("group_empty", 409);
  if (ids.length !== expectCount) return fail("group_changed", 409);
  const res = await decideInChunks(user, ids, "approved", GAP_NOTE, main, acc, Math.max(ids.length, 1), undefined, "later");
  if ("error" in res) return fail(res.error, status[res.error]);
  audit(acc, user.username, "update.gap_approve", `group:${b.kind}|${b.field}`, JSON.stringify({ source: b.source, count: ids.length, approved: res.approved }));
  if (res.changedData) noteDataChanged();
  return json({ ok: true, approved: res.approved, failed: res.results.filter((x) => !x.ok).length, showsSoon: !!res.changedData });
}

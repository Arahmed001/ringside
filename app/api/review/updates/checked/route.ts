import { accountsDb } from "@/lib/accounts/store";
import { fail, isRole, json, postBody, str, userOf } from "@/lib/accounts/api";
import { limits } from "@/lib/accounts/guard";
import { markChecked, MAX_CHECKED, type CheckedError } from "@/lib/watch/checked";

const status: Record<CheckedError, number> = { forbidden: 403, note_required: 400, too_many: 400, not_pending: 409 };

/**
 * Round 250, ADMINS only: {ids, note} marks waiting proposals as checked and found unsourced (they stay waiting, in their group's checked part);
 * {ids, undo: true} unmarks them. At most 100 ids. Nothing on the site changes.
 */
export async function POST(req: Request) {
  const r = await postBody(req);
  if (r instanceof Response) return r;
  const user = userOf(req);
  if (!isRole(user, "admin")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  if (!limits().write.take(`u${user.id}`)) return fail("rate_limited", 429);
  const { ids } = r.body;
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_CHECKED || !ids.every((x) => Number.isInteger(x))) return fail("bad_request");
  const res = markChecked(user, ids as number[], r.body.undo === true ? null : str(r.body.note, 600), accountsDb());
  if (!res.ok) return fail(res.error, status[res.error]);
  return json({ ok: true, changed: res.changed });
}

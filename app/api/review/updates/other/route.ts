import { getDb, noteDataChanged } from "@/lib/db";
import { accountsDb } from "@/lib/accounts/store";
import { fail, isRole, json, postBody, userOf } from "@/lib/accounts/api";
import { limits } from "@/lib/accounts/guard";
import { approveOther, type OtherError } from "@/lib/watch/other-version";

const status: Record<OtherError, number> = { forbidden: 403, not_found: 404, not_pending: 409, unknown_source: 409, stale: 409, gone: 409, bad_proposal: 409, note_required: 400, too_many: 400, failed: 500, not_disputed: 400, no_other_version: 409, already_held: 409 };

/**
 * Round 251, ADMINS only: {id} of a waiting disputed fight: writes the OTHER article's version instead of the one the row shows, and closes the row saying so
 * (lib/watch/other-version.ts). A fight already on the site is refused (409 already_held): correct it on its page.
 */
export async function POST(req: Request) {
  const r = await postBody(req);
  if (r instanceof Response) return r;
  const user = userOf(req);
  if (!isRole(user, "admin")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  if (!limits().write.take(`u${user.id}`)) return fail("rate_limited", 429);
  const id = Number(r.body.id);
  if (!Number.isInteger(id)) return fail("bad_request");
  const res = approveOther(user, id, await getDb(), accountsDb(), "later");
  if ("error" in res) return fail(res.error, status[res.error]);
  noteDataChanged();
  return json({ ok: true, otherRow: res.otherRow, showsSoon: true });
}

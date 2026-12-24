import { getDb } from "@/lib/db";
import { accountsDb } from "@/lib/accounts/store";
import { fail, isRole, json, postBody, userOf } from "@/lib/accounts/api";
import { limits } from "@/lib/accounts/guard";
import { decideInChunks, type DecideError } from "@/lib/watch/decide";
import { HELD_NOTE, heldSameIds } from "@/lib/watch/held";

const status: Record<DecideError | "group_changed" | "group_empty", number> = { forbidden: 403, not_found: 404, not_pending: 409, unknown_source: 409, stale: 409, gone: 409, bad_proposal: 409, note_required: 400, too_many: 400, failed: 500, group_changed: 409, group_empty: 409 };

/**
 * Round 251, ADMINS only: {source, kind, field, expectCount}: rejects the waiting rows of that group whose fight is already on the site exactly as they say
 * (lib/watch/held.ts), with the note "Already held". `expectCount` is the number the page showed; if it has changed since (409 group_changed) nothing is decided.
 * Nothing on the site changes.
 */
export async function POST(req: Request) {
  const r = await postBody(req);
  if (r instanceof Response) return r;
  const user = userOf(req);
  if (!isRole(user, "admin")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  if (!limits().write.take(`u${user.id}`)) return fail("rate_limited", 429);
  const b = r.body, expectCount = Number(b.expectCount);
  if (typeof b.source !== "string" || typeof b.kind !== "string" || typeof b.field !== "string" || !Number.isInteger(expectCount) || expectCount < 1) return fail("bad_request");
  const acc = accountsDb(), ids = heldSameIds(await getDb(), acc, b.source, b.kind, b.field);
  if (!ids.length) return fail("group_empty", 409);
  if (ids.length !== expectCount) return fail("group_changed", 409);
  const res = await decideInChunks(user, ids, "rejected", HELD_NOTE, await getDb(), acc, Math.max(ids.length, 1));
  if ("error" in res) return fail(res.error, status[res.error]);
  return json({ ok: true, rejected: res.rejected });
}

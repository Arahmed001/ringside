import { accountsDb, audit } from "@/lib/accounts/store";
import { fail, isRole, json, postBody, userOf } from "@/lib/accounts/api";
import { limits } from "@/lib/accounts/guard";

/** One folded word: lower-case letters (and a space inside a two-word surname), as lib/fight-infobox.ts folds names. */
const word = (v: unknown, max = 40) => (typeof v === "string" && /^[a-z]+(?: [a-z]+)*$/.test(v) && v.length <= max ? v : null);

/**
 * Round 262 (the owner's option 1), ADMINS only: teach the fight-article readers that a summary box's first name is the fighter the site holds under another
 * ("Boxes set aside" on the Retirement rounds tab). {surname, held, box}, each folded as the check gives them. Read by the next run of the check
 * (npm run rtd:check, or the Monday nightly); nothing on the site changes at once. GET lists them, for administrators and editors.
 */
export async function POST(req: Request) {
  const r = await postBody(req);
  if (r instanceof Response) return r;
  const user = userOf(req);
  if (!isRole(user, "admin")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  if (!limits().write.take(`u${user.id}`)) return fail("rate_limited", 429);
  const surname = word(r.body.surname, 60), held = word(r.body.held), box = word(r.body.box);
  if (!surname || !held || !box || held === box) return fail("bad_request");
  const acc = accountsDb();
  const added = acc.prepare("INSERT OR IGNORE INTO first_names (surname, held, box, added_by, added_at) VALUES (?, ?, ?, ?, ?)").run(surname, held, box, user.id, new Date().toISOString()).changes > 0;
  if (added) audit(acc, user.username, "first_name.taught", surname, `${held} = ${box}`);
  return json({ ok: true, added });
}

/**
 * Lists the names taught, for administrators and editors (round 263, the owner's option 4: who taught each and when); `admin` says whether this user may
 * remove them.
 */
export async function GET(req: Request) {
  const user = userOf(req);
  if (!isRole(user, "admin", "editor")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  const names = accountsDb().prepare("SELECT f.id, f.surname, f.held, f.box, f.added_at, u.username AS added_by FROM first_names f LEFT JOIN users u ON u.id = f.added_by ORDER BY f.surname, f.held, f.box").all();
  return json({ names, admin: user.role === "admin" });
}

/**
 * Round 263 (the owner's option 1), ADMINS only: ?id= removes a name taught by mistake, audited. The next run of the check reads the box as not fitting again
 * (it shows under "Boxes set aside" once more); nothing on the site changes at once.
 */
export async function DELETE(req: Request) {
  const user = userOf(req);
  if (!isRole(user, "admin")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  const { sameOrigin } = await import("@/lib/accounts/guard");
  if (!sameOrigin(req)) return fail("forbidden", 403);
  if (!limits().write.take(`u${user.id}`)) return fail("rate_limited", 429);
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return fail("bad_request");
  const acc = accountsDb();
  const row = acc.prepare("SELECT surname, held, box FROM first_names WHERE id = ?").get(id) as { surname: string; held: string; box: string } | undefined;
  if (!row) return fail("not_found", 404);
  acc.prepare("DELETE FROM first_names WHERE id = ?").run(id);
  audit(acc, user.username, "first_name.removed", row.surname, `${row.held} = ${row.box}`);
  return json({ ok: true });
}

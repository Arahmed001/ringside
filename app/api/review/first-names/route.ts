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

export async function GET(req: Request) {
  const user = userOf(req);
  if (!isRole(user, "admin", "editor")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  return json({ names: accountsDb().prepare("SELECT surname, held, box, added_at FROM first_names ORDER BY surname, held").all() });
}

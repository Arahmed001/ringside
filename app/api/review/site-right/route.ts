import { accountsDb, audit } from "@/lib/accounts/store";
import { fail, isRole, json, postBody, userOf } from "@/lib/accounts/api";
import { limits } from "@/lib/accounts/guard";
import { SITE_RIGHT_QUESTIONS } from "@/lib/site-right";

/**
 * Round 266 (the owner's option 1), ADMINS only: {boutId, question, says, label} keeps the site's value for that row of the Retirement rounds tab; the next
 * run of the check leaves it out (it comes back if the article's words change). Audited. GET lists them (administrators and editors); DELETE ?id= undoes one.
 */
export async function POST(req: Request) {
  const r = await postBody(req);
  if (r instanceof Response) return r;
  const user = userOf(req);
  if (!isRole(user, "admin")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  if (!limits().write.take(`u${user.id}`)) return fail("rate_limited", 429);
  const b = r.body, boutId = Number(b.boutId);
  const question = typeof b.question === "string" && (SITE_RIGHT_QUESTIONS as readonly string[]).includes(b.question) ? b.question : null;
  const says = typeof b.says === "string" || typeof b.says === "number" ? String(b.says).trim().slice(0, 300) : "";
  const label = typeof b.label === "string" ? b.label.trim().slice(0, 200) : "";
  if (!Number.isInteger(boutId) || boutId <= 0 || !question || !says || !label) return fail("bad_request");
  const acc = accountsDb();
  const added = acc.prepare("INSERT OR IGNORE INTO site_right (bout_id, question, says, label, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)").run(boutId, question, says, label, user.id, new Date().toISOString()).changes > 0;
  if (added) audit(acc, user.username, "site_right.kept", `bout ${boutId}`, `${question}: the article says ${says}`);
  return json({ ok: true, added });
}

export async function GET(req: Request) {
  const user = userOf(req);
  if (!isRole(user, "admin", "editor")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  const rows = accountsDb().prepare("SELECT s.id, s.bout_id, s.question, s.says, s.label, s.added_at, u.username AS added_by FROM site_right s LEFT JOIN users u ON u.id = s.added_by ORDER BY s.added_at DESC").all();
  return json({ rows, admin: user.role === "admin" });
}

export async function DELETE(req: Request) {
  const user = userOf(req);
  if (!isRole(user, "admin")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  const { sameOrigin } = await import("@/lib/accounts/guard");
  if (!sameOrigin(req)) return fail("forbidden", 403);
  if (!limits().write.take(`u${user.id}`)) return fail("rate_limited", 429);
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return fail("bad_request");
  const acc = accountsDb();
  const row = acc.prepare("SELECT bout_id, question, says FROM site_right WHERE id = ?").get(id) as { bout_id: number; question: string; says: string } | undefined;
  if (!row) return fail("not_found", 404);
  acc.prepare("DELETE FROM site_right WHERE id = ?").run(id);
  audit(acc, user.username, "site_right.undone", `bout ${row.bout_id}`, `${row.question}: the article says ${row.says}`);
  return json({ ok: true });
}

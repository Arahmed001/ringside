import { getDb } from "@/lib/db";
import { accountsDb } from "@/lib/accounts/store";
import { adminCorrectBout, type AdminFightError } from "@/lib/accounts/corrections";
import { fail, isRole, json, postBody, str, userOf } from "@/lib/accounts/api";
import { limits } from "@/lib/accounts/guard";
import { queueCleanup } from "@/lib/watch/decide";

const status: Record<AdminFightError, number> = { forbidden: 403, target_unknown: 404, bout_not_finished: 409, value_invalid: 400, method_mismatch: 400, no_change: 409, url_invalid: 400, quote_short: 400, quote_long: 400, note_short: 400, note_long: 400 };

/**
 * Round 249, ADMINS only: correct a fight already on the site from a source. {boutId, result?: red|blue|draw|nc, method?, endRound?, rounds?, sourceUrl, quote, reason};
 * round 257 adds title?, venue?, city?, country? and scores? ("115-113, 116-112, 114-114", red's first); round 269 division? (one of DIVISION_NAMES).
 * Each changed field becomes an accepted correction (lib/accounts/corrections.ts, adminCorrectBout). The answer comes at once; the correction is written to the
 * fight, the ratings worked out again and the site's data rebuilt in the background a moment later (round 248), so `showsSoon`.
 */
export async function POST(req: Request) {
  const r = await postBody(req);
  if (r instanceof Response) return r;
  const user = userOf(req);
  if (!isRole(user, "admin")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  if (!limits().write.take(`u${user.id}`)) return fail("rate_limited", 429);
  const b = r.body, main = await getDb(), acc = accountsDb();
  const id = Number(b.boutId);
  if (!Number.isInteger(id)) return fail("bad_request");
  const ext = (main.prepare("SELECT external_id e FROM bouts WHERE id = ?").get(id) as { e: string } | undefined)?.e;
  if (!ext) return fail("target_unknown", 404);
  const opt = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).slice(0, 10) : undefined);
  // round 257 (options 1-3): titles, venue, city, country and the judges' scores; a field left out is not changed, "" clears it
  const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : undefined);
  const res = adminCorrectBout(user, { boutExt: ext, result: opt(b.result), method: opt(b.method), endRound: opt(b.endRound), rounds: opt(b.rounds),
    title: text(b.title), venue: text(b.venue), city: text(b.city), country: text(b.country), scores: text(b.scores), division: text(b.division),
    sourceUrl: str(b.sourceUrl, 600), quote: str(b.quote, 400), reason: str(b.reason, 700) }, main, acc);
  if (!res.ok) return fail(res.error, status[res.error]);
  // a title, place or scores change no result: the ratings need working out again only when a result field changed
  queueCleanup(main, acc, res.fields.some((f) => f === "result" || f === "method" || f === "end_round" || f === "rounds" || f === "weight_class"));
  return json({ ok: true, fields: res.fields, showsSoon: true });
}

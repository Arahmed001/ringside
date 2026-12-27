import { fail, isRole, json, userOf } from "@/lib/accounts/api";
import { getDb } from "@/lib/db";
import { twiceReport } from "@/lib/bouts-twice";
import { cachedRecord } from "@/lib/wiki-record";

/** Round 281 (the owner's option 2): the held fights that look like the same fight twice, with Wikipedia's word (page cache only), the copy to keep and
 *  the drafted correction, for administrators and editors (GET only; nothing is changed). */
export async function GET(req: Request) {
  const user = userOf(req);
  if (!isRole(user, "admin", "editor")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  const main = await getDb();
  return json(twiceReport(main, (id) => cachedRecord(main, id), `owner, ${new Date().toISOString().slice(0, 10)}`));
}

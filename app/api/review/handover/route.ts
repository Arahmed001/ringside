import { fail, isRole, json, userOf } from "@/lib/accounts/api";
import { accountsPath } from "@/lib/accounts/store";
import { handoverPath, loadHandovers } from "@/lib/watch/handover";

/** Round 253 (the owner's option 1): the Wikipedia fights handed over to the vendor's copies, newest first, for administrators and editors (GET only). */
export async function GET(req: Request) {
  const user = userOf(req);
  if (!isRole(user, "admin", "editor")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  return json({ items: loadHandovers(handoverPath(accountsPath())) });
}

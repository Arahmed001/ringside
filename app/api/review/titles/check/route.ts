import { fail, isRole, json, userOf } from "@/lib/accounts/api";
import { accountsPath } from "@/lib/accounts/store";
import { checkPath, loadReport } from "@/lib/titles/bodies-check";

/** Round 247: the last champions check (npm run champions:check), for administrators and editors (GET only). */
export async function GET(req: Request) {
  const user = userOf(req);
  if (!isRole(user, "admin", "editor")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  return json({ report: loadReport(checkPath(accountsPath())) });
}

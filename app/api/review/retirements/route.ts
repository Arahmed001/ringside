import { fail, isRole, json, userOf } from "@/lib/accounts/api";
import { accountsPath } from "@/lib/accounts/store";
import { loadRtdReport, loadRtdRun, rtdCheckPath, rtdRunPath } from "@/lib/rtd-check";
import { loadStopReport, stoppagePath } from "@/lib/stoppage-check";

/** Round 252 (the owner's option 2): the last retirement-round check (npm run rtd:check, or the Monday nightly), for administrators and editors (GET only). */
export async function GET(req: Request) {
  const user = userOf(req);
  if (!isRole(user, "admin", "editor")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  return json({ report: loadRtdReport(rtdCheckPath(accountsPath())), stoppage: loadStopReport(stoppagePath(accountsPath())), run: loadRtdRun(rtdRunPath(accountsPath())) }); // round 253: KO or TKO too; round 261: the last run as it went
}

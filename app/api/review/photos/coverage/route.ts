import { fail, isRole, json, userOf } from "@/lib/accounts/api";
import { getWorld } from "@/lib/world";
import { photoCoverage } from "@/lib/photo-coverage";

/** Round 244: picture coverage of the rankings, for administrators and editors (GET only). */
export async function GET(req: Request) {
  const user = userOf(req);
  if (!isRole(user, "admin", "editor")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  const top = Math.min(50, Math.max(5, Number(new URL(req.url).searchParams.get("top")) || 25));
  return json(photoCoverage(await getWorld(), top));
}

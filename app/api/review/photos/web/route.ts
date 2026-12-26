import { getDb, noteDataChanged } from "@/lib/db";
import { accountsDb } from "@/lib/accounts/store";
import { fail, isRole, json, postBody, userOf } from "@/lib/accounts/api";
import { limits } from "@/lib/accounts/guard";
import { listRemovedPhotos, listWebPhotos, removeWebPhotos, restoreWebPhotos } from "@/lib/photos/review";

const SLUG = /^[a-z0-9][a-z0-9-]{0,120}$/;

/**
 * Round 274 (the owner's option 1): the web pictures (promoters', sanctioning bodies', news stories' and Commons categories'), as `npm run photos:list` lists
 * them, for the page /review/photos/web: ADMINS only. `photos` are on fighters now, those with something against them first; `removed` can be put back.
 */
export async function GET(req: Request) {
  const user = userOf(req);
  if (!isRole(user, "admin")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  const main = await getDb(), acc = accountsDb();
  return json({ photos: listWebPhotos(main, acc), removed: listRemovedPhotos(main, acc) });
}

/**
 * {action: "remove" | "restore", slug}: takes one fighter's web picture off (the approval marked rejected, so a reload does not put it back and it is never
 * proposed again) or puts a removed one back, as photos:list --remove / --restore do; written in the audit log under the administrator's name. The pages
 * show it within a few minutes (the site's data rebuilds in the background).
 */
export async function POST(req: Request) {
  const r = await postBody(req);
  if (r instanceof Response) return r;
  const user = userOf(req);
  if (!isRole(user, "admin")) return fail(user ? "forbidden" : "unauthorized", user ? 403 : 401);
  if (!limits().write.take(`u${user.id}`)) return fail("rate_limited", 429);
  const b = r.body;
  if ((b.action !== "remove" && b.action !== "restore") || typeof b.slug !== "string" || !SLUG.test(b.slug)) return fail("bad_request");
  const main = await getDb(), acc = accountsDb();
  if (b.action === "remove") {
    const res = removeWebPhotos(main, acc, [b.slug], { by: "/review/photos/web", actor: user.username });
    if (!res.removed.length) return fail("not_found", 404);
    noteDataChanged();
    return json({ ok: true, removed: b.slug, showsSoon: true });
  }
  const res = restoreWebPhotos(main, acc, [b.slug], { by: "/review/photos/web", actor: user.username });
  if (res.restored.length) { noteDataChanged(); return json({ ok: true, restored: b.slug, showsSoon: true }); }
  return fail(res.hasPhoto.length ? "has_photo" : res.fileGone.length ? "file_gone" : "not_found", res.notRemoved.length ? 404 : 409);
}

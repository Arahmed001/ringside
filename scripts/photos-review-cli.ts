/**
 * What photos:list and photos:news do with their arguments (round 272), kept apart from the two entry points so the tests can run it on their own databases.
 * Returns the exit code; prints what it did, or why it did nothing.
 */
import type { DatabaseSync } from "node:sqlite";
import { listRemovedPhotos, listWebPhotos, removeWebPhotos, restoreWebPhotos, WEB_KINDS, type WebKind } from "../lib/photos/review";

export interface ReviewOpts { command: "photos:list" | "photos:news"; accounts?: DatabaseSync | null; print?: (s: string) => void; fail?: (s: string) => void; dir?: string }

const slugsOf = (v: string) => v.split(",").map((s) => s.trim().replace(/^.*\/boxers\//, "").replace(/[/?#].*$/, "")).filter(Boolean);

export async function runPhotoReview(main: DatabaseSync, file: string, argv: string[], o: ReviewOpts): Promise<number> {
  const print = o.print ?? console.log, fail = o.fail ?? console.error;
  const arg = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] ?? "" : null; };
  const has = (name: string) => argv.includes(name);
  const acc = o.accounts !== undefined ? o.accounts : (await import("../lib/accounts/store")).accountsDb();
  const news = o.command === "photos:news";
  let kind: WebKind | undefined = news ? "news" : undefined;
  const src = arg("--source");
  if (src !== null) {
    if (news) { fail("photos:news lists news pictures only; use photos:list --source for the others. Nothing was changed."); return 1; }
    if (!(WEB_KINDS as string[]).includes(src)) { fail(`--source is one of ${WEB_KINDS.join(", ")}. Nothing was changed.`); return 1; }
    kind = src as WebKind;
  }
  const remove = arg("--remove"), except = news ? arg("--remove-all-except") : null, restore = arg("--restore");
  const actions = [remove, except, restore].filter((x) => x !== null).length + (has("--removed") ? 1 : 0);
  if (actions > 1) { fail("Give one of --remove, --remove-all-except, --restore or --removed at a time. Nothing was changed."); return 1; }
  const what = news ? "news" : kind ? `${kind === "body" ? "sanctioning body" : kind}` : "web";
  const page = (slug: string) => `https://ringsidedb.app/boxers/${slug}`;

  if (has("--removed")) {
    if (!acc) { fail("The accounts database is needed to find removed pictures. Nothing was changed."); return 1; }
    const list = listRemovedPhotos(main, acc, { kind, dir: o.dir });
    print(`${o.command}  ${file}\n  ${list.length} ${what} picture(s) removed by photos:list or photos:news.\n`);
    list.forEach((r, i) => print(`${String(i + 1).padStart(3)}. ${r.name}  ${page(r.slug)}  (${r.kind}, removed ${r.removedAt?.slice(0, 10) ?? "?"})${r.hasPhotoNow ? "  has another photo now" : !r.fileThere ? "  picture file gone" : ""}`));
    if (list.length) print(`\nTo put some back: npm run ${o.command} -- --restore <slug>,<slug>`);
    return 0;
  }
  if (restore !== null) {
    if (!acc) { fail("The accounts database is needed to put pictures back. Nothing was changed."); return 1; }
    const target = slugsOf(restore);
    if (!target.length) { fail("Name the fighters to put back: --restore <slug>,<slug> (see --removed). Nothing was changed."); return 1; }
    const r = restoreWebPhotos(main, acc, target, { by: o.command, dir: o.dir });
    print(`${o.command}  ${file}\n  put back ${r.restored.length}: ${r.restored.join(", ") || "none"}`
      + (r.notRemoved.length ? `\n  not removed by photos:list or photos:news: ${r.notRemoved.join(", ")}` : "")
      + (r.hasPhoto.length ? `\n  left alone (another photo now): ${r.hasPhoto.join(", ")}` : "")
      + (r.fileGone.length ? `\n  left alone (the picture file is gone): ${r.fileGone.join(", ")}` : ""));
    return 0;
  }

  const list = listWebPhotos(main, acc, { kind });
  if (remove === null && except === null) {
    const shown = has("--warnings") ? list.filter((p) => p.warnings.length) : list;
    const flagged = list.filter((p) => p.warnings.length).length;
    print(`${o.command}  ${file}\n  ${list.length} fighter(s) with a ${what} picture${news ? "" : `, ${flagged} with something against it (listed first)`}. Look at each page; the picture should show that fighter.\n`);
    shown.forEach((p, i) => {
      print(`${String(i + 1).padStart(3)}. ${p.name}  ${page(p.slug)}\n     ${p.outlet}${p.headline ? `: ${p.headline}` : ""}  (${p.kind})\n     ${p.pageUrl}`);
      if (!news) for (const w of p.warnings) print(`     ! ${w}`);
    });
    if (shown.length) print(`\nTo remove some: npm run ${o.command} -- --remove <slug>,<slug>${news ? `\nTo keep some and remove the rest: npm run ${o.command} -- --remove-all-except <slug>,<slug>` : ""}\nRemoved by mistake: npm run ${o.command} -- --removed, then --restore <slug>`);
    return 0;
  }
  const keep = new Set(except !== null ? slugsOf(except) : []);
  // round 272: "--remove-all-except" with no names took off the 19 the owner meant to keep (2026-12-26); removing every one is now said in full, as --remove
  if (except !== null && !keep.size) { fail(`Name the fighters to keep: --remove-all-except <slug>,<slug>. To remove all ${list.length}, name them with --remove. Nothing was changed.`); return 1; }
  const unknownKeep = [...keep].filter((s) => !list.some((p) => p.slug === s));
  if (unknownKeep.length) { fail(`Not on the list (no ${what} picture): ${unknownKeep.join(", ")}. Nothing was changed.`); return 1; }
  const target = remove !== null ? slugsOf(remove) : list.map((p) => p.slug).filter((s) => !keep.has(s));
  if (!target.length) { print("Nothing to remove."); return 0; }
  const r = removeWebPhotos(main, acc, target, { kind, by: o.command });
  print(`${o.command}  ${file}\n  removed ${r.removed.length}: ${r.removed.join(", ") || "none"}`
    + (r.notListed.length ? `\n  left alone (no ${what} picture): ${r.notListed.join(", ")}` : "")
    + (keep.size ? `\n  kept ${keep.size}: ${[...keep].join(", ")}` : "")
    + (r.removed.length ? `\n  Removed by mistake? npm run ${o.command} -- --restore <slug>` : ""));
  return 0;
}

/**
 * npm run photos:news                                   list every fighter whose photo came from a news story's picture (changes nothing)
 * npm run photos:news -- --remove slug,slug             take those fighters' news pictures off (they go back to no photo)
 * npm run photos:news -- --remove-all-except slug,slug  take every news picture off except those named
 *
 * Round 271: a news story's picture shows whoever the story is about (Liam Paro's page showed the picture from a story about Bill Haney). Removing marks
 * the approved proposal rejected, so a reload does not put the picture back. Options: --database FILE (default DATABASE_PATH).
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? "" : null; };
const slugs = (v: string) => v.split(",").map((s) => s.trim().replace(/^.*\/boxers\//, "")).filter(Boolean);

async function main() {
  const file = path.resolve(arg("--database") ?? process.env.DATABASE_PATH ?? path.join(os.homedir(), "ringside-real", "real.db"));
  if (!fs.existsSync(file)) { console.error(`${file} does not exist. Nothing was changed.`); process.exit(1); }
  process.env.DATABASE_PATH = file;
  const { listNewsPhotos, removeNewsPhotos } = await import("../lib/photos/news-review");
  const main = new DatabaseSync(file);
  try {
    const list = listNewsPhotos(main);
    const remove = arg("--remove"), except = arg("--remove-all-except");
    if (remove === null && except === null) {
      console.log(`photos:news  ${file}\n  ${list.length} fighter(s) with a photo from a news story's picture. Look at each page; the picture should show that fighter.\n`);
      list.forEach((p, i) => console.log(`${String(i + 1).padStart(3)}. ${p.name}  https://ringsidedb.app/boxers/${p.slug}\n     ${p.outlet}: ${p.headline ?? "(headline not kept)"}\n     ${p.pageUrl}`));
      if (list.length) console.log(`\nTo remove some: npm run photos:news -- --remove <slug>,<slug>\nTo keep some and remove the rest: npm run photos:news -- --remove-all-except <slug>,<slug>`);
      return;
    }
    if (remove !== null && except !== null) { console.error("Give --remove or --remove-all-except, not both. Nothing was changed."); process.exit(1); }
    const keep = new Set(except !== null ? slugs(except) : []);
    const unknownKeep = [...keep].filter((s) => !list.some((p) => p.slug === s));
    if (unknownKeep.length) { console.error(`Not on the list (no news picture): ${unknownKeep.join(", ")}. Nothing was changed.`); process.exit(1); }
    const target = remove !== null ? slugs(remove) : list.map((p) => p.slug).filter((s) => !keep.has(s));
    if (!target.length) { console.log("Nothing to remove."); return; }
    const { accountsDb } = await import("../lib/accounts/store");
    const r = removeNewsPhotos(main, accountsDb(), target);
    console.log(`photos:news  ${file}\n  removed ${r.removed.length}: ${r.removed.join(", ") || "none"}${r.notNews.length ? `\n  left alone (no news picture): ${r.notNews.join(", ")}` : ""}${keep.size ? `\n  kept ${keep.size}: ${[...keep].join(", ")}` : ""}`);
  } finally { main.close(); }
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); });

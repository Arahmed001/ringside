/**
 * npm run photos:list                                  every fighter whose photo came from the web, those with something against them first (changes nothing)
 * npm run photos:list -- --source promoter|body|news   one source only
 * npm run photos:list -- --warnings                    only those with something against them
 * npm run photos:list -- --remove slug,slug            take those fighters' web pictures off (they go back to no photo)
 * npm run photos:list -- --removed                     the pictures taken off by photos:list or photos:news, which can be put back
 * npm run photos:list -- --restore slug,slug           put removed pictures back
 *
 * Round 272 (options 2 and 3): the promoters' and sanctioning bodies' pictures go on without review (the owner's choice, 2026-12-22), so this is the way to look
 * them over, as photos:news was for news pictures. Removing marks the approval rejected, so a reload does not put the picture back; restoring undoes that.
 * Options: --database FILE (default DATABASE_PATH).
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { runPhotoReview } from "./photos-review-cli";

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? "" : null; };

async function main() {
  const file = path.resolve(arg("--database") ?? process.env.DATABASE_PATH ?? path.join(os.homedir(), "ringside-real", "real.db"));
  if (!fs.existsSync(file)) { console.error(`${file} does not exist. Nothing was changed.`); process.exit(1); }
  process.env.DATABASE_PATH = file;
  const db = new DatabaseSync(file);
  try { process.exitCode = await runPhotoReview(db, file, process.argv.slice(2), { command: "photos:list" }); } finally { db.close(); }
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); });

/**
 * npm run photos:news                                   list every fighter whose photo came from a news story's picture (changes nothing)
 * npm run photos:news -- --remove slug,slug             take those fighters' news pictures off (they go back to no photo)
 * npm run photos:news -- --remove-all-except slug,slug  take every news picture off except those named (round 272: names are needed)
 * npm run photos:news -- --removed                      the news pictures taken off, which can be put back (round 272)
 * npm run photos:news -- --restore slug,slug            put removed news pictures back (round 272)
 *
 * Round 271: a news story's picture shows whoever the story is about (Liam Paro's page showed the picture from a story about Bill Haney). Removing marks
 * the approved proposal rejected, so a reload does not put the picture back. Round 272: the same code as photos:list (scripts/photos-review-cli.ts), news only.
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
  try { process.exitCode = await runPhotoReview(db, file, process.argv.slice(2), { command: "photos:news" }); } finally { db.close(); }
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); });

/**
 * npm run bouts:twice                held fights that look like the same fight twice, across the whole site, newest first (reads only)
 * npm run bouts:twice -- --limit 50  at most this many (default 100)
 *
 * Round 278 (the owner's option 5). A pair: one fighter, two fights at most three days apart with the same outcome, against the same opponent or two
 * opponents whose names share a word (lib/bouts-twice.ts). Each copy adds a result that never happened; removing it is a correction, made by hand.
 * Options: --database FILE (default DATABASE_PATH).
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { heldTwice, twiceLine } from "../lib/bouts-twice";

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? "" : null; };

function main() {
  const file = path.resolve(arg("--database") ?? process.env.DATABASE_PATH ?? path.join(os.homedir(), "ringside-real", "real.db"));
  if (!fs.existsSync(file)) { console.error(`${file} does not exist.`); process.exit(1); }
  const limit = Number(arg("--limit") ?? 100);
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000) { console.error("--limit takes a number from 1 to 5000."); process.exit(1); }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const pairs = heldTwice(db);
    const same = pairs.filter((p) => p.sameOpponent).length;
    console.log(`bouts:twice  (reads only: nothing is changed)\n\n${pairs.length} pair(s) of held fights look like the same fight twice (${same} against the same opponent, ${pairs.length - same} against two opponent profiles).${pairs.length > limit ? ` The newest ${limit}:` : ""}\n`);
    for (const p of pairs.slice(0, limit)) console.log(`  ${twiceLine(p)}`);
    if (pairs.length) console.log("\nCheck each against the fighter's record (Wikipedia or the vendor's page) before correcting: fighters did box twice in three days, mostly before the 1950s.");
  } finally { db.close(); }
}
if (require.main === module) main();

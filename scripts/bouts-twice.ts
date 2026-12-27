/**
 * npm run bouts:twice                held fights that look like the same fight twice, across the whole site, newest first (reads only)
 * npm run bouts:twice -- --limit 50  at most this many (default 100)
 * npm run bouts:twice -- --draft     also print each pair as a data/corrections/fights.json entry (drop/keep), for the owner to approve and commit
 *
 * Round 279: under each pair, what the fighter's Wikipedia record says of each copy (from the page cache: nothing is fetched) and which copy to keep.
 *
 * Round 278 (the owner's option 5). A pair: one fighter, two fights at most three days apart with the same outcome, against the same opponent or two
 * opponents whose names share a word (lib/bouts-twice.ts). Each copy adds a result that never happened; removing it is a correction, made by hand.
 * Options: --database FILE (default DATABASE_PATH).
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { adviseTwice, draftEntry, heldTwice, twiceLine } from "../lib/bouts-twice";
import { cachedRecord } from "../lib/wiki-record";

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
    const drafts: object[] = [];
    const today = new Date().toISOString().slice(0, 10);
    for (const p of pairs.slice(0, limit)) {
      const adv = adviseTwice(db, p, cachedRecord(db, p.fighterId));
      console.log(`  ${twiceLine(p)}`);
      if (adv.wiki.a !== null) console.log(`      Wikipedia: v ${p.a.opponent}: ${adv.wiki.a}; v ${p.b.opponent}: ${adv.wiki.b}`);
      console.log(`      ${adv.keep ? `keep the copy v ${adv.keep === "a" ? p.a.opponent : p.b.opponent} (/bouts/${adv.keep === "a" ? p.a.bout : p.b.bout}): ${adv.why}` : adv.why}`);
      if (adv.dateNote) console.log(`      ${adv.dateNote}`);
      const d = draftEntry(p, adv, `owner, ${today}`);
      if (d) drafts.push(d);
    }
    if (process.argv.includes("--draft")) {
      console.log(`\n${drafts.length} draft entr${drafts.length === 1 ? "y" : "ies"} for data/corrections/fights.json (nothing is written; an entry goes in only on the owner's word, and "decided" says who and when):\n`);
      console.log(JSON.stringify(drafts, null, 1));
    }
    if (pairs.length) console.log("\nCheck each against the fighter's record (Wikipedia or the vendor's page) before correcting: fighters did box twice in three days, mostly before the 1950s.");
  } finally { db.close(); }
}
if (require.main === module) main();

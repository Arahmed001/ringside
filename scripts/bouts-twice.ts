/**
 * npm run bouts:twice                held fights that look like the same fight twice, across the whole site, newest first (reads the database only)
 * npm run bouts:twice -- --limit 50  at most this many (default 100)
 * npm run bouts:twice -- --draft     also print each pair as a data/corrections/fights.json entry (drop/keep), for the owner to approve and commit
 * npm run bouts:twice -- --fetch     first fetch the Wikipedia page of each fighter in a pair who has none cached (round 281; polite, one at a time)
 *
 * Round 278 (the owner's option 5). A pair: one fighter, two fights at most three days apart with the same outcome, against the same opponent or two
 * opponents whose names share a word (lib/bouts-twice.ts). Each copy adds a result that never happened; removing it is a correction, made by hand.
 * Round 279: under each pair, what the fighter's Wikipedia record says of each copy (from the page cache) and which copy to keep. Round 281: opponent
 * profiles that stand in for each other across fighters. Options: --database FILE (default DATABASE_PATH).
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { heldTwice, twiceLine, twiceReport } from "../lib/bouts-twice";
import { cachedRecord, fetchRecord } from "../lib/wiki-record";

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? "" : null; };

async function main() {
  const file = path.resolve(arg("--database") ?? process.env.DATABASE_PATH ?? path.join(os.homedir(), "ringside-real", "real.db"));
  if (!fs.existsSync(file)) { console.error(`${file} does not exist.`); process.exit(1); }
  const limit = Number(arg("--limit") ?? 100);
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000) { console.error("--limit takes a number from 1 to 5000."); process.exit(1); }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (process.argv.includes("--fetch")) {
      const ids = [...new Set(heldTwice(db).slice(0, limit).map((p) => p.fighterId))].filter((id) => !cachedRecord(db, id));
      console.log(`Fetching Wikipedia for ${ids.length} fighter(s) with no cached page (one at a time)...`);
      let found = 0;
      for (const id of ids) if (await fetchRecord(db, id, { log: (m) => console.log(`  ${m}`) })) found++;
      console.log(`  ${found} of them have a record table on Wikipedia.\n`);
    }
    const today = new Date().toISOString().slice(0, 10);
    const { items, standIns } = twiceReport(db, (id) => cachedRecord(db, id), `owner, ${today}`);
    const same = items.filter((x) => x.pair.sameOpponent).length;
    console.log(`bouts:twice  (reads only: nothing is changed)\n\n${items.length} pair(s) of held fights look like the same fight twice (${same} against the same opponent, ${items.length - same} against two opponent profiles).${items.length > limit ? ` The newest ${limit}:` : ""}\n`);
    for (const { pair: p, advice: adv } of items.slice(0, limit)) {
      console.log(`  ${twiceLine(p)}`);
      if (adv.wiki.a !== null) console.log(`      Wikipedia: v ${p.a.opponent}: ${adv.wiki.a}; v ${p.b.opponent}: ${adv.wiki.b}`);
      console.log(`      ${adv.keep ? `keep the copy v ${adv.keep === "a" ? p.a.opponent : p.b.opponent} (/bouts/${adv.keep === "a" ? p.a.bout : p.b.bout}): ${adv.why}` : adv.why}`);
      if (adv.dateNote) console.log(`      ${adv.dateNote}`);
    }
    if (standIns.length) {
      console.log(`\n${standIns.length} pair(s) of opponent profiles turn up together for more than one fighter: one is likely credited with the other's fights.`);
      for (const s of standIns) console.log(`  ${s.a} / ${s.b}, for ${s.fighters.join(", ")}: ${s.standIn ? `${s.standIn} looks like the stand-in (${s.why})` : s.why}`);
    }
    if (process.argv.includes("--draft")) {
      const drafts = items.slice(0, limit).map((x) => x.draft).filter((d): d is NonNullable<typeof d> => !!d);
      console.log(`\n${drafts.length} draft entr${drafts.length === 1 ? "y" : "ies"} for data/corrections/fights.json (nothing is written; an entry goes in only on the owner's word, and "decided" says who and when):\n`);
      console.log(JSON.stringify(drafts, null, 1));
    }
    if (items.length) console.log("\nCheck each against the fighter's record (Wikipedia or the vendor's page) before correcting: fighters did box twice in three days, mostly before the 1950s.");
  } finally { db.close(); }
}
if (require.main === module) main().catch((e) => { console.error((e as Error).message); process.exit(1); });

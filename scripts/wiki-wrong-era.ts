/**
 * npm run wiki:wrong-era            fights added from Wikipedia onto a held namesake who boxed 15 years or more away from them (reads only)
 * npm run wiki:wrong-era -- --draft also print the drafted corrections: a copy to drop (fights.json) where the right person already holds the fight,
 *                                   a split into the right person's profile where the site holds them, else a split to a profile of their own
 *
 * Round 282 (the owner's options 2-3). Nothing is written; an entry goes in only on the owner's word. Options: --database FILE (default DATABASE_PATH).
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { wrongEraDrafts, wrongEraFights } from "../lib/wrong-era";

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? "" : null; };

function main() {
  const file = path.resolve(arg("--database") ?? process.env.DATABASE_PATH ?? path.join(os.homedir(), "ringside-real", "real.db"));
  if (!fs.existsSync(file)) { console.error(`${file} does not exist.`); process.exit(1); }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const list = wrongEraFights(db);
    const people = new Set(list.map((w) => w.namesake.ext)).size;
    console.log(`wiki:wrong-era  (reads only: nothing is changed)\n\n${list.length} fight(s) added from Wikipedia sit on ${people} namesake(s) who boxed 15 years or more away: ${list.filter((w) => w.copyOf).length} already held on the right person, ${list.filter((w) => w.right && !w.copyOf).length} with the right person's profile held, ${list.filter((w) => !w.right).length} with none.\n`);
    let cur = "";
    for (const w of list) {
      if (w.namesake.ext !== cur) { cur = w.namesake.ext; console.log(`${w.namesake.name}${w.namesake.slug ? `  /boxers/${w.namesake.slug}` : ""}  (boxed ${w.namesake.boxed.replace(/^in /, "")})`); }
      console.log(`   ${w.bout.date} v ${w.bout.other} (/bouts/${w.bout.id}): ${w.copyOf ? `a copy: ${w.right!.name} holds it (/bouts/${w.copyOf.id})` : w.right ? `${w.right.name}'s (/boxers/${w.right.slug ?? w.right.ext})` : "no other held fighter of the name boxed then"}`);
    }
    if (process.argv.includes("--draft")) {
      const d = wrongEraDrafts(list, `owner, ${new Date().toISOString().slice(0, 10)}`);
      console.log(`\n${d.fights.length} draft entr${d.fights.length === 1 ? "y" : "ies"} for data/corrections/fights.json and ${d.fighters.length} for data/corrections/fighters.json (nothing is written; an entry goes in only on the owner's word):\n`);
      console.log(JSON.stringify(d, null, 1));
    }
  } finally { db.close(); }
}
if (require.main === module) main();

/**
 * npm run wiki:wrong-era                      fights added from Wikipedia onto a held namesake of another era: the totals, then one line per group
 * npm run wiki:wrong-era -- --list            also every fight, one line each
 * npm run wiki:wrong-era -- --draft FILE      write the drafted corrections to FILE (JSON) instead of the screen, and say where
 * npm run wiki:wrong-era -- --re-offered      the fights round 282's era check refused that round 283's rule lets through (from the cached pages)
 *
 * Rounds 282-283 (the owner's options). Reads only: nothing in the database or the correction files is changed; an entry goes in only on the
 * owner's word. Options: --database FILE (default DATABASE_PATH), --cache-dir DIR (the Wikipedia page cache, for --re-offered).
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { wrongEraDrafts, wrongEraFights } from "../lib/wrong-era";
import { reOffered } from "../lib/wrong-era-reoffer";
import { wikiCacheDir } from "../lib/wiki-record";

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? "" : null; };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function main() {
  const file = path.resolve(arg("--database") ?? process.env.DATABASE_PATH ?? path.join(os.homedir(), "ringside-real", "real.db"));
  if (!fs.existsSync(file)) { console.error(`${file} does not exist.`); process.exit(1); }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (process.argv.includes("--re-offered")) {
      const r = reOffered(db, arg("--cache-dir") ? path.resolve(arg("--cache-dir")!) : wikiCacheDir());
      console.log(`wiki:wrong-era --re-offered  (reads only)\n\n${plural(r.length, "fight")} in the cached Wikipedia records were refused by round 282's era check and pass round 283's: the held fighter's official total leaves ten or more fights the site does not hold, room for an earlier career. The next history run proposes them through the approval queue.\n`);
      for (const x of r) console.log(`  ${x.date} ${x.holder} v ${x.opponent}${x.opponentSlug ? ` (/boxers/${x.opponentSlug})` : ""}: held ${x.boxed}, ${x.held} held of an official ${x.official}`);
      return;
    }
    const list = wrongEraFights(db);
    const d = wrongEraDrafts(list, `owner, ${new Date().toISOString().slice(0, 10)}`, db);
    const people = new Set(list.map((w) => w.namesake.ext)).size;
    const notDrafted = d.groups.filter((g) => !g.draft);
    console.log(`wiki:wrong-era  (reads only: nothing is changed)\n\n${plural(list.length, "fight")} added from Wikipedia sit on ${plural(people, "namesake")} of another era (far in time, and fewer than ten official fights unheld, or no official total).`);
    console.log(`  ${plural(d.fights.length, "copy", "copies")} of a fight the right person already holds (drop/keep)`);
    console.log(`  ${plural(d.groups.filter((g) => g.draft?.splitInto).length, "group")} to move to a profile the site holds`);
    console.log(`  ${plural(d.groups.filter((g) => g.draft?.newId && g.draft.wikidata).length, "group")} to a new profile with its Wikidata identity`);
    console.log(`  ${plural(d.groups.filter((g) => g.draft?.newId && !g.draft.wikidata).length, "group")} to a new profile by name only`);
    console.log(`  ${plural(notDrafted.length, "group")} not drafted (likely the same person)\n`);
    for (const g of d.groups) {
      const n = g.namesake, f = g.fights;
      const years = f[0].bout.date.slice(0, 4) === f.at(-1)!.bout.date.slice(0, 4) ? f[0].bout.date.slice(0, 4) : `${f[0].bout.date.slice(0, 4)}-${f.at(-1)!.bout.date.slice(0, 4)}`;
      console.log(`${n.name}${n.slug ? ` (/boxers/${n.slug})` : ""}, held ${n.boxed.replace(/^in /, "")}, ${n.official === null ? "no official total" : `${n.held} held of ${n.official}`}: ${plural(f.length, "fight")} ${years} -> ${g.to}`);
      if (process.argv.includes("--list")) for (const w of f) console.log(`     ${w.bout.date} v ${w.bout.other} (/bouts/${w.bout.id})`);
    }
    const out = arg("--draft");
    if (out !== null) {
      if (!out) { console.error("\n--draft needs a file name, for example --draft /tmp/wrong-era.json"); process.exit(1); }
      const target = path.resolve(out);
      fs.writeFileSync(target, `${JSON.stringify({ fights: d.fights, fighters: d.fighters }, null, 1)}\n`);
      console.log(`\n${plural(d.fights.length, "draft entry", "draft entries")} for data/corrections/fights.json and ${d.fighters.length} for data/corrections/fighters.json written to ${target} (nothing is applied; an entry goes in only on the owner's word).`);
    }
  } finally { db.close(); }
}
if (require.main === module) main();

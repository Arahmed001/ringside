/**
 * npm run fighters:sex [-- --database PATH]   read-only: fights held between a man and a woman (round 322).
 * The supplier leaves the sex out for some women, and the importer then says male. A decision goes in data/corrections/fighters.json as `female`;
 * round 323: a woman who may be a man goes there as `sexUnclear`, and her fights are listed last. Those who boxed only women are set to female by a rule.
 */
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { femaleId, loadFighterCorrections, mixedFights } from "../lib/fighter-merge";

const at = process.argv.indexOf("--database");
const file = ((at > 0 ? process.argv[at + 1] : undefined) ?? process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "ringside.db")).replace(/^~(?=\/)/, os.homedir());
const db = new DatabaseSync(file, { readOnly: true });
const unclear = new Set(loadFighterCorrections().flatMap((c) => c.sexUnclear ?? []).map(femaleId));
const all = mixedFights(db), left = all.filter((f) => unclear.has(f.womanExt)), open = all.filter((f) => !unclear.has(f.womanExt));
const show = (f: (typeof all)[number]) => console.log(`  ${f.date}  ${f.woman} (${f.womanExt}, female) v ${f.man} (${f.manExt}, male)  ${f.card}`);
console.log(`${open.length} fight(s) held between a man and a woman to look at (${file}):`);
open.forEach(show);
if (left.length) { console.log(`${left.length} more, left on purpose (sexUnclear in data/corrections/fighters.json):`); left.forEach(show); }

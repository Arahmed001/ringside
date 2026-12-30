/**
 * npm run fighters:sex [-- --database PATH]   read-only: fights held between a man and a woman (round 322).
 * The supplier leaves the sex out for some women, and the importer then says male. A decision goes in data/corrections/fighters.json as `female`.
 */
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mixedFights } from "../lib/fighter-merge";

const at = process.argv.indexOf("--database");
const file = ((at > 0 ? process.argv[at + 1] : undefined) ?? process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "ringside.db")).replace(/^~(?=\/)/, os.homedir());
const db = new DatabaseSync(file, { readOnly: true });
const list = mixedFights(db);
console.log(`${list.length} fight(s) held between a man and a woman (${file}):`);
for (const f of list) console.log(`  ${f.date}  ${f.woman} (${f.womanExt}, female) v ${f.man} (${f.manExt}, male)  ${f.card}`);

/**
 * npm run fights:unconfirmed                 held fights a fighter's own Wikipedia record leaves out, inside the dates it covers: the totals, then each fight
 * npm run fights:unconfirmed -- --limit 50   at most this many lines in each part (default 200)
 *
 * Round 298 (the owner's option 1). Read from the Wikipedia page cache only (lib/unconfirmed-fights.ts): nothing is fetched, and nothing in the
 * database or the correction files is changed. A fight listed here is a question, not an error: the owner decides each one (a drop, a date, or left).
 * Options: --database FILE (default DATABASE_PATH), --cache-dir DIR (default data/wikipedia-cache).
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { unconfirmedFights, type LeftOut, type Unconfirmed } from "../lib/unconfirmed-fights";
import { wikiCacheDir } from "../lib/wiki-record";
import { checkedCardDates, loadFightCorrections } from "../lib/fight-corrections";

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? "" : null; };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const line = (x: Unconfirmed) =>
  `  ${x.date} ${x.fighter.name} v ${x.opponent.name}, ${x.event} (/bouts/${x.boutId})${x.recordDate ? `: ${x.fighter.page} has it on ${x.recordDate}` : `: not in ${x.fighter.page}`}`;

function main() {
  const file = path.resolve(arg("--database") ?? process.env.DATABASE_PATH ?? path.join(os.homedir(), "ringside-real", "real.db"));
  if (!fs.existsSync(file)) { console.error(`${file} does not exist.`); process.exit(1); }
  const limit = Number(arg("--limit") ?? 200);
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000) { console.error("--limit takes a number from 1 to 5000."); process.exit(1); }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const left: LeftOut = { amateur: 0, "other sport": 0, slip: 0, checked: 0 };
    const all = unconfirmedFights(db, arg("--cache-dir") ? path.resolve(arg("--cache-dir")!) : wikiCacheDir(), undefined, left, checkedCardDates(loadFightCorrections()));
    const dated = all.filter((x) => x.recordDate), neither = all.filter((x) => !x.recordDate && x.kind === "neither"), one = all.filter((x) => !x.recordDate && x.kind === "one");
    const fighters = new Set(all.map((x) => x.fighter.id)).size;
    console.log(`fights:unconfirmed  (reads only: nothing is changed)\n\n${plural(all.length, "held fight")} on ${plural(fighters, "fighter")} missing from the fighter's own Wikipedia record, inside the dates that record covers:`);
    console.log(`  ${plural(dated.length, "fight")} the record has on another date (the date to check)`);
    console.log(`  ${plural(neither.length, "fight")} neither fighter's record has`);
    console.log(`  ${plural(one.length, "fight")} missing from one record (the opponent has none that reaches it)`);
    console.log(`  (left out: ${plural(left.amateur, "fight")} at amateur tournaments, ${plural(left["other sport"], "fight")} on kickboxing or MMA cards, ${plural(left.slip ?? 0, "fight")} the record dates wrongly where another record on the card has its date, ${plural(left.checked ?? 0, "fight")} on cards whose date a source confirms (fights.json dateChecked); Team Combat League and bare-knuckle bouts are in no record)`);
    for (const [title, list] of [["On another date in the record", dated], ["In neither record", neither], ["Missing from one record", one]] as const) {
      if (!list.length) continue;
      console.log(`\n${title}:`);
      for (const x of list.slice(0, limit)) console.log(line(x));
      if (list.length > limit) console.log(`  ... and ${list.length - limit} more (--limit)`);
    }
  } finally { db.close(); }
}
if (require.main === module) main();

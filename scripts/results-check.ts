/**
 * npm run results:check                 held results the fighters' own Wikipedia records give differently: the totals, then each fight
 * npm run results:check -- --limit 50   at most this many lines in each part (default 200)
 *
 * Round 341. Read from the Wikipedia page cache only (lib/record-results.ts): nothing is fetched, and nothing in the database or the correction files
 * is changed. Two records against the supplier is strong; one alone is a question that needs a report of the time. The owner decides each one
 * (a fights.json `result`).
 * Round 343: then the held decisions and draws that the supplier's own scorecards contradict (lib/card-misfits.ts): either the result or the cards are wrong.
 * Options: --database FILE (default DATABASE_PATH), --cache-dir DIR (default data/wikipedia-cache).
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { resultDiffs, type ResultCounts, type ResultDiff, type ResultKind } from "../lib/record-results";
import { wikiCacheDir } from "../lib/wiki-record";
import { cardMisfits, type Misfit } from "../lib/card-misfits";

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? "" : null; };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const says = (x: ResultDiff["held"]) => `${x.winner ?? "no winner"}, ${x.method}${x.round ? ` ${x.round}` : ""}`;
const line = (x: ResultDiff) => `  ${x.date} ${x.red} v ${x.blue} (/bouts/${x.boutId}) [${x.ext ?? "no id"}]: held ${says(x.held)}; ${x.pages.join(" and ")}: ${says(x.record)}`;
const KINDS: [ResultKind, string][] = [["winner", "another winner, or none"], ["ending", "another ending"], ["round", "a stoppage in another round"], ["cards", "another kind of decision"]];
const MISFITS: [Misfit, string][] = [["winner", "level cards for a win, or a winner's cards for a draw"], ["kind", "another kind of decision"], ["rounds", "another number of rounds"], ["mixed", "cards of different lengths (the cards are wrong)"]];

function main() {
  const file = path.resolve(arg("--database") ?? process.env.DATABASE_PATH ?? path.join(os.homedir(), "ringside-real", "real.db"));
  if (!fs.existsSync(file)) { console.error(`${file} does not exist.`); process.exit(1); }
  const limit = Number(arg("--limit") ?? 200);
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000) { console.error("--limit takes a number from 1 to 5000."); process.exit(1); }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const n: ResultCounts = { both: 0, one: 0, recordsDiffer: 0, stoppageName: 0 };
    const all = resultDiffs(db, arg("--cache-dir") ? path.resolve(arg("--cache-dir")!) : wikiCacheDir(), undefined, n);
    console.log(`results:check  (reads only: nothing is changed)\n\n${plural(n.both + n.one, "held result")} compared with Wikipedia: ${n.both} with both fighters' records, ${n.one} with one.`);
    console.log(`  (left out: ${plural(n.recordsDiffer, "fight")} the two records tell differently, ${plural(n.stoppageName, "stoppage")} only named otherwise, as KO for TKO)`);
    for (const both of [true, false]) for (const [kind, title] of KINDS) {
      const list = all.filter((x) => x.both === both && x.kind === kind);
      console.log(`\n${both ? "Both records" : "One record"}, ${title}: ${list.length}`);
      for (const x of list.slice(0, limit)) console.log(line(x));
      if (list.length > limit) console.log(`  ... and ${list.length - limit} more (--limit)`);
    }
    const c = cardMisfits(db);
    console.log(`\n${plural(c.compared, "result")} compared with the supplier's own scorecards: ${c.misfits.length} do not fit`);
    for (const [why, title] of MISFITS) {
      const list = c.misfits.filter((x) => x.why === why);
      console.log(`\nScorecards, ${title}: ${list.length}`);
      for (const x of list.slice(0, limit)) console.log(`  ${x.date} ${x.red} v ${x.blue} (/bouts/${x.boutId}) [${x.ext ?? "no id"}]: held ${says(x)}; cards ${x.cards.join(", ")}`);
      if (list.length > limit) console.log(`  ... and ${list.length - limit} more (--limit)`);
    }
  } finally { db.close(); }
}
if (require.main === module) main();

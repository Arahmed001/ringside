/**
 * npm run updates:gap                    what "Approve the N that fill a gap" would approve on /review/updates, group by group, with 10 samples each (reads only)
 * npm run updates:gap -- --samples 25    more samples a group
 * npm run updates:gap -- --why-not       also the rows the button leaves out, by reason, with samples (round 275), and which fighters without a total
 *                                        the vendor night asks about (round 277)
 * npm run updates:gap -- --disputed      the fighters whose disputed official total holds up waiting fights, what their held fights add up to, fights
 *                                        that look held twice, and what would settle it (round 277; --all for every disputed fighter)
 * npm run updates:gap -- --disputed --since 2026-12-27   every fighter marked disputed from that day on (round 280; a mark from before has no date)
 *
 * Round 274 (the owner's option 2). Options: --database FILE (default DATABASE_PATH).
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { gapReport, noTotalIds, printGapReport } from "../lib/watch/gap-report";
import { disputedTotals, printDisputedTotals } from "../lib/watch/disputed-totals";
import { noTotalFighters, noTotalLine } from "../lib/watch/no-total";
import { catchupPath, updateSince } from "../lib/vendor-backfill";

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? "" : null; };

async function main() {
  const file = path.resolve(arg("--database") ?? process.env.DATABASE_PATH ?? path.join(os.homedir(), "ringside-real", "real.db"));
  if (!fs.existsSync(file)) { console.error(`${file} does not exist.`); process.exit(1); }
  const samples = Number(arg("--samples") ?? 10);
  if (!Number.isInteger(samples) || samples < 0 || samples > 200) { console.error("--samples takes a number from 0 to 200."); process.exit(1); }
  process.env.DATABASE_PATH = file;
  const main = new DatabaseSync(file, { readOnly: true });
  const { accountsDb } = await import("../lib/accounts/store");
  try {
    const since = updateSince(main, new Date().toISOString().slice(0, 10), 14, catchupPath(file));
    if (process.argv.includes("--disputed")) {
      // round 280: --since yyyy-mm-dd keeps the fighters marked disputed from that day on
      const markedSince = arg("--since") ?? undefined;
      if (markedSince !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(markedSince)) { console.error("--since takes a date (yyyy-mm-dd)."); process.exit(1); }
      console.log("updates:gap --disputed  (reads only: nothing is changed)\n");
      printDisputedTotals(disputedTotals(main, accountsDb(), { since, markedSince }), console.log, { all: process.argv.includes("--all"), markedSince });
      return;
    }
    const whyNot = process.argv.includes("--why-not");
    const rep = gapReport(main, accountsDb(), { samples });
    printGapReport(rep, console.log, { whyNot });
    if (whyNot) console.log(`\n${noTotalLine(noTotalFighters(main, accountsDb(), since, noTotalIds(rep)))}\nThe fighters whose disputed total holds fights up: npm run updates:gap -- --disputed`);
  } finally { main.close(); }
}
if (require.main === module) main().catch((e) => { console.error(e.message ?? e); process.exit(1); });

/**
 * npm run updates:gap                    what "Approve the N that fill a gap" would approve on /review/updates, group by group, with 10 samples each (reads only)
 * npm run updates:gap -- --samples 25    more samples a group
 * npm run updates:gap -- --why-not       also the rows the button leaves out, by reason, with samples (round 275)
 *
 * Round 274 (the owner's option 2). Options: --database FILE (default DATABASE_PATH).
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { gapReport, printGapReport } from "../lib/watch/gap-report";

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? "" : null; };

async function main() {
  const file = path.resolve(arg("--database") ?? process.env.DATABASE_PATH ?? path.join(os.homedir(), "ringside-real", "real.db"));
  if (!fs.existsSync(file)) { console.error(`${file} does not exist.`); process.exit(1); }
  const samples = Number(arg("--samples") ?? 10);
  if (!Number.isInteger(samples) || samples < 0 || samples > 200) { console.error("--samples takes a number from 0 to 200."); process.exit(1); }
  process.env.DATABASE_PATH = file;
  const main = new DatabaseSync(file, { readOnly: true });
  const { accountsDb } = await import("../lib/accounts/store");
  try { printGapReport(gapReport(main, accountsDb(), { samples }), console.log, { whyNot: process.argv.includes("--why-not") }); } finally { main.close(); }
}
if (require.main === module) main().catch((e) => { console.error(e.message ?? e); process.exit(1); });

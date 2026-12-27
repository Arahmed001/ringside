/**
 * npm run corrections:status           whether each committed correction (data/corrections/fights.json, fighters.json) has taken effect (reads only)
 * npm run corrections:status -- --all  every entry, not only the pending and waiting ones
 *
 * Round 280 (the owner's option 5). Options: --database FILE (default DATABASE_PATH).
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { correctionsStatus, printCorrectionsStatus } from "../lib/corrections-status";

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? "" : null; };

function main() {
  const file = path.resolve(arg("--database") ?? process.env.DATABASE_PATH ?? path.join(os.homedir(), "ringside-real", "real.db"));
  if (!fs.existsSync(file)) { console.error(`${file} does not exist.`); process.exit(1); }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    console.log("corrections:status  (reads only: nothing is changed)\n");
    printCorrectionsStatus(correctionsStatus(db), console.log, { all: process.argv.includes("--all") });
  } finally { db.close(); }
}
if (require.main === module) main();

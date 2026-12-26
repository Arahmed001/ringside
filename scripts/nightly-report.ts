/**
 * npm run nightly:report    the last nightly job in plain words: each step, what the vendor update loaded and its gate held, the catch-up, the allowance left,
 *                           and what the night added to the approval queue and took out of it (reads only)
 *
 * Round 275 (the owner's option 3), for the morning of 4 January 2027 above all. Run it on the server:
 *   fly ssh console -a ringsidedb -C "su node -c 'cd /app && WIKIMEDIA_CONTACT=https://ringsidedb.app npm run nightly:report'"
 */
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { readStatus, statusPath } from "../lib/nightly-status";
import { nightlyReport } from "../lib/nightly-report";

async function main() {
  const file = path.resolve(process.env.DATABASE_PATH ?? path.join(os.homedir(), "ringside-real", "real.db"));
  if (!fs.existsSync(file)) { console.error(`${file} does not exist.`); process.exit(1); }
  const env = { ...process.env, DATABASE_PATH: file };
  const db = new DatabaseSync(file, { readOnly: true });
  const { accountsDb } = await import("../lib/accounts/store");
  try {
    console.log("nightly:report  (reads only)\n");
    for (const l of nightlyReport({ main: db, acc: accountsDb(), status: readStatus(statusPath(env)), dbFile: file })) console.log(l);
  } finally { db.close(); }
}
if (require.main === module) main().catch((e) => { console.error(e.message ?? e); process.exit(1); });

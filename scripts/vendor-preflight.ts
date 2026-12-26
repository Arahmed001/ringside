/**
 * npm run vendor:preflight    what the first night after the vendor's allowance resets will do, and whether the machine is ready (reads only; asks no one)
 *
 * Round 274 (the owner's option 5). Run it on the server, where the schedule, the status file and the site are:
 *   fly ssh console -a ringsidedb -C "su node -c 'cd /app && WIKIMEDIA_CONTACT=https://ringsidedb.app npm run vendor:preflight'"
 * Options: --url (the site whose memory to read; default http://127.0.0.1:3000, the site on the same machine). Exit code 1 if a check failed, 0 otherwise.
 * Prints no secret.
 */
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { loadEnv } from "../lib/i18n/translate";
import { diagnose } from "../lib/doctor";
import { probe } from "../lib/doctor-probe";
import { readStatus, statusPath } from "../lib/nightly-status";
import { preflight } from "../lib/vendor-preflight";

async function siteMemory(): Promise<{ rssMb: number; availableMb: number } | null> {
  try {
    // the site on this machine (Fly's internal port, fly.toml); --url for another
    const i = process.argv.indexOf("--url"), url = i >= 0 ? process.argv[i + 1] : "http://127.0.0.1:3000";
    const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(5000) });
    const m = ((await r.json()) as { memory?: { rssMb?: number; availableMb?: number } }).memory;
    return typeof m?.rssMb === "number" && typeof m.availableMb === "number" ? { rssMb: m.rssMb, availableMb: m.availableMb } : null;
  } catch { return null; }
}

async function main() {
  loadEnv();
  const file = path.resolve(process.env.DATABASE_PATH ?? path.join(os.homedir(), "ringside-real", "real.db"));
  if (!fs.existsSync(file)) { console.error(`${file} does not exist.`); process.exit(1); }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const env = { ...process.env, DATABASE_PATH: file };
    const p = preflight({ db, dbFile: file, env, status: readStatus(statusPath(env)), now: new Date(), doctor: diagnose(env, probe, { production: process.env.NODE_ENV === "production" }), memory: await siteMemory() });
    console.log("vendor:preflight  (reads only: nothing is asked of the vendor and nothing is written)\n");
    for (const l of p.lines) console.log(`  ${l}`);
    console.log("");
    const tag = { fail: "FAIL", warn: "WARN", info: "info", ok: "ok  " } as const;
    for (const x of p.findings) console.log(`${tag[x.level]}  ${x.message}${x.fix ? `\n      -> ${x.fix}` : ""}`);
    const fails = p.findings.filter((x) => x.level === "fail").length, warns = p.findings.filter((x) => x.level === "warn").length;
    console.log(`\n${fails ? `${fails} failed` : warns ? `${warns} to look at` : "Ready"}. On the night, /api/health shows the update step under data.nightly.steps; /review/updates says how far the catch-up got.`);
    process.exitCode = fails ? 1 : 0;
  } finally { db.close(); }
}
if (require.main === module) main().catch((e) => { console.error(e.message ?? e); process.exit(1); });

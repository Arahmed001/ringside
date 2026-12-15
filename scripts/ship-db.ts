/**
 * npm run ship -- --database ~/ringside-real/real.db [--out ~/ringside-real/ship] [--allow-small] [--live https://YOURAPP.fly.dev] [--even-if-behind]
 * Packs the finished database into a verified folder to upload to the host (docs/ship-database.md). Reads the database, writes only the new folder.
 * With --live (or SITE_URL set) it first reads the live site's /api/health and refuses a file holding fewer fighters or fights than the site does.
 */
import os from "node:os";
import path from "node:path";
import { shipDatabase, type LiveCounts } from "../lib/ship";

const argv = process.argv.slice(2);
const flag = (k: string) => { const i = argv.indexOf(`--${k}`); return i > -1 ? argv[i + 1] : undefined; };
const home = (p: string) => (p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p);
const database = path.resolve(home(flag("database") ?? process.env.DATABASE_PATH ?? "~/ringside-real/real.db"));
const out = path.resolve(home(flag("out") ?? path.join(path.dirname(database), "ship")));

async function liveCounts(): Promise<LiveCounts | undefined> {
  const site = flag("live") ?? process.env.SITE_URL;
  if (!site) { console.log("note: not compared with the live site (pass --live https://YOURAPP.fly.dev): a file older than the live data would remove what the site has added since."); return undefined; }
  if (argv.includes("--even-if-behind")) return undefined;
  const url = new URL("/api/health", site).toString();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    const h = (await res.json()) as { fighters?: unknown; bouts?: unknown };
    if (typeof h.fighters !== "number" || typeof h.bouts !== "number") throw new Error("no fighter and fight counts in the answer");
    console.log(`live site: ${h.fighters.toLocaleString("en-US")} fighters, ${h.bouts.toLocaleString("en-US")} fights (${url})`);
    return { fighters: h.fighters, bouts: h.bouts };
  } catch (e) {
    console.log(`NOT PACKED:\n- could not read the live site's counts at ${url} (${(e as Error).message}). Try again, or pass --even-if-behind to pack without comparing.`);
    process.exit(1);
  }
}

(async () => {
  const r = shipDatabase({ database, outRoot: out, minFighters: argv.includes("--allow-small") ? 0 : undefined, live: await liveCounts() });
  if (r.problems.length) { console.log(`NOT PACKED:\n- ${r.problems.join("\n- ")}`); process.exit(1); }
  console.log(`packed ${database}\n  into ${r.dir}\n  ringside.db  ${(r.bytes / 1048576).toFixed(0)} MB, integrity ok, checksums written: ${r.counts.join(", ")}`);
  console.log(`\nNext (docs/ship-database.md, from step 3):\n  fly ssh sftp shell\n    mkdir /data/incoming\n    mkdir /data/incoming/${path.basename(r.dir)}\n    put ${path.join(r.dir, "ringside.db")} /data/incoming/${path.basename(r.dir)}/ringside.db\n    put ${path.join(r.dir, "checksums.sha256")} /data/incoming/${path.basename(r.dir)}/checksums.sha256`);
})();

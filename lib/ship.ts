import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { backupDatabases, verifyBackup } from "./backup";

/**
 * Packs a finished sports database (`real.db`) into a folder the host can restore with `npm run backup -- restore`: one consistent copy
 * (`VACUUM INTO`, so the -wal is folded in and a running site does no harm), its checksum list, and nothing else. The folder carries NO
 * accounts database and no model file, so restoring it leaves the host's people, picks and edits exactly as they are.
 * It reads the source and writes only inside `outRoot`; it never opens the source for writing.
 */
export interface ShipResult { dir: string; bytes: number; counts: string[]; problems: string[] }

const COUNTS: [string, string][] = [["boxers", "fighters"], ["bouts", "fights"], ["events", "cards"]];

/** The live site's own counts (its /api/health), to refuse a file that would take data away from it. */
export interface LiveCounts { fighters: number; bouts: number }

/**
 * Why a file must not replace the live data: it holds fewer fighters or fights than the live site, which means the live site has had updates
 * (the nightly, approved proposals) that the file has not. Restoring it would remove them. Null when the file holds at least as much.
 */
export function behindLive(file: LiveCounts, live: LiveCounts): string | null {
  const short: string[] = [];
  if (file.fighters < live.fighters) short.push(`${(live.fighters - file.fighters).toLocaleString("en-US")} fighters`);
  if (file.bouts < live.bouts) short.push(`${(live.bouts - file.bouts).toLocaleString("en-US")} fights`);
  return short.length ? `the live site holds ${short.join(" and ")} more than this file (live ${live.fighters.toLocaleString("en-US")} fighters, ${live.bouts.toLocaleString("en-US")} fights): restoring it would remove them. Bring the live data into this file first (docs/ship-database.md, "When the live site is ahead"), or pass --even-if-behind if removing them is intended.` : null;
}

export function shipDatabase(o: { database: string; outRoot: string; now?: Date; minFighters?: number; live?: LiveCounts }): ShipResult {
  const fail = (p: string): ShipResult => ({ dir: "", bytes: 0, counts: [], problems: [p] });
  if (!fs.existsSync(o.database)) return fail(`there is no database at ${o.database}`);
  const counts: string[] = []; let fighters = 0, bouts = 0;
  try {
    const db = new DatabaseSync(o.database, { readOnly: true });
    try {
      for (const [t, label] of COUNTS) { const c = (db.prepare(`SELECT COUNT(*) c FROM ${t}`).get() as { c: number }).c; counts.push(`${c.toLocaleString("en-US")} ${label}`); if (t === "boxers") fighters = c; if (t === "bouts") bouts = c; }
    } finally { db.close(); }
  } catch (e) { return fail(`${o.database} is not a Ringside database (${(e as Error).message})`); }
  const min = o.minFighters ?? 1000;
  if (fighters < min) return fail(`${o.database} holds only ${fighters} fighters (fewer than ${min}): this looks like the demo or a partial database, not the finished one. Pass --allow-small if it really is the one to ship.`);
  const behind = o.live ? behindLive({ fighters, bouts }, o.live) : null;
  if (behind) return fail(behind);
  fs.mkdirSync(o.outRoot, { recursive: true, mode: 0o700 });
  const r = backupDatabases({ root: o.outRoot, files: [{ name: "ringside", path: o.database }], keep: Infinity, now: o.now });
  const problems = verifyBackup(r.dir, { requireChecksums: true });
  if (r.files.some((f) => f.integrity !== "ok")) problems.push("the copy did not pass integrity_check");
  return { dir: r.dir, bytes: r.files[0]?.bytes ?? 0, counts, problems };
}

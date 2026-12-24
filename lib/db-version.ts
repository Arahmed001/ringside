import type { DatabaseSync } from "node:sqlite";

/** Counted in globalThis, like the connection itself (lib/db.ts), because Next loads separate copies of these modules for the start-up hook and the pages. */
const g = globalThis as unknown as { __ringsideBump?: number; __ringsideSoft?: number };

/**
 * Changes whenever the data does. `PRAGMA data_version` moves when ANOTHER connection commits (a CLI importer, the
 * headshot resolver); this connection's own writes don't move it, so the latest ingest run id covers a re-ingest here.
 * Two one-row lookups: cheap enough to call on every request, and what the world and coverage caches key on.
 */
export function dbVersion(db: DatabaseSync): string {
  const dv = (db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
  const run = (db.prepare("SELECT COALESCE(MAX(id), 0) AS m FROM ingest_runs").get() as { m: number }).m;
  return `${dv}.${run}.${g.__ringsideBump ?? 0}.${g.__ringsideSoft ?? 0}`;
}

/** Our own writes do not move PRAGMA data_version, so code that changes the data on this connection (approving a community edit) calls this to make the cached world rebuild. */
export const bumpDbVersion = () => { g.__ringsideBump = (g.__ringsideBump ?? 0) + 1; };

/**
 * Round 248: our own write that need not show at once (an approval on the review pages). It moves the version like another process's commit does, so the site keeps
 * answering from the data it holds and rebuilds in the background once the writes have stopped (lib/world.ts), where `bumpDbVersion` makes every visitor wait for the build.
 */
export const noteDataChanged = () => { g.__ringsideSoft = (g.__ringsideSoft ?? 0) + 1; };

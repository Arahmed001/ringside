import type { DatabaseSync } from "node:sqlite";
import { outOfRecords } from "./bare-knuckle";
import { isExhibition } from "./exhibitions";

/**
 * Round 324: for the counts made in SQL against a supplier's career total (the disputed marks, the room in a record, the audit), the bouts that are in no
 * record (amateur, bare knuckle, Team Combat League; round 325: series with their own rules, and single exhibitions), as a list for `id NOT IN (...)`.
 * The ids are the database's own numbers. A database without the names (a test's) gives an empty list.
 */
export function notCountedBouts(db: DatabaseSync): string {
  const has = (table: string, col: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === col);
  if (!has("events", "name")) return "(-1)";
  const rows = db.prepare(`SELECT b.id, e.name ev, e.date, r.name rn, u.name un FROM bouts b JOIN events e ON e.id = b.event_id
    LEFT JOIN boxers r ON r.id = b.red_id LEFT JOIN boxers u ON u.id = b.blue_id`).all() as { id: number; ev: string | null; date: string; rn: string | null; un: string | null }[];
  return `(${[-1, ...rows.filter((x) => outOfRecords(x.ev) || isExhibition(x.date, x.rn ?? "", x.un ?? "")).map((x) => Number(x.id))].join(",")})`;
}

/**
 * Whether a supplier's total is taken for an amateur tally: amateur bouts are held and no professional fight, no professional debut is known, and the total
 * has no knockouts or draws in it. Most such totals are plainly that (Busenaz Surmeneli, 22-4; Luiz Oliveira, 27-4), 101 come to exactly the amateur bouts
 * held; a short one could be a professional's whose fights are not held, so the page gives the total in a note rather than dropping it.
 */
export const isAmateurTally = (o: { amateurHeld: number; proHeld: number; turnedPro: number | null; koWins: number | null | undefined; draws: number }): boolean =>
  o.amateurHeld > 0 && o.proHeld === 0 && o.turnedPro === null && (o.koWins ?? null) === null && o.draws === 0;

/**
 * Takes the disputed mark off the fighters it no longer fits: the held fights that count (not amateur ones or exhibitions; not those a correction has moved off) come to no
 * more than the supplier's total, or none is held at all (round 329: the only one was a namesake's, split off). The loader and the owner's approvals set marks; this runs after a load and in `npm run fight-corrections`. Returns the names.
 */
export function clearSettledMarks(db: DatabaseSync): string[] {
  const out = notCountedBouts(db);
  const rows = db.prepare(`WITH f AS (SELECT red_id id, winner_id w, method m, id e FROM bouts WHERE COALESCE(status, '') <> 'cancelled' AND method IS NOT NULL
      UNION ALL SELECT blue_id, winner_id, method, id FROM bouts WHERE COALESCE(status, '') <> 'cancelled' AND method IS NOT NULL),
    t AS (SELECT id, SUM(e NOT IN ${out} AND w = id) w, SUM(e NOT IN ${out} AND w IS NOT NULL AND w <> id) l, SUM(e NOT IN ${out} AND m IN ('DRAW', 'TDRAW')) d FROM f GROUP BY id)
    SELECT x.id, x.name FROM boxers x LEFT JOIN t ON x.id = t.id WHERE x.record_disputed = 1 AND x.vendor_wins IS NOT NULL
      AND COALESCE(t.w, 0) <= x.vendor_wins AND COALESCE(t.l, 0) <= COALESCE(x.vendor_losses, 0) AND COALESCE(t.d, 0) <= COALESCE(x.vendor_draws, 0) ORDER BY x.name`).all() as { id: number; name: string }[];
  if (!rows.length) return [];
  const clear = db.prepare("UPDATE boxers SET record_disputed = 0 WHERE id = ?");
  db.exec("BEGIN IMMEDIATE");
  try { for (const r of rows) clear.run(r.id); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; }
  return rows.map((r) => r.name);
}

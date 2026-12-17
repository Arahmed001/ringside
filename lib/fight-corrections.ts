import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

/**
 * Fixes to the supplier's fights that the owner approved (data/corrections/fights.json, committed). The supplier sometimes lists one fight twice, days
 * apart (two generations of its records); the import merges copies up to a week apart when they agree (mergeDuplicateFights), but copies already in a
 * database, or ones the import cannot settle, are fixed here. Applied after every load and update (lib/ingest.ts, before the ratings are recomputed), so
 * the supplier sending a copy again does not bring it back, and once by hand with `npm run fight-corrections`.
 *
 *   { "drop": "<bout id>", "keep": "<bout id>", ... }        the copy `drop` goes; what hangs on it (weights, officials, cards...) moves to `keep` where `keep` has none
 *   { "moveCard": { "from": "<event id>", "to": "<event id>" }, ... }   every fight of card `from` moves to card `to`, its money and broadcasts too, and `from` goes
 *
 * Nothing is done when the copy to keep is missing (the only copy is never removed), and an entry whose rows are already gone is a no-op.
 */
export interface FightCorrection {
  drop?: string;
  keep?: string;
  moveCard?: { from: string; to: string };
  /** why, for people: what the two copies were and which is right */
  reason: string;
  /** who decided, and when (yyyy-mm-dd) */
  decided: string;
}

/** The committed file; FIGHT_CORRECTIONS points elsewhere (the tests). */
export const correctionsFile = () => process.env.FIGHT_CORRECTIONS ?? path.join(process.cwd(), "data", "corrections", "fights.json");

/** Tables whose rows belong to one fight. */
const BOUT_TABLES = ["weigh_ins", "officials", "scorecards", "corners", "punch_stats", "purses", "prediction_snapshots", "rating_history"] as const;
const EVENT_TABLES = ["event_financials", "event_broadcasts"] as const;

export function correctionProblems(c: FightCorrection): string[] {
  const p: string[] = [];
  const id = (s: unknown, kind: string) => typeof s === "string" && /^[\w-]{3,80}$/.test(s) ? null : `${kind} must be an id`;
  if (!!c.drop !== !!c.keep) p.push("drop and keep go together");
  if (c.drop && c.keep) { const a = id(c.drop, "drop") ?? id(c.keep, "keep"); if (a) p.push(a); if (c.drop === c.keep) p.push("drop and keep are the same fight"); }
  if (c.moveCard) { const a = id(c.moveCard.from, "moveCard.from") ?? id(c.moveCard.to, "moveCard.to"); if (a) p.push(a); if (c.moveCard.from === c.moveCard.to) p.push("moveCard from and to are the same card"); }
  if (!c.drop && !c.moveCard) p.push("an entry needs drop/keep or moveCard");
  if (c.drop && c.moveCard) p.push("one change per entry");
  if (typeof c.reason !== "string" || c.reason.trim().length < 10) p.push("reason is required");
  if (typeof c.decided !== "string" || !/\d{4}-\d{2}-\d{2}/.test(c.decided)) p.push("decided needs who and the date (yyyy-mm-dd)");
  return p;
}

export function loadFightCorrections(file = correctionsFile()): FightCorrection[] {
  if (!fs.existsSync(file)) return [];
  const list = JSON.parse(fs.readFileSync(file, "utf8")) as FightCorrection[];
  if (!Array.isArray(list)) throw new Error(`${file}: a list of corrections is expected`);
  list.forEach((c, i) => { const p = correctionProblems(c); if (p.length) throw new Error(`${file}: entry ${i + 1}: ${p.join("; ")}`); });
  return list;
}

export interface FightCorrectionResult { dropped: number; cardsMoved: number; fightsMoved: number; waiting: string[] }

const tableExists = (db: DatabaseSync, t: string) => !!db.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);

/** Applies the corrections in order, in one transaction. `waiting` names the entries that found nothing to keep (left alone). Ratings are the caller's to recompute. */
export function applyFightCorrections(db: DatabaseSync, list: FightCorrection[] = loadFightCorrections()): FightCorrectionResult {
  const out: FightCorrectionResult = { dropped: 0, cardsMoved: 0, fightsMoved: 0, waiting: [] };
  if (!list.length) return out;
  const boutId = (ext: string) => (db.prepare("SELECT id FROM bouts WHERE external_id = ?").get(ext) as { id: number } | undefined)?.id;
  const eventId = (ext: string) => (db.prepare("SELECT id FROM events WHERE external_id = ?").get(ext) as { id: number } | undefined)?.id;
  const boutTables = BOUT_TABLES.filter((t) => tableExists(db, t)), eventTables = EVENT_TABLES.filter((t) => tableExists(db, t));
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const c of list) {
      if (c.drop && c.keep) {
        const drop = boutId(c.drop), keep = boutId(c.keep);
        if (drop === undefined) continue; // already gone
        if (keep === undefined) { out.waiting.push(`${c.drop} (the copy to keep, ${c.keep}, is not in this database)`); continue; }
        for (const t of boutTables) {
          // rows the kept copy lacks move over; the rest go with the copy (a key that would clash means the kept copy already has that row)
          db.prepare(`UPDATE OR IGNORE ${t} SET bout_id = ? WHERE bout_id = ?`).run(keep, drop);
          db.prepare(`DELETE FROM ${t} WHERE bout_id = ?`).run(drop);
        }
        db.prepare("DELETE FROM bouts WHERE id = ?").run(drop);
        out.dropped++;
      } else if (c.moveCard) {
        const from = eventId(c.moveCard.from), to = eventId(c.moveCard.to);
        if (from === undefined) continue;
        if (to === undefined) { out.waiting.push(`card ${c.moveCard.from} (the card to move to, ${c.moveCard.to}, is not in this database)`); continue; }
        out.fightsMoved += Number(db.prepare("UPDATE bouts SET event_id = ? WHERE event_id = ?").run(to, from).changes);
        for (const t of eventTables) {
          db.prepare(`UPDATE OR IGNORE ${t} SET event_id = ? WHERE event_id = ?`).run(to, from);
          db.prepare(`DELETE FROM ${t} WHERE event_id = ?`).run(from);
        }
        db.prepare("DELETE FROM events WHERE id = ?").run(from);
        out.cardsMoved++;
      }
    }
    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
    throw e;
  }
  return out;
}

export interface DuplicatePair {
  red: string; blue: string;
  copies: { ext: string; date: string; card: string; cardExt: string; city: string | null; result: string; fightsOnCard: number; attached: Record<string, number> }[];
  corrected: boolean;
}

/** The same two fighters twice within `days` days (cancelled fights aside): what the duplicates report lists. Read-only. */
export function findDuplicateFights(db: DatabaseSync, days = 7, list: FightCorrection[] = []): DuplicatePair[] {
  const pairs = db.prepare(`WITH b AS (SELECT b.id, b.external_id ext, min(b.red_id, b.blue_id) x, max(b.red_id, b.blue_id) y, e.date FROM bouts b JOIN events e ON e.id = b.event_id
      WHERE COALESCE(b.status, '') <> 'cancelled')
    SELECT b1.ext a, b2.ext b FROM b b1 JOIN b b2 ON b1.x = b2.x AND b1.y = b2.y AND b1.id < b2.id AND abs(julianday(b2.date) - julianday(b1.date)) <= ?
    ORDER BY b1.date`).all(days) as { a: string; b: string }[];
  const tables = BOUT_TABLES.filter((t) => t !== "rating_history" && tableExists(db, t));
  const copy = (ext: string) => {
    const r = db.prepare(`SELECT b.id, b.external_id ext, e.date, e.name card, e.external_id cardExt, e.city, b.method, b.end_round, w.name winner, r.name red, u.name blue,
        (SELECT count(*) FROM bouts z WHERE z.event_id = e.id) fightsOnCard
      FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id LEFT JOIN boxers w ON w.id = b.winner_id WHERE b.external_id = ?`).get(ext) as Record<string, string | number | null>;
    const attached: Record<string, number> = {};
    for (const t of tables) { const n = Number((db.prepare(`SELECT count(*) n FROM ${t} WHERE bout_id = ?`).get(r.id) as { n: number }).n); if (n) attached[t] = n; }
    const result = r.method ? `${r.winner ? `${r.winner} ` : ""}${r.method}${r.end_round ? ` R${r.end_round}` : ""}` : "no result";
    return { red: String(r.red), blue: String(r.blue), c: { ext, date: String(r.date), card: String(r.card), cardExt: String(r.cardExt), city: (r.city as string) ?? null, result, fightsOnCard: Number(r.fightsOnCard), attached } };
  };
  const covered = new Set(list.flatMap((c) => (c.drop ? [c.drop, c.keep!] : [])));
  return pairs.map((p) => {
    const a = copy(p.a), b = copy(p.b);
    return { red: a.red, blue: a.blue, copies: [a.c, b.c], corrected: covered.has(p.a) && covered.has(p.b) };
  });
}

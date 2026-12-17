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
        dropCopy(db, drop, keep, boutTables);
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

/** Removes the copy `drop`: rows the kept copy lacks move over; the rest go with the copy (a key that would clash means the kept copy already has that row). */
function dropCopy(db: DatabaseSync, drop: number, keep: number, boutTables: readonly string[]) {
  for (const t of boutTables) {
    db.prepare(`UPDATE OR IGNORE ${t} SET bout_id = ? WHERE bout_id = ?`).run(keep, drop);
    db.prepare(`DELETE FROM ${t} WHERE bout_id = ?`).run(drop);
  }
  db.prepare("DELETE FROM bouts WHERE id = ?").run(drop);
}

type PairRow = { id: number; ext: string; date: string; x: number; y: number; winner: number | null; method: string | null; cards: number; red: string; blue: string };
const gap = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

/** Every fight (cancelled ones aside) of each pair of fighters who meet more than once, by pair and date: grouped first, so a whole league takes a moment, not a pass over every two fights. */
function repeatedPairs(db: DatabaseSync): PairRow[] {
  return db.prepare(`WITH p AS (SELECT min(red_id, blue_id) x, max(red_id, blue_id) y FROM bouts WHERE COALESCE(status, '') <> 'cancelled' GROUP BY 1, 2 HAVING count(*) > 1)
    SELECT z.id, z.external_id ext, e.date, p.x, p.y, z.winner_id winner, z.method,
      (z.vendor_scores IS NOT NULL) + (SELECT count(*) FROM scorecards s WHERE s.bout_id = z.id) cards, r.name red, u.name blue
    FROM p JOIN bouts z ON z.red_id IN (p.x, p.y) AND z.blue_id IN (p.x, p.y) AND z.red_id <> z.blue_id AND COALESCE(z.status, '') <> 'cancelled'
    JOIN events e ON e.id = z.event_id JOIN boxers r ON r.id = z.red_id JOIN boxers u ON u.id = z.blue_id
    ORDER BY p.x, p.y, e.date, z.external_id`).all() as PairRow[];
}

export interface StoredMerge { kept: string; dropped: string[]; fighters: string; date: string }

/**
 * The importer's rule for one fight listed twice (mergeDuplicateFights), applied to what is already stored, so copies that came in on different nights
 * (an update only sees its own batch) are found too: the same two fighters, copies a day or less apart unless their results disagree, or up to a week
 * apart when a result tells them apart (at least one has a result, and no two results disagree). The copy with the result is kept, then the one with
 * scorecards, then the lowest id; what hangs on the others moves to it. Copies the rule cannot settle are left for `npm run duplicates` and a person.
 * Ratings are the caller's to recompute.
 */
export function mergeStoredDuplicates(db: DatabaseSync): StoredMerge[] {
  const rows = repeatedPairs(db);
  if (!rows.length) return [];
  const hasResult = (r: PairRow) => r.method !== null && r.method !== "NC";
  const verdict = (r: PairRow) => (r.winner !== null ? `w${r.winner}` : String(r.method));
  // runs: one pair's copies, each within a week of the one before
  const runs: PairRow[][] = [];
  for (const r of rows) {
    const last = runs[runs.length - 1];
    if (last && last[0].x === r.x && last[0].y === r.y && gap(last[last.length - 1].date, r.date) <= 7) last.push(r); else runs.push([r]);
  }
  const out: StoredMerge[] = [];
  const boutTables = BOUT_TABLES.filter((t) => tableExists(db, t));
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const run of runs) {
      if (run.length < 2) continue;
      const results = run.filter(hasResult);
      if (new Set(results.map(verdict)).size > 1) continue; // results disagree: nothing is believed
      const span = gap(run[0].date, run[run.length - 1].date);
      if (!results.length && span > 1) continue; // days apart and no result to tell which date is right
      const best = [...run].sort((a, b) => Number(hasResult(b)) - Number(hasResult(a)) || b.cards - a.cards || (a.ext < b.ext ? -1 : 1))[0];
      for (const r of run) if (r !== best) dropCopy(db, r.id, best.id, boutTables);
      out.push({ kept: best.ext, dropped: run.filter((r) => r !== best).map((r) => r.ext), fighters: `${best.red} v ${best.blue}`, date: best.date });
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
  const rows = repeatedPairs(db), pairs: { a: string; b: string }[] = [];
  for (let i = 1; i < rows.length; i++) if (rows[i].x === rows[i - 1].x && rows[i].y === rows[i - 1].y && gap(rows[i - 1].date, rows[i].date) <= days) pairs.push({ a: rows[i - 1].ext, b: rows[i].ext });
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

import type { DatabaseSync } from "node:sqlite";
import { groupKeyOf } from "./group-key";
import { heldFight } from "./held";

/** The note an approval made by "approve the fights that fill a gap" carries. */
export const GAP_NOTE = "Fills a gap: both fighters' official records have a fight of this result we did not hold";

interface Apply { redExternalId?: string; blueExternalId?: string; winnerExternalId?: string | null; method?: string }

/**
 * Round 273 (the owner's option 4): the waiting "fight added" rows of a group that fill a known gap in both fighters' records. Each fighter has a career total
 * from the data supplier (not marked disputed), and holds fewer wins, losses or draws than it says, so a fight of this result is missing from both. Two
 * independent totals agreeing that such a fight is missing is the safest thing the queue can say about a single-source Wikipedia fight. Rows are taken in the
 * order they came, and each one taken uses up one place in both records, so approving all of them never pushes a record past its total. Not for a fight the
 * site already holds (heldFight), a no contest, a draw the article gives a winner type for (a majority or split draw), or the disputed group (one version each).
 */
export const gapFillIds = (main: DatabaseSync, acc: DatabaseSync, source: string, kind: string, field: string): number[] => gapFill(main, acc, source, kind, field).map((g) => g.id);

/**
 * Round 275: the places left in a fighter's official record, by result (the supplier's total less what the site holds), or why there is no record to
 * compare with: no total, a disputed one, or a total of nothing (no total, as the loader reads it). Used by gapFill and by the disputed fights (totals-say.ts).
 */
export function recordRoom(main: DatabaseSync): (ext: string) => { w: number; l: number; d: number; name: string } | { why: string; name: string } {
  const boxer = main.prepare("SELECT id, name, vendor_wins vw, vendor_losses vl, vendor_draws vd, COALESCE(record_disputed, 0) disp FROM boxers WHERE external_id = ?");
  const tally = main.prepare(`SELECT SUM(CASE WHEN b.winner_id = ? THEN 1 ELSE 0 END) w, SUM(CASE WHEN b.winner_id IS NOT NULL AND b.winner_id <> ? THEN 1 ELSE 0 END) l, SUM(CASE WHEN b.method = 'DRAW' THEN 1 ELSE 0 END) d
    FROM bouts b WHERE (b.red_id = ? OR b.blue_id = ?) AND COALESCE(b.status, '') <> 'cancelled' AND b.method IS NOT NULL`);
  return (ext) => {
    const b = boxer.get(ext) as { id: number; name: string; vw: number | null; vl: number | null; vd: number | null; disp: number } | undefined;
    if (!b) return { why: "not held", name: ext };
    if (b.vw === null) return { why: "has no official total", name: b.name };
    if (b.disp === 1) return { why: "has a disputed official total", name: b.name };
    if (b.vw + (b.vl ?? 0) + (b.vd ?? 0) === 0) return { why: "has an official total of nothing", name: b.name };
    const c = tally.get(b.id, b.id, b.id, b.id) as { w: number | null; l: number | null; d: number | null };
    return { w: b.vw - (c.w ?? 0), l: (b.vl ?? 0) - (c.l ?? 0), d: (b.vd ?? 0) - (c.d ?? 0), name: b.name };
  };
}

/** Round 274: one row that fills a gap, with what it uses up in each fighter's record: the result ("w", "l" or "d") and the places left before it. */
export interface GapRow { id: number; sides: { ext: string; result: "w" | "l" | "d"; left: number }[] }

/** What gapFillIds takes, with the reason for each row (for the dry run, `npm run updates:gap`). */
export function gapFill(main: DatabaseSync, acc: DatabaseSync, source: string, kind: string, field: string, skip?: (id: number, reason: string) => void): GapRow[] {
  if (kind !== "fight_added" || field.startsWith("fight.disputed")) return [];
  const rows = acc.prepare("SELECT id, kind, target_key, evidence_json, checked_note FROM proposals WHERE status = 'pending' AND source = ? AND kind = ? ORDER BY id").all(source, kind) as
    { id: number; kind: string; target_key: string; evidence_json: string | null; checked_note: string | null }[];
  // the places left in each fighter's record, by result, as rows are taken
  const read = recordRoom(main), room = new Map<string, { w: number; l: number; d: number } | null>(), noRoom = new Map<string, string>();
  const roomOf = (ext: string) => {
    if (room.has(ext)) return room.get(ext)!;
    const r = read(ext);
    if ("why" in r) noRoom.set(ext, r.why);
    room.set(ext, "why" in r ? null : r);
    return room.get(ext)!;
  };
  const out: GapRow[] = [];
  for (const r of rows) {
    if (groupKeyOf(r.kind, r.target_key, r.evidence_json, r.checked_note) !== field) continue;
    const ev = r.evidence_json ? JSON.parse(r.evidence_json) : null;
    const a = (ev as { apply?: Apply } | null)?.apply;
    if (!a?.redExternalId || !a.blueExternalId) { skip?.(r.id, "the proposal does not name both fighters"); continue; }
    if (a.method === "NC") { skip?.(r.id, "a no contest"); continue; }
    const draw = !a.winnerExternalId;
    if (draw && a.method !== "DRAW") { skip?.(r.id, "a draw the article gives a winner type for (majority or split)"); continue; }
    if (!draw && a.winnerExternalId !== a.redExternalId && a.winnerExternalId !== a.blueExternalId) { skip?.(r.id, "the winner is neither fighter"); continue; }
    if (heldFight(main, { kind: r.kind, evidence: ev })) { skip?.(r.id, "already held"); continue; }
    const red = roomOf(a.redExternalId), blue = roomOf(a.blueExternalId);
    if (!red || !blue) { const ext = !red ? a.redExternalId : a.blueExternalId; skip?.(r.id, `a fighter ${noRoom.get(ext) ?? "has no official total"}`); continue; }
    const need: [{ w: number; l: number; d: number }, "w" | "l" | "d", string][] = draw ? [[red, "d", a.redExternalId], [blue, "d", a.blueExternalId]]
      : a.winnerExternalId === a.redExternalId ? [[red, "w", a.redExternalId], [blue, "l", a.blueExternalId]] : [[red, "l", a.redExternalId], [blue, "w", a.blueExternalId]];
    const full = need.find(([x, k]) => x[k] <= 0);
    if (full) { skip?.(r.id, `a fighter's official ${({ w: "wins", l: "losses", d: "draws" } as const)[full[1]]} are all held already`); continue; }
    const sides = need.map(([x, k, ext]) => ({ ext, result: k, left: x[k] }));
    for (const [x, k] of need) x[k]--;
    out.push({ id: r.id, sides });
  }
  return out;
}

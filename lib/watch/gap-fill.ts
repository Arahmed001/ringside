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

/** Round 274: one row that fills a gap, with what it uses up in each fighter's record: the result ("w", "l" or "d") and the places left before it. */
export interface GapRow { id: number; sides: { ext: string; result: "w" | "l" | "d"; left: number }[] }

/** What gapFillIds takes, with the reason for each row (for the dry run, `npm run updates:gap`). */
export function gapFill(main: DatabaseSync, acc: DatabaseSync, source: string, kind: string, field: string): GapRow[] {
  if (kind !== "fight_added" || field.startsWith("fight.disputed")) return [];
  const rows = acc.prepare("SELECT id, kind, target_key, evidence_json, checked_note FROM proposals WHERE status = 'pending' AND source = ? AND kind = ? ORDER BY id").all(source, kind) as
    { id: number; kind: string; target_key: string; evidence_json: string | null; checked_note: string | null }[];
  const boxer = main.prepare("SELECT id, vendor_wins vw, vendor_losses vl, vendor_draws vd, COALESCE(record_disputed, 0) disp FROM boxers WHERE external_id = ?");
  const tally = main.prepare(`SELECT SUM(CASE WHEN b.winner_id = ? THEN 1 ELSE 0 END) w, SUM(CASE WHEN b.winner_id IS NOT NULL AND b.winner_id <> ? THEN 1 ELSE 0 END) l, SUM(CASE WHEN b.method = 'DRAW' THEN 1 ELSE 0 END) d
    FROM bouts b WHERE (b.red_id = ? OR b.blue_id = ?) AND COALESCE(b.status, '') <> 'cancelled' AND b.method IS NOT NULL`);
  // the places left in each fighter's record, by result, as rows are taken
  const room = new Map<string, { w: number; l: number; d: number } | null>();
  const roomOf = (ext: string) => {
    if (room.has(ext)) return room.get(ext)!;
    const b = boxer.get(ext) as { id: number; vw: number | null; vl: number | null; vd: number | null; disp: number } | undefined;
    // no supplier total, a disputed one, or a total of nothing (no total, as the loader reads it): nothing to fill
    const r = !b || b.vw === null || b.disp === 1 || b.vw + (b.vl ?? 0) + (b.vd ?? 0) === 0 ? null
      : (() => { const c = tally.get(b.id, b.id, b.id, b.id) as { w: number | null; l: number | null; d: number | null }; return { w: b.vw - (c.w ?? 0), l: (b.vl ?? 0) - (c.l ?? 0), d: (b.vd ?? 0) - (c.d ?? 0) }; })();
    room.set(ext, r);
    return r;
  };
  const out: GapRow[] = [];
  for (const r of rows) {
    if (groupKeyOf(r.kind, r.target_key, r.evidence_json, r.checked_note) !== field) continue;
    const ev = r.evidence_json ? JSON.parse(r.evidence_json) : null;
    const a = (ev as { apply?: Apply } | null)?.apply;
    if (!a?.redExternalId || !a.blueExternalId || a.method === "NC") continue;
    const draw = !a.winnerExternalId;
    if (draw && a.method !== "DRAW") continue;
    if (!draw && a.winnerExternalId !== a.redExternalId && a.winnerExternalId !== a.blueExternalId) continue;
    if (heldFight(main, { kind: r.kind, evidence: ev })) continue;
    const red = roomOf(a.redExternalId), blue = roomOf(a.blueExternalId);
    if (!red || !blue) continue;
    const need: [{ w: number; l: number; d: number }, "w" | "l" | "d", string][] = draw ? [[red, "d", a.redExternalId], [blue, "d", a.blueExternalId]]
      : a.winnerExternalId === a.redExternalId ? [[red, "w", a.redExternalId], [blue, "l", a.blueExternalId]] : [[red, "l", a.redExternalId], [blue, "w", a.blueExternalId]];
    if (!need.every(([x, k]) => x[k] > 0)) continue;
    const sides = need.map(([x, k, ext]) => ({ ext, result: k, left: x[k] }));
    for (const [x, k] of need) x[k]--;
    out.push({ id: r.id, sides });
  }
  return out;
}

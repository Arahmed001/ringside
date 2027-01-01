import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { accountsPath, audit, nowIso } from "../accounts/store";
import { applyCorrections } from "../accounts/corrections";
import { replacedByEntry } from "../fight-corrections";
import { dropWikiDuplicates, wikiDuplicates } from "./history";

/**
 * Round 253 (the owner's option 1): the hand-over when the vendor's data comes back. A fight added from Wikipedia that the vendor now brings is removed
 * (round 234's dropWikiDuplicates), and before that happens:
 *  - a correction accepted on the Wikipedia copy (an administrator's, or a report's) is moved to the vendor's copy, so it is not lost with the copy; the
 *    corners are swapped in it when the vendor has them the other way round ("red won" on one is "blue won" on the other);
 *  - the two copies are compared (winner, method, round it ended, distance; a difference a moved correction settles is left out), and every hand-over is kept in a list beside the accounts database
 *    (handover.json, the last 500), so an administrator sees where the vendor tells a fight differently from the version approved from Wikipedia.
 * Nothing else is decided here: the vendor's values stand unless a carried correction says otherwise, as with any vendor fight.
 */

export interface Side { winner: string | null; method: string | null; endRound: number | null; rounds: number | null }
export interface HandOver {
  at: string; fight: string; date: string; vendorDate: string;
  /** `vendor`: what the vendor's data gave, before any moved correction; `carried`: the corrected fields, which stand over it */
  wikiBoutId: number; vendorBoutId: number; wiki: Side; vendor: Side; differs: string[]; carried: string[];
}
export const HANDOVER_KEEP = 500;
export const handoverPath = (accounts: string = accountsPath()) => path.join(path.dirname(accounts), "handover.json");
export function loadHandovers(file: string = handoverPath()): HandOver[] {
  try { const r = JSON.parse(fs.readFileSync(file, "utf8")) as HandOver[]; return Array.isArray(r) ? r : []; } catch { return []; }
}

interface BoutRow { id: number; ext: string; red: number; blue: number; winner: number | null; wname: string | null; method: string | null; er: number | null; rr: number | null; date: string }
const boutOf = (main: DatabaseSync, id: number) => main.prepare(`SELECT b.id, b.external_id ext, b.red_id red, b.blue_id blue, b.winner_id winner, w.name wname, b.method, b.end_round er, b.rounds rr, e.date
  FROM bouts b JOIN events e ON e.id = b.event_id LEFT JOIN boxers w ON w.id = b.winner_id WHERE b.id = ?`).get(id) as BoutRow | undefined;
const side = (b: BoutRow): Side => ({ winner: b.wname, method: b.method, endRound: b.er, rounds: b.rr });

/** The vendor's copy of a Wikipedia fight: the same two boxers, nearest in date (as wikiDuplicates matched it). */
function vendorCopy(main: DatabaseSync, w: BoutRow, vendorDate: string): BoutRow | undefined {
  const r = main.prepare(`SELECT v.id FROM bouts v JOIN events ve ON ve.id = v.event_id WHERE v.id <> ? AND ((v.red_id = ? AND v.blue_id = ?) OR (v.red_id = ? AND v.blue_id = ?))
    AND COALESCE(v.external_id, '') NOT LIKE 'wikipedia:%' AND COALESCE(v.status, '') <> 'cancelled' ORDER BY ABS(julianday(ve.date) - julianday(?)), v.id LIMIT 1`).get(w.id, w.red, w.blue, w.blue, w.red, vendorDate) as { id: number } | undefined;
  return r ? boutOf(main, r.id) : undefined;
}

/** "red|TKO" on a fight whose corners the other copy has the other way round. */
export const swapCorners = (field: string, value: string | null): string | null => {
  if (value === null || field !== "result") return value;
  const [res, m] = value.split("|");
  return `${res === "red" ? "blue" : res === "blue" ? "red" : res}|${m ?? ""}`;
};

/**
 * Hand the Wikipedia copies the vendor now holds over to the vendor's: corrections moved, differences listed, copies removed, corrections applied again.
 * Returns what was handed over. `acc` null (no accounts database): only the removal, as before.
 */
export function handOver(main: DatabaseSync, acc: DatabaseSync | null, file: string | null = acc ? handoverPath() : null, now = nowIso()): HandOver[] {
  const out: HandOver[] = [];
  for (const d of wikiDuplicates(main)) {
    const w = boutOf(main, d.id);
    const v = w && vendorCopy(main, w, d.vendorDate);
    if (!w || !v) continue;
    const ws = side(w), vs = side(v);
    const differs = (["winner", "method", "endRound", "rounds"] as const).filter((k) => ws[k] !== null && vs[k] !== null && ws[k] !== vs[k]);
    const carried: string[] = [];
    if (acc && w.ext) {
      const swapped = v.red !== w.red;
      const rows = acc.prepare("SELECT id, field, proposed_value pv, reviewed_at at FROM reports WHERE status = 'accepted' AND state IN ('active','vendor_changed') AND target_type = 'bout' AND target_ext = ?").all(w.ext) as { id: number; field: string; pv: string; at: string | null }[];
      for (const r of rows) {
        // round 348: one a later entry of fights.json replaced does not move: on the vendor's fight, which the entry does not name, it would stand again
        if (replacedByEntry(w.ext, r.field, r.at)) { acc.prepare("UPDATE reports SET state = 'retired' WHERE id = ?").run(r.id); audit(acc, null, "correction_superseded", `#${r.id}`, "by data/corrections/fights.json"); continue; }
        // the vendor's value is remembered afresh on the next apply (original_value cleared): the correction stands over it, as over any vendor value
        acc.prepare("UPDATE reports SET target_ext = ?, proposed_value = ?, original_value = NULL, vendor_value = NULL, state = 'active' WHERE id = ?").run(v.ext, swapped ? swapCorners(r.field, r.pv) : r.pv, r.id);
        audit(acc, null, "correction.handed_over", `report:${r.id}`, JSON.stringify({ from: w.ext, to: v.ext, field: r.field, swapped }));
        carried.push(r.field);
      }
    }
    // a difference a moved correction already settles (the correction stands over the vendor's value) is not one to look at
    const covers: Record<string, string[]> = { result: ["winner", "method"], method: ["method"], end_round: ["endRound"], rounds: ["rounds"] };
    const settled = new Set(carried.flatMap((c) => covers[c] ?? []));
    out.push({ at: now, fight: d.fight, date: d.wikiDate, vendorDate: d.vendorDate, wikiBoutId: w.id, vendorBoutId: v.id, wiki: ws, vendor: vs, differs: differs.filter((k) => !settled.has(k)), carried });
  }
  dropWikiDuplicates(main);
  if (acc && out.some((h) => h.carried.length)) applyCorrections(main, acc);
  if (file && out.length) {
    const kept = [...out, ...loadHandovers(file)].slice(0, HANDOVER_KEEP);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(kept, null, 1));
  }
  return out;
}

import type { DatabaseSync } from "node:sqlite";
import { cachedRecord, matchFor, wikiCacheDir, type CachedRecord } from "./wiki-record";

/**
 * Round 341 (the owner's option 1, 2027-01-01): held results that the fighters' own Wikipedia records give differently. Read from the page cache only;
 * nothing is fetched or changed. Both records must have the fight (this opponent, by name or a shared surname, within a day) and agree with each other; one record
 * against the supplier is listed apart, as a question. Kinds, the gravest first:
 *   winner  another winner, or a draw or no contest against a win
 *   ending  a decision held for a stoppage or the other way round, a disqualification on one side only, or a technical decision (a fight stopped early
 *           and decided on the cards) held as a full-length one
 *   round   a stoppage in another round
 *   cards   another kind of decision (unanimous, split, majority)
 * A knockout held where the records say technical knockout or retirement is not an error worth a correction: it is counted only.
 */
export type ResultKind = "winner" | "ending" | "round" | "cards";
export type ResultDiff = {
  boutId: number; ext: string | null; date: string; event: string; red: string; blue: string; kind: ResultKind; both: boolean;
  held: { winner: string | null; method: string; round: number | null };
  record: { winner: string | null; method: string; round: number | null }; pages: string[];
};
export type ResultCounts = { both: number; one: number; recordsDiffer: number; stoppageName: number };

/** decision, technical decision, stoppage, disqualification, draw or no contest; null for a method not understood */
export const endingOf = (method: string | null | undefined): "decision" | "technical" | "stoppage" | "dq" | "draw" | "nc" | null => {
  const m = (method ?? "").toUpperCase().trim();
  return /^(UD|SD|MD|PTS|DEC)\b/.test(m) ? "decision" : /^TD\b/.test(m) ? "technical" : /^(KO|TKO|RTD)\b/.test(m) ? "stoppage" : /^DQ\b/.test(m) ? "dq" : /^T?DRAW\b/.test(m) ? "draw" : /^N(C|D)\b/.test(m) ? "nc" : null;
};
type Say = { winner: number | null; ending: string; method: string; round: number | null };
function say(row: { result: string; method: string | null; round: number | null }, me: number, other: number): Say | null {
  const r = row.result.toLowerCase();
  const plain = r === "win" ? me : r === "loss" ? other : null;
  const ending = r === "draw" ? "draw" : r === "nc" || r === "no contest" ? "nc" : plain ? endingOf(row.method) : null;
  if (!ending || (plain && (ending === "draw" || ending === "nc"))) return null;
  return { winner: plain, ending, method: (row.method ?? "").toUpperCase(), round: row.round ?? null };
}

export function resultDiffs(main: DatabaseSync, dir = wikiCacheDir(), today = new Date().toISOString().slice(0, 10), counts: ResultCounts = { both: 0, one: 0, recordsDiffer: 0, stoppageName: 0 }): ResultDiff[] {
  const records = new Map<number, CachedRecord | null>();
  const titled = new Set((main.prepare("SELECT id FROM boxers WHERE wikipedia_title IS NOT NULL AND wikipedia_title <> ''").all() as { id: number }[]).map((x) => x.id));
  const recordOf = (id: number) => { if (!records.has(id)) records.set(id, titled.has(id) ? cachedRecord(main, id, dir) : null); return records.get(id)!; };
  const out: ResultDiff[] = [];
  const rows = main.prepare(`SELECT b.id, b.external_id ext, b.method, b.end_round endRound, b.winner_id w, e.date, e.name ev, r.id ri, r.name rn, u.id ui, u.name un
    FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id
    WHERE e.date < ? AND b.method IS NOT NULL AND (b.status IS NULL OR b.status NOT IN ('cancelled', 'exhibition')) ORDER BY e.date, b.id`)
    .all(today) as { id: number; ext: string | null; method: string; endRound: number | null; w: number | null; date: string; ev: string; ri: number; rn: string; ui: number; un: string }[];
  for (const b of rows) {
    const held = endingOf(b.method);
    if (!held) continue;
    const side = (me: number, other: number, name: string) => {
      const rec = recordOf(me), m = rec && matchFor(rec, b.date, name);
      const s = m ? say(m.row, me, other) : null;
      return s && rec ? { ...s, page: rec.page } : null;
    };
    const x = side(b.ri, b.ui, b.un), y = side(b.ui, b.ri, b.rn), a = x ?? y;
    if (!a) continue;
    const both = !!x && !!y;
    counts[both ? "both" : "one"]++;
    let kind: ResultKind | null = null;
    if (a.winner !== b.w) kind = "winner";
    else if (a.ending !== held) kind = "ending";
    else if (held === "stoppage" && a.round && b.endRound && a.round !== b.endRound) kind = "round";
    else if (held === "decision" && /^(UD|SD|MD)$/.test(a.method) && /^(UD|SD|MD)$/.test(b.method) && a.method !== b.method) kind = "cards";
    else if (held === "stoppage" && a.method !== b.method) counts.stoppageName++;
    if (x && y) {
      const agree = x.winner === y.winner && x.ending === y.ending && (kind !== "round" || x.round === y.round) && (kind !== "cards" || x.method === y.method);
      if (!agree) { counts.recordsDiffer++; continue; }
    }
    if (!kind) continue;
    const name = (id: number | null) => id === b.ri ? b.rn : id === b.ui ? b.un : null;
    out.push({ boutId: b.id, ext: b.ext, date: b.date, event: b.ev, red: b.rn, blue: b.un, kind, both, held: { winner: name(b.w), method: b.method, round: b.endRound },
      record: { winner: name(a.winner), method: a.method || a.ending.toUpperCase(), round: a.round }, pages: [x?.page, y?.page].filter((p): p is string => !!p) });
  }
  return out;
}

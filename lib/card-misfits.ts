import type { DatabaseSync } from "node:sqlite";

/**
 * Round 343 (the owner's option 1, 2027-01-01): held results that the supplier's own scorecards contradict. Read only. The supplier does not say which corner
 * a number belongs to and often gives the loser's first, so cards that fit the result when read the other way round are in order; what is left:
 *   kind    another kind of decision (two cards for one man and one even is a majority, one against a split)
 *   winner  the cards are level and somebody won, or one man has the cards and it is held as a draw
 *   rounds  the cards add up to more or fewer rounds than the result says were boxed
 *   mixed   the cards do not score the same number of rounds, so the cards themselves are wrong
 * A misfit says that the result or the cards are wrong, not which.
 */
export type Misfit = "kind" | "winner" | "rounds" | "mixed";

/** "116-112" as numbers; null when a card is not two scores */
export function parseCards(cards: readonly string[]): [number, number][] | null {
  const out: [number, number][] = [];
  for (const c of cards) { const m = /^\s*(\d{1,3})\s*[-–]\s*(\d{1,3})\s*$/.exec(c); if (!m) return null; out.push([Number(m[1]), Number(m[2])]); }
  return out.length ? out : null;
}
/** The rounds a card scores: the better score is ten a round, less what was taken away or a round lost by both. */
const roundsOf = ([a, b]: [number, number]) => Math.ceil(Math.max(a, b) / 10);

export function cardMisfit(method: string, endRound: number | null, cards: readonly string[]): Misfit | null {
  const v = parseCards(cards);
  const m = method.toUpperCase(), decision = /^(UD|SD|MD)$/.test(m), technical = /^(TD|TDRAW)$/.test(m), draw = /^T?DRAW$/.test(m);
  if (!v || v.length !== 3 || !(decision || technical || draw)) return null;
  const rounds = v.map(roundsOf);
  if (Math.max(...rounds) - Math.min(...rounds) > 1) return "mixed";
  const a = v.filter(([x, y]) => x > y).length, b = v.filter(([x, y]) => x < y).length, even = v.length - a - b;
  const most = Math.max(a, b);
  if (draw ? most >= 2 : most < 2) return "winner";
  if (decision && m !== (most === 3 ? "UD" : even ? "MD" : "SD")) return "kind";
  // an early end may come before its last round is scored, so one round fewer is in order there
  const n = Math.max(...rounds);
  if (endRound && n !== endRound && !((technical || draw) && n === endRound - 1)) return "rounds";
  return null;
}

export type CardMisfit = { boutId: number; ext: string | null; date: string; red: string; blue: string; winner: string | null; method: string; round: number | null; cards: string[]; why: Misfit };
export function cardMisfits(main: DatabaseSync): { compared: number; misfits: CardMisfit[] } {
  // round 344: the scores a report gives stand in for the supplier's ([]: the supplier's are known to be wrong, and there are none to compare)
  const own = (main.prepare("PRAGMA table_info(bouts)").all() as { name: string }[]).some((c) => c.name === "report_scores") ? "COALESCE(b.report_scores, b.vendor_scores)" : "b.vendor_scores";
  const rows = main.prepare(`SELECT b.id, b.external_id ext, b.method, b.end_round endRound, b.winner_id w, b.red_id ri, b.blue_id ui, ${own} s, e.date, r.name rn, u.name un
    FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id
    WHERE ${own} IS NOT NULL AND ${own} <> '[]' AND b.method IS NOT NULL AND (b.status IS NULL OR b.status NOT IN ('cancelled', 'exhibition')) ORDER BY e.date, b.id`)
    .all() as { id: number; ext: string | null; method: string; endRound: number | null; w: number | null; ri: number; ui: number; s: string; date: string; rn: string; un: string }[];
  const misfits: CardMisfit[] = [];
  let compared = 0;
  for (const b of rows) {
    let cards: unknown;
    try { cards = JSON.parse(b.s); } catch { continue; }
    if (!Array.isArray(cards) || !cards.every((c): c is string => typeof c === "string")) continue;
    compared++;
    const why = cardMisfit(b.method, b.endRound, cards);
    if (why) misfits.push({ boutId: b.id, ext: b.ext, date: b.date, red: b.rn, blue: b.un, winner: b.w === b.ri ? b.rn : b.w === b.ui ? b.un : null, method: b.method, round: b.endRound, cards, why });
  }
  return { compared, misfits };
}

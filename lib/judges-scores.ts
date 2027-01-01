import type { BoutRow } from "./types";

/**
 * Round 344 (the owner's option 1, 2027-01-01): the judges' scores as the fight page shows them, the winner's number first wherever that is known.
 *   report    the scores a report of the time gives, from a `scores` entry in data/corrections/fights.json (stored red's number first)
 *   supplier  the supplier's own. It does not say whose number is whose and gives the loser's first in about one fight in six. When every card that is
 *             not level points the same way and the decision is unanimous, majority or technical, those cards can only be the winner's, so his number goes first.
 *             A split decision's or a draw's cards point both ways: they stay in the supplier's order, and the page says the order is not known.
 * Only a fight that went to the cards has scores: a stoppage or a disqualification with scores attached was a decision before a correction.
 */
export type ShownScores = { scores: string[]; first: "red" | "blue" | null; from: "report" | "supplier" };

const pairOf = (c: string): [number, number] | null => { const m = /^\s*(\d{1,3})\s*[-–]\s*(\d{1,3})\s*$/.exec(c); return m ? [Number(m[1]), Number(m[2])] : null; };
const turned = (c: string) => c.split(/[-–]/).map((x) => x.trim()).reverse().join("-");

export function shownScores(b: Pick<BoutRow, "method" | "winnerId" | "redId" | "blueId" | "vendorScores" | "reportScores">): ShownScores | null {
  if (!b.method || !/^(UD|SD|MD|TD|DRAW|TDRAW)$/.test(b.method)) return null;
  const winner = b.winnerId === b.redId ? "red" as const : b.winnerId === b.blueId ? "blue" as const : null;
  if (b.reportScores) return b.reportScores.length ? { scores: winner === "blue" ? b.reportScores.map(turned) : b.reportScores, first: winner ?? "red", from: "report" } : null;
  const cards = b.vendorScores;
  if (!cards?.length) return null;
  const v = cards.map(pairOf);
  const a = v.filter((x) => x && x[0] > x[1]).length, z = v.filter((x) => x && x[0] < x[1]).length;
  if (!winner || !/^(UD|MD|TD)$/.test(b.method) || v.some((x) => !x) || (a > 0) === (z > 0)) return { scores: cards, first: null, from: "supplier" };
  return { scores: z ? cards.map(turned) : cards, first: winner, from: "supplier" };
}

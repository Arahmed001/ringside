import type { DatabaseSync } from "node:sqlite";
import type { BoutRow } from "./types";

/**
 * Round 344 (the owner's option 1, 2027-01-01): the judges' scores as the fight page shows them, the winner's number first wherever that is known.
 *   report    the scores a report of the time gives, from a `scores` entry in data/corrections/fights.json (stored red's number first)
 *   supplier  the supplier's own. It does not say whose number is whose and gives the loser's first in about one fight in six. When every card that is
 *             not level points the same way and the decision is unanimous, majority or technical, those cards can only be the winner's, so his number goes first.
 *             Round 345: a split decision is two cards for the winner and one for the loser, so when two point one way and one the other, the two are the
 *             winner's (62 of 62 split decisions with the third card's owner named in a report agree). A draw whose cards read the same turned round
 *             (115-113, 113-115, 114-114) is right either way, so the red corner's number can be said to come first.
 *             Any other draw stays in the supplier's order, and the page says the order is not known: Fury v Wilder is given the blue corner first.
 *   wikipedia (round 346) the scores approved from the fight's Wikipedia article (stored red's number first), where neither of the others gives any.
 * Only a fight that went to the cards has scores: a stoppage or a disqualification with scores attached was a decision before a correction.
 */
export type ShownScores = { scores: string[]; first: "red" | "blue" | null; from: "report" | "supplier" | "wikipedia"; /** the article, for "wikipedia" */ url?: string };

const pairOf = (c: string): [number, number] | null => { const m = /^\s*(\d{1,3})\s*[-–]\s*(\d{1,3})\s*$/.exec(c); return m ? [Number(m[1]), Number(m[2])] : null; };
const turned = (c: string) => c.split(/[-–]/).map((x) => x.trim()).reverse().join("-");

export function shownScores(b: Pick<BoutRow, "method" | "winnerId" | "redId" | "blueId" | "vendorScores" | "reportScores" | "wikiScores">): ShownScores | null {
  if (!b.method || !/^(UD|SD|MD|TD|DRAW|TDRAW)$/.test(b.method)) return null;
  const winner = b.winnerId === b.redId ? "red" as const : b.winnerId === b.blueId ? "blue" as const : null;
  if (b.reportScores) return b.reportScores.length ? { scores: winner === "blue" ? b.reportScores.map(turned) : b.reportScores, first: winner ?? "red", from: "report" } : null;
  const cards = b.vendorScores;
  if (!cards?.length) return b.wikiScores?.scores.length ? { scores: winner === "blue" ? b.wikiScores.scores.map(turned) : b.wikiScores.scores, first: winner ?? "red", from: "wikipedia", url: b.wikiScores.url } : null;
  const v = cards.map(pairOf);
  const a = v.filter((x) => x && x[0] > x[1]).length, z = v.filter((x) => x && x[0] < x[1]).length;
  const asGiven: ShownScores = { scores: cards, first: null, from: "supplier" };
  if (v.some((x) => !x)) return asGiven;
  if (!winner) return /DRAW$/.test(b.method) && [...cards].map((c) => c.trim()).sort().join() === cards.map(turned).sort().join() ? { scores: cards, first: "red", from: "supplier" } : asGiven;
  const split = b.method === "SD" && v.length === 3 && a + z === 3 && a > 0 && z > 0; // round 345
  if (split) return { scores: z > a ? cards.map(turned) : cards, first: winner, from: "supplier" };
  if (!/^(UD|MD|TD)$/.test(b.method) || (a > 0) === (z > 0)) return asGiven;
  return { scores: z ? cards.map(turned) : cards, first: winner, from: "supplier" };
}

/** Whether this database's fights have a column (one not yet opened by this version may lack the newest). */
export const hasBoutColumn = (main: DatabaseSync, name: string) => (main.prepare("PRAGMA table_info(bouts)").all() as { name: string }[]).some((c) => c.name === name);
/** The scores the site shows for a fight, as SQL over `b`: a report's, else the supplier's, else Wikipedia's (round 346). */
export const heldScoresSql = (main: DatabaseSync, report = "b.report_scores") =>
  `COALESCE(${[hasBoutColumn(main, "report_scores") ? report : "NULL", "b.vendor_scores", hasBoutColumn(main, "wiki_scores") ? "json_extract(b.wiki_scores, '$.scores')" : "NULL"].join(", ")})`;

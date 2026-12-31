import type { BoutRow, Method, OffRecord } from "./types";
import type { Result } from "./glance";
import { methodLabel } from "./format";
import type { T } from "./i18n/t";

/**
 * How a bout is shown (round 326). A bout in neither record (an exhibition, bare knuckle, the Team Combat League, amateur) has no winner and the method "NC" in
 * the world, so that nothing counts it; its own result is in `offRecord`, for the pages to show beside its label. Only what is SHOWN reads these: anything that
 * counts, rates or ranks keeps reading `winnerId` and `method`.
 */
type Shown = Pick<BoutRow, "winnerId" | "method" | "endRound" | "offRecord">;

export const shownResult = (b: Shown): { winnerId: number | null; method: Method | null; endRound: number | null; unscored?: true } => b.offRecord ?? b;

/** Whether there is a result to show: a method, or an exhibition known to have ended without scoring. */
export const hasShownResult = (b: Shown): boolean => { const s = shownResult(b); return s.method !== null || !!s.unscored; };

/** W, L, D or NC for one fighter; null when there is no result, or the bout was not scored. */
export function shownFor(b: Shown, fighterId: number): Result | null {
  const s = shownResult(b);
  if (s.unscored || s.method === null) return null;
  return s.method === "NC" ? "NC" : s.winnerId === null ? "D" : s.winnerId === fighterId ? "W" : "L";
}

export const offRecordLabel = (b: Pick<BoutRow, "offRecord">, t: T): string | null => {
  const k = b.offRecord?.kind;
  return !k ? null : k === "amateur" ? t("Amateur") : k === "bareKnuckle" ? t("Bare knuckle") : k === "teamCombat" ? t("Team Combat League") : t("Exhibition");
};

/** How it ended: "UD", "KO R2", "Not scored". */
export const shownHow = (b: Shown, t: T): string => { const s = shownResult(b); return s.unscored ? t("Not scored") : methodLabel(s.method, s.endRound, t); };

/** The same on one line with the label: "UD · Exhibition"; the label alone when no result is known. */
export function shownLine(b: Shown, t: T): string {
  const label = offRecordLabel(b, t);
  return !label ? shownHow(b, t) : hasShownResult(b) ? `${shownHow(b, t)} · ${label}` : label;
}

export type { OffRecord };

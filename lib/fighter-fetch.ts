import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { farDivisionFights } from "./division-far";
import { cacheFile } from "./rtd-check";
import type { StopReport } from "./stoppage-check";

/**
 * Round 270 (the owner's options 1 and 4): the fighters' own Wikipedia articles to fetch before the fight articles, so the record-table rows beside the open
 * questions fill in: first the fighters of the corner retirements read in the words and of the titles rows the last run listed (round 268's record
 * backing), then those of the fights held in a division far from both fighters' own that have no source yet (a record table's notes can give one). Only
 * the titles the site keeps on the fighters' profiles (`wikipedia_title`), never a guess; those already cached or remembered as missing are left out.
 */
export const FIGHTER_FETCH_MAX = 200;
export const FIGHTER_FETCH_CAP = 1000;
export function fighterArticlesToFetch(main: DatabaseSync, cacheDir: string, last: StopReport | null, missing: Set<string>): { titles: string[]; why: Record<string, number> } {
  const titleOf = main.prepare("SELECT r.wikipedia_title rt, u.wikipedia_title ut FROM bouts b JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id WHERE b.id = ?");
  const seen = new Set<string>(), titles: string[] = [], why: Record<string, number> = { corner: 0, titles: 0, division: 0 };
  const add = (t: string | null | undefined, kind: string) => {
    if (!t || seen.has(t)) return;
    seen.add(t);
    if (missing.has(t) || fs.existsSync(cacheFile(cacheDir, t))) return;
    titles.push(t); why[kind]++;
  };
  const ofBout = (id: number, kind: string) => { const r = titleOf.get(id) as { rt: string | null; ut: string | null } | undefined; add(r?.rt, kind); add(r?.ut, kind); };
  for (const f of last?.differ ?? []) if (f.says === "RTD" && f.round) ofBout(f.boutId, "corner");
  for (const f of last?.titles?.differ ?? []) ofBout(f.boutId, "titles");
  const sourced = new Set((last?.divisions?.listed ?? []).filter((d) => d.source).map((d) => d.boutId));
  for (const f of farDivisionFights(main).fights) if (!sourced.has(f.id)) { add(f.rt, "division"); add(f.ut, "division"); }
  return { titles, why };
}

import { DIVISIONS_HEAVIEST_FIRST } from "./divisions";
import { rankedBoxers } from "./rankings";
import type { World } from "./world";

/**
 * Round 244 (the owner's option 5, 2026-12-22): how many ranked fighters have a picture, per division, and where the pictures came from, with the ranked
 * fighters still shown as a drawn portrait, so the next search for pictures can start from the names that matter.
 */
export type PhotoSource = "commons" | "promoter" | "body" | "news" | "recorded" | "none";
export const SOURCES: PhotoSource[] = ["commons", "promoter", "body", "news", "recorded", "none"];

export function sourceOf(b: { photoUrl: string | null; photoCredit: { source?: string } | null }): PhotoSource {
  if (!b.photoUrl) return "none";
  const s = b.photoCredit?.source ?? "";
  if (/wikimedia commons/i.test(s)) return "commons";
  if (/^promoter/i.test(s)) return "promoter";
  if (/^sanctioning body/i.test(s)) return "body"; // round 246
  if (/^news/i.test(s)) return "news";
  return "recorded"; // put on by an editor (/review/photos), with its licence or permission
}

export interface CoverageRow { division: string; sex: "male" | "female"; ranked: number; withPhoto: number; by: Record<PhotoSource, number>; missing: { slug: string; name: string; rank: number }[] }

export function photoCoverage(w: World, top = 25): { rows: CoverageRow[]; totals: { ranked: number; withPhoto: number; by: Record<PhotoSource, number> }; allFighters: { total: number; withPhoto: number } } {
  const zero = (): Record<PhotoSource, number> => ({ commons: 0, promoter: 0, body: 0, news: 0, recorded: 0, none: 0 });
  const rows: CoverageRow[] = [];
  const totals = { ranked: 0, withPhoto: 0, by: zero() };
  for (const sex of ["male", "female"] as const) for (const d of DIVISIONS_HEAVIEST_FIRST) {
    const list = rankedBoxers(w, d.name, sex).slice(0, top);
    if (!list.length) continue;
    const row: CoverageRow = { division: d.name, sex, ranked: list.length, withPhoto: 0, by: zero(), missing: [] };
    list.forEach((b, i) => {
      const s = sourceOf(b);
      row.by[s]++; totals.by[s]++;
      if (s === "none") row.missing.push({ slug: b.slug, name: b.name, rank: i + 1 }); else { row.withPhoto++; totals.withPhoto++; }
    });
    totals.ranked += list.length;
    rows.push(row);
  }
  return { rows, totals, allFighters: { total: w.boxers.length, withPhoto: w.boxers.filter((b) => b.photoUrl).length } };
}

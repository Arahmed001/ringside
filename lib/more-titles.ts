import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

/**
 * Round 332: the other titles of a fight. A unification is for two to five belts, and the importer kept only the first, so the others stayed with the old champion.
 * The import now stores the rest (`bouts.more_titles`, a JSON list). data/corrections/more-titles.json holds them for the fights loaded before that, read from
 * the supplier's own pages in the cache, so a database already loaded (the live one) needs no new fetch. Filled only where a fight has a title and no list.
 */
export const moreTitlesFile = () => process.env.MORE_TITLES ?? path.join(process.cwd(), "data", "corrections", "more-titles.json");

export function parseTitles(raw: unknown): string[] | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try { const l = JSON.parse(raw) as unknown; return Array.isArray(l) && l.length && l.every((x) => typeof x === "string") ? l as string[] : undefined; } catch { return undefined; }
}

/** Fights (external id) to the titles after the first. Returns how many fights were filled. */
export function fillMoreTitles(db: DatabaseSync, file = moreTitlesFile()): number {
  if (!fs.existsSync(file)) return 0;
  const list = JSON.parse(fs.readFileSync(file, "utf8")) as { fights: Record<string, string[]> };
  const put = db.prepare("UPDATE bouts SET more_titles = ? WHERE external_id = ? AND title IS NOT NULL AND more_titles IS NULL");
  let n = 0;
  for (const [id, titles] of Object.entries(list.fights)) if (parseTitles(JSON.stringify(titles))) n += Number(put.run(JSON.stringify(titles), id).changes);
  return n;
}

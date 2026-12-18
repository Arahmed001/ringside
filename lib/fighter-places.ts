import type { DatabaseSync } from "node:sqlite";
import { canonicalCountry, countryCode } from "./format";

export interface FighterPlaced { id: number; name: string; qid: string; country: string }

/**
 * Fighters stored with the country "Unknown" (the supplier gave none) whose linked Wikidata person names a country of citizenship: that country, in the
 * one spelling the site uses. Only a country the site can name (an ISO country or a home nation) is taken; a fighter with a country is never touched.
 * Runs after every load and in `npm run fight-corrections`, so a supplier update that writes "Unknown" again is filled again; a fighter whose link is
 * taken back keeps "Unknown" from the next update on.
 */
export function countriesFromWikidata(db: DatabaseSync): FighterPlaced[] {
  const rows = db.prepare(`SELECT b.id, b.name, w.qid, w.country FROM boxers b JOIN wikidata_boxers w ON w.qid = b.wikidata_id
    WHERE (b.country IS NULL OR trim(b.country) = '' OR b.country = 'Unknown') AND w.country IS NOT NULL AND trim(w.country) <> ''`).all() as { id: number; name: string; qid: string; country: string }[];
  const set = db.prepare("UPDATE boxers SET country = ? WHERE id = ?");
  const HOME = new Set(["England", "Scotland", "Wales", "Northern Ireland"]);
  const out: FighterPlaced[] = [];
  for (const r of rows) {
    const c = canonicalCountry(r.country);
    if (!countryCode(c) && !HOME.has(c)) continue;
    set.run(c, r.id);
    out.push({ id: r.id, name: r.name, qid: r.qid, country: c });
  }
  return out;
}

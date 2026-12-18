import type { DatabaseSync } from "node:sqlite";
import { canonicalCountry, countryCode } from "./format";
import { plain } from "./importers/wikipedia-champions";
import { COUNTRY_ALIASES } from "./nationalities";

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
  const out: FighterPlaced[] = [];
  for (const r of rows) {
    const c = placeable(r.country);
    if (!c) continue;
    set.run(c, r.id);
    out.push({ id: r.id, name: r.name, qid: r.qid, country: c });
  }
  return out;
}

const HOME = new Set(["England", "Scotland", "Wales", "Northern Ireland"]);
/** A country in the one spelling the site uses, when it is one the site can name (an ISO country or a home nation); otherwise null. */
export function placeable(raw: string): string | null {
  const c = canonicalCountry(raw);
  return countryCode(c) || HOME.has(c) ? c : null;
}

const HOME_WORDS: Record<string, string> = { english: "England", scottish: "Scotland", welsh: "Wales", "northern irish": "Northern Ireland" };
/** "Mexican", "Puerto Rican", "Mexico" to the country; a fighter keeps a home nation ("Welsh" is Wales). Null for a word the site cannot place. */
export function nationalityWord(word: string): string | null {
  const k = word.trim().toLowerCase().replace(/\s+/g, " ");
  if (!k) return null;
  return HOME_WORDS[k] ?? (COUNTRY_ALIASES[k] ? placeable(COUNTRY_ALIASES[k]) : placeable(word.trim()));
}

/** Two nationalities written as one ("Mexican-American", "British/Nigerian", "Ghanaian and British"): a person with two, so neither is taken. */
const TWO = /[-/,;&+–]|\band\b/i;
const NOT_NATION = /\b(?:former|retired|professional|amateur|world|champion|olympic|olympian|undefeated|unbeaten|southpaw)\b/gi;

export interface ArticleCountry { country: string; from: "infobox" | "lead"; quote: string }
/**
 * The country a Wikipedia boxer article gives its subject: the infobox's `nationality`, else the opening sentence's "is a Mexican professional boxer".
 * Only one nationality, plainly written, that the site can name. Nothing is taken when either place names a nationality the site cannot read or two
 * of them, or when the two places disagree. The birthplace is never used: where a boxer was born is not always the nation he fights for.
 */
export function countryFromArticle(wikitext: string): ArticleCountry | null {
  const leadAt = wikitext.search(/^'''/m);
  const head = leadAt >= 0 ? wikitext.slice(0, leadAt) : wikitext;
  let box: ArticleCountry | null = null, lead: ArticleCountry | null = null;
  const nat = /^\s*\|\s*nationality\s*=(.*)$/im.exec(head);
  const natText = nat ? plain(nat[1]) : "";
  if (natText) {
    const c = TWO.test(natText) ? null : nationalityWord(natText);
    if (!c) return null;
    box = { country: c, from: "infobox", quote: `nationality = ${natText}` };
  }
  if (leadAt >= 0) {
    const sentence = plain(/^'''.*$/m.exec(wikitext.slice(leadAt))![0]).split(/(?<=[a-z)\]])\.\s/)[0];
    const m = /\b(?:is|was) an? ([^.]*?)\bboxer\b/.exec(sentence);
    const words = m ? m[1].replace(NOT_NATION, " ").replace(/\s+/g, " ").trim() : "";
    if (words) {
      const c = TWO.test(words) ? null : nationalityWord(words);
      if (!c) return null;
      lead = { country: c, from: "lead", quote: sentence.length > 220 ? `${sentence.slice(0, 217)}...` : sentence };
    }
  }
  if (box && lead && box.country !== lead.country) return null;
  return box ?? lead;
}

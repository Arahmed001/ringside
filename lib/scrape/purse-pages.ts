import type { DatabaseSync } from "node:sqlite";
import type { ResearchFact } from "../research/types";
import { prosePurses } from "./purses";
import { publishedDate } from "./weighins";
import { candidatesOnPage } from "./weighins-prose";

/** The purse claims one article gives, for bouts in the database from ten days before the article to three weeks after it (purses are reported fight week and after). */
export function purseClaimsFromPage(db: DatabaseSync, page: { url: string; html: string; text: string; site: string; accessedAt: string }): { claims: ResearchFact[]; lines: number; unmatched: string[]; skipped?: string } {
  const published = publishedDate(page.html);
  if (!published) return { claims: [], lines: 0, unmatched: [], skipped: "no publication date on the page" };
  const found = prosePurses(page.text, candidatesOnPage(db, page.text, published, 10, 21));
  const claims: ResearchFact[] = found.map((p) => ({
    kind: "purse", event: { name: `${p.bout.red} vs ${p.bout.blue}`, date: p.bout.date, fighters: [p.bout.red, p.bout.blue] },
    fighter: p.fighter, values: { [p.key]: p.usd }, basis: "reported", source: page.site, sourceUrl: page.url, quote: p.quote, accessedAt: page.accessedAt,
    note: `read from the article's prose (published ${published})`, agent: "scraper:purses",
  }));
  return { claims, lines: found.length, unmatched: [] };
}

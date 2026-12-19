import type { ResearchFact } from "../research/types";

/**
 * The claims file a scrape run writes for one site. A full run reads every page the sitemaps list, so what it found is the whole file. A partial run
 * (`--since`, `--limit`) reads only some pages: it used to write only those, and so erased every claim from the pages it did not read (round 211: a
 * `--since 2026-11-15` run left 2 of 1,634 claims). A partial run now keeps the earlier claims from pages it did not read and replaces those from the
 * pages it read, so reading a page again with a better reader still drops what that page no longer gives.
 */
export function inboxClaims(earlier: ResearchFact[], read: Set<string>, found: ResearchFact[], partial: boolean): ResearchFact[] {
  if (!partial) return found;
  return [...earlier.filter((c) => !c.sourceUrl || !read.has(c.sourceUrl)), ...found];
}

/** The claims in a .jsonl file's text, one per line; blank lines are skipped. */
export const parseInbox = (text: string): ResearchFact[] => text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as ResearchFact);

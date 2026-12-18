/**
 * Countries for fighters who have none, read from their Wikipedia article.
 *   npm run countries:wikipedia [-- --database PATH] [--write]
 * For every fighter stored as "Unknown" with an article (their own Wikipedia title, or the one their Wikidata person links), reads the article
 * (one request at a time, cached in data/research/cache/wikipedia) and prints the country it gives: the infobox's nationality, else the opening
 * sentence's "is a Mexican professional boxer" (lib/fighter-places.ts, `countryFromArticle`). With --write the found ones are added to
 * data/corrections/fighters.json as `country` entries, to be read and committed by the owner; nothing reaches the database until
 * `npm run fight-corrections` (or the next load) applies them. Needs WIKIMEDIA_CONTACT. The database is DATABASE_PATH (or data/ringside.db).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { countryFromArticle } from "../lib/fighter-places";
import { fighterCorrectionsFile, loadFighterCorrections, type FighterCorrection } from "../lib/fighter-merge";
import { fetchPage } from "../lib/importers/wikipedia-champions";

const argv = process.argv.slice(2);
const flag = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const dbPath = (flag("database") ?? process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "ringside.db")).replace(/^~(?=\/)/, os.homedir());
const today = new Date().toISOString().slice(0, 10);

(async () => {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const hasWd = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'wikidata_boxers'").get();
  const rows = db.prepare(`SELECT b.external_id ext, b.name, coalesce(nullif(trim(b.wikipedia_title), ''), ${hasWd ? "w.enwiki" : "NULL"}) title FROM boxers b
    ${hasWd ? "LEFT JOIN wikidata_boxers w ON w.qid = b.wikidata_id" : ""}
    WHERE (b.country IS NULL OR trim(b.country) = '' OR b.country = 'Unknown') ORDER BY b.name`).all() as { ext: string; name: string; title: string | null }[];
  db.close();
  const existing = loadFighterCorrections();
  const done = new Set(existing.filter((c) => c.country).map((c) => c.country));
  const withPage = rows.filter((r) => r.title);
  console.log(`${rows.length} fighter(s) with no country; ${withPage.length} with a Wikipedia article.`);
  const found: FighterCorrection[] = [];
  for (const r of withPage) {
    if (done.has(r.ext)) { console.log(`  ${r.name}: already in ${path.basename(fighterCorrectionsFile())}`); continue; }
    let page;
    try { page = await fetchPage(r.title!, { cacheDir: path.join(process.cwd(), "data", "research", "cache", "wikipedia"), gapMs: 1000 }); }
    catch (e) { console.log(`  ${r.name}: could not read "${r.title}": ${(e as Error).message}`); continue; }
    const c = countryFromArticle(page.wikitext);
    if (!c) { console.log(`  ${r.name}: the article gives no single country the site can name`); continue; }
    const source = `https://en.wikipedia.org/w/index.php?title=${encodeURIComponent(page.page)}&oldid=${page.revision}`;
    console.log(`  ${r.name}: ${c.country} (${c.from}: "${c.quote}")`);
    found.push({ country: r.ext, to: c.country, source, reason: `Wikipedia, ${c.from === "infobox" ? "the infobox" : "the opening sentence"}: "${c.quote}"`, decided: `owner, ${today}` });
  }
  if (argv.includes("--write") && found.length) {
    const file = fighterCorrectionsFile();
    fs.writeFileSync(file, `${JSON.stringify([...existing, ...found], null, 2)}\n`);
    console.log(`${found.length} entr${found.length === 1 ? "y" : "ies"} added to ${file}: read them, then commit; npm run fight-corrections applies them.`);
  } else if (found.length) console.log("Run again with --write to add these to data/corrections/fighters.json.");
})();

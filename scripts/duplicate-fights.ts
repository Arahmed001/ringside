/**
 * The same fight listed twice.
 *   npm run duplicates [-- --database PATH] [--days 7] [--json]   read-only: every pair of fighters who meet twice within a week, each copy's card,
 *                                                                  result and what hangs on it, and whether data/corrections/fights.json covers it
 *   npm run fight-corrections [-- --database PATH]                 applies data/corrections/fighters.json (profiles merged), then fights.json and the importer's rule for copies stored on
 *                                                                  different nights, now, and recomputes the ratings (loads and updates
 *                                                                  apply it by themselves; this is for a database already loaded, such as the live one)
 * The database is DATABASE_PATH (or data/ringside.db) unless --database is given.
 */
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applyFightCorrections, findDuplicateFights, loadFightCorrections, mergeStoredDuplicates } from "../lib/fight-corrections";
import { applyFighterCorrections, loadFighterCorrections } from "../lib/fighter-merge";

const argv = process.argv.slice(2);
const flag = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const has = (k: string) => argv.includes(`--${k}`);
const dbPath = (flag("database") ?? process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "ringside.db")).replace(/^~(?=\/)/, os.homedir());

(async () => {
  const list = loadFightCorrections();
  if (has("apply")) {
    process.env.DATABASE_PATH = dbPath;
    const { getDb } = await import("../lib/db"); // opened the usual way (busy timeout, the schema up to date)
    const { recomputeRatings } = await import("../lib/ingest");
    const { bumpDbVersion } = await import("../lib/db");
    const db = await getDb();
    const fighters = loadFighterCorrections(), f = applyFighterCorrections(db, fighters);
    const { fillMoreTitles } = await import("../lib/more-titles"), titlesFilled = fillMoreTitles(db); // round 332
    // round 334: the titles of the fights added from Wikipedia, from the notes kept with their approvals
    const { accountsDbIfAny } = await import("../lib/accounts/store"), { fillRecordTitles } = await import("../lib/record-titles");
    const noted = fillRecordTitles(db, accountsDbIfAny(), new Set(list.filter((c) => c.titles).map((c) => c.titles!)));
    // round 346: the scores approved from Wikipedia stood among the supplier's; moved to their own place first, so that an entry about a fight the supplier gives none for applies
    const { separateApprovedScores } = await import("../lib/watch/fight-scores"), accounts = accountsDbIfAny();
    const wikiScores = accounts ? separateApprovedScores(db, accounts) : 0;
    const r = applyFightCorrections(db, list);
    const { applyCorrections } = await import("../lib/accounts/corrections");
    applyCorrections(db); // round 348: a correction made by hand after an entry was decided stands over it
    // round 317: two profiles merged may have held one fight twice, once from Wikipedia: the supplier's copy stays, corrections move to it, differences go to
    // /review/handover (as after a load), and the cards that are left empty go
    const { handOver } = await import("../lib/watch/handover"), { dropWikiDuplicates } = await import("../lib/watch/history");
    const handed = handOver(db, accountsDbIfAny());
    const merged = mergeStoredDuplicates(db);
    dropWikiDuplicates(db);
    const { markExcess } = await import("../lib/watch/results"); // round 330: a result put in may take a fighter past the supplier's total
    const newlyDisputed = markExcess(db, r.touched);
    const { clearSettledMarks } = await import("../lib/in-records");
    const settled = clearSettledMarks(db);
    const { rereadWikiPlaces, placeStoredCards, fixCardCountries, placeUkNations, placeListedUkCards } = await import("../lib/card-places");
    const reread = rereadWikiPlaces(db); // round 354
    const placed = placeStoredCards(db);
    const countries = fixCardCountries(db);
    const ukListed = placeListedUkCards(db);
    const ukNations = placeUkNations(db);
    const { countriesFromWikidata } = await import("../lib/fighter-places");
    const nations = countriesFromWikidata(db);
    recomputeRatings(db);
    bumpDbVersion();
    console.log(`${fighters.filter((c) => c.merge).length} profile merge(s) in data/corrections/fighters.json: ${f.merged.length} merged now.`);
    for (const m of f.merged) console.log(`  ${m.name}: ${m.from} merged into ${m.into} (${m.fights} fight(s) moved)`);
    for (const x of f.unlinked) console.log(`  unlinked: ${x}`);
    for (const x of f.cleared) console.log(`  cleared: ${x}`);
    for (const x of f.placed) console.log(`  country: ${x}`);
    for (const x of f.renamed ?? []) console.log(`  rename: ${x}`);
    for (const x of f.born ?? []) console.log(`  born: ${x}`);
    for (const x of f.debut ?? []) console.log(`  debut: ${x}`);
    for (const x of f.deaths ?? []) console.log(`  died: ${x}, the death date Wikidata gives`);
    if (f.women) console.log(`  women: ${f.women} profile(s) set to female`);
    if (f.womenByRule?.length) console.log(`  women by the rule (every opponent is a woman; one who is a man needs looking at): ${f.womenByRule.length} profile(s) set to female`);
    for (const x of f.womenByRule ?? []) console.log(`  women by the rule: ${x}`);
    for (const x of f.split ?? []) console.log(`  split: ${x}`);
    for (const w of [...f.waiting, ...f.refused]) console.log(`  ${w}`);
    if (settled.length) console.log(`  record corrections: ${settled.length} fighter(s) no longer marked disputed (the held fights that count fit the supplier's total)`);
    console.log(`${list.length} correction(s) in data/corrections/fights.json: ${r.dropped} copy(ies) removed, ${r.fightsMoved} fight(s) moved off ${r.cardsMoved} card(s), ${r.resultsSet} result(s) set, ${r.notHeld} fight(s) marked as never held, ${r.removed ?? 0} fight(s) with the wrong fighter removed, ${r.cardsRedated} card date(s) changed, ${r.cardsPlaced} card place(s) changed; ratings recomputed.`);
    if (newlyDisputed) console.log(`  record corrections: ${newlyDisputed} fighter(s) newly marked disputed (the held fights come to more than the supplier's total)`);
    if (noted.set) console.log(`  record corrections: ${noted.set} fight(s) added from Wikipedia given the titles their records name`);
    if (noted.unclear.length) console.log(`  record corrections: ${noted.unclear.length} fight(s) added from Wikipedia whose note is not plain (given no title; a "titles" entry can):`);
    for (const x of noted.unclear) console.log(`    ${x}`);
    if (titlesFilled) console.log(`  record corrections: ${titlesFilled} fight(s) given the other titles at stake`);
    if (wikiScores) console.log(`  record corrections: ${wikiScores} fight(s) whose approved Wikipedia scores stood among the supplier's: now shown as Wikipedia's`);
    if (r.scoresSet) console.log(`  record corrections: ${r.scoresSet} fight(s) given the judges' scores a report gives`);
    if (r.refereesSet) console.log(`  record corrections: ${r.refereesSet} fight(s) whose referee was another fight's set right`);
    if (r.titlesSet) console.log(`  record corrections: ${r.titlesSet} fight(s) whose titles were wrong set right`);
    for (const w of r.waiting) console.log(`  waiting: ${w}`);
    console.log(`${handed.length} fight(s) from Wikipedia that the supplier also holds removed (${handed.filter((h) => h.differs.length).length} told differently: /review/handover; ${handed.reduce((n, h) => n + h.carried.length, 0)} correction(s) moved)`);
    for (const h of handed) console.log(`  ${h.fight} (${h.date})`);
    console.log(`${merged.length} more fight(s) listed twice merged by the importer's rule (a day apart, or a week when a result tells the copies apart):`);
    for (const m of merged) console.log(`  ${m.fighters} (${m.date}): kept ${m.kept}, removed ${m.dropped.join(", ")}`);
    console.log(`${reread.length} card(s) from Wikipedia with a state or a town for a country read again:`);
    for (const c of reread.slice(0, 200)) console.log(`  place read again: ${c.name}: "${c.from}" -> ${c.to}`);
    console.log(`${placed.length} card(s) with no country placed from their own text or their city:`);
    for (const c of placed) console.log(`  ${c.name}: "${c.from}" -> ${c.city}, ${c.country}`);
    console.log(`${countries.length} card(s) with a wrong country put right (Georgia for a US Georgia city, a two-letter code):`);
    for (const c of countries) console.log(`  ${c.name}: ${c.city}, ${c.from} -> ${c.country}`);
    console.log(`${ukListed.length} "United Kingdom" card(s) placed from data/corrections/uk-places.json (a venue as the city, a town):`);
    for (const c of ukListed) console.log(`  ${c.name}: ${c.from} -> ${c.city}, ${c.country}`);
    console.log(`${ukNations.length} "United Kingdom" card(s) put in the nation their city's other cards name:`);
    for (const c of ukNations) console.log(`  ${c.name}: ${c.city} -> ${c.nation}`);
    console.log(`${nations.length} fighter(s) with no country given their Wikidata country:`);
    for (const x of nations) console.log(`  ${x.name}: ${x.country} (Wikidata ${x.qid})`);
    if (!f.merged.length && !(f.split ?? []).length && !f.unlinked.length && !f.cleared.length && !f.placed.length && !(f.renamed ?? []).length && !(f.born ?? []).length && !(f.debut ?? []).length && !(f.deaths ?? []).length && !f.women && !(f.womenByRule ?? []).length && !settled.length && !noted.set && !titlesFilled && !r.titlesSet && !r.dropped && !r.removed && !r.notHeld && !r.cardsMoved && !r.resultsSet && !r.cardsRedated && !r.cardsPlaced && !handed.length && !merged.length && !placed.length && !countries.length && !ukListed.length && !ukNations.length && !nations.length) console.log("  (nothing to do: already applied, or the fights are not in this database)");
    return;
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const days = Number(flag("days") ?? 7);
  const pairs = findDuplicateFights(db, days, list);
  if (has("json")) { console.log(JSON.stringify(pairs, null, 1)); return; }
  console.log(`${pairs.length} pair(s) of fighters meet twice within ${days} day(s) (${dbPath}):`);
  for (const p of pairs) {
    console.log(`\n${p.red} v ${p.blue}${p.corrected ? "   [covered by data/corrections/fights.json]" : ""}`);
    for (const c of p.copies) {
      const att = Object.entries(c.attached).map(([t, n]) => `${t} ${n}`).join(", ");
      console.log(`  ${c.date}  ${c.card} (${c.city ?? "?"}, ${c.fightsOnCard} fight(s) on the card)  ${c.result}${att ? `  [${att}]` : ""}\n             fight ${c.ext}  card ${c.cardExt}`);
    }
  }
})().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });

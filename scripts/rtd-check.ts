/**
 * npm run rtd:check [-- --cache-dir DIR] [--fetch]   corner retirements whose round Wikipedia's prose counts differently (round 250, option 5; round 251, option 4),
 *                                                    and from round 253 KO or TKO as the words tell it (stoppage-check.json beside it)
 *
 * --fetch-max N (round 255): at most N fight article titles a run (500 by default), the retirements' first, then title fights, then fights between two
 *   fighters with articles, newest first; from round 257 the fights with an open question (retirement round, KO/TKO/DQ, a decision without scores) first. The titles the cached fighter articles link to come before any guess: those exist.
 * --fetch (round 251): first fetches each retirement's own fight article ("A vs. B", either way round) into the page cache, one request a second; titles
 * Wikipedia does not have are remembered (_missing-fight-articles.json in the cache) and not asked for again. Needs WIKIMEDIA_CONTACT.
 *
 * Reads the articles from the page cache only (no network: the nightly history and results runs keep it filled), prints the fights where the round just
 * finished, as the article's prose tells it, differs from the round held, and saves the list beside the accounts database (rtd-check.json). It changes
 * nothing: correct a fight from its page ("Correct this fight") where the source is good.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { accountsDb, accountsDbIfAny, accountsPath } from "../lib/accounts/store";
import { fightArticleChanges, proposeFightArticles } from "../lib/watch/fight-articles";
import { proposeScores, readScores } from "../lib/watch/fight-scores";
import { proposeReferees, readReferees } from "../lib/watch/fight-referee";
import { FETCH_CAP, FETCH_MAX, checkRetirements, fightArticlesToFetch, fightIndex, forgetFightIndex, rtdCheckPath } from "../lib/rtd-check";
import { fetchPage } from "../lib/importers/wikipedia-champions";
import { checkStoppages, stoppagePath } from "../lib/stoppage-check";
import { boxCorrectionsToRecheck } from "../lib/correction-audit";

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };
const dbPath = process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "ringside.db");
const db = new DatabaseSync(dbPath, { readOnly: true });
const cacheDir = path.resolve(arg("cache-dir") ?? path.join(path.dirname(dbPath), "wikipedia-cache"));
if (!fs.existsSync(cacheDir)) { console.error(`no page cache at ${cacheDir} (give --cache-dir)`); process.exit(2); }
void (async () => {
let fetched: { found: number; missing: number } | undefined;
if (process.argv.includes("--fetch")) {
  if (!process.env.WIKIMEDIA_CONTACT) { console.error("--fetch needs WIKIMEDIA_CONTACT (sent to Wikimedia with every request)"); process.exit(2); }
  const missingFile = path.join(cacheDir, "_missing-fight-articles.json");
  const missing = new Set<string>((() => { try { return JSON.parse(fs.readFileSync(missingFile, "utf8")) as string[]; } catch { return []; } })());
  // round 255 (option 3): beyond the retirements, at most --fetch-max titles a run (500 by default: under ten minutes at one a second)
  const max = arg("fetch-max") !== undefined ? Number(arg("fetch-max")) : FETCH_MAX;
  if (!Number.isInteger(max) || max < 0) { console.error("--fetch-max takes a whole number"); process.exit(2); }
  // round 260 (option 5): a larger run is allowed up to 2,000 (about 35 minutes at one a second); more is refused, to stay a polite client
  if (max > FETCH_CAP) { console.error(`--fetch-max is at most ${FETCH_CAP} a run (one request a second)`); process.exit(2); }
  const todo = fightArticlesToFetch(db, cacheDir, missing, max);
  console.log(`fetching up to ${todo.length} fight articles (one a second)…`);
  let got = 0;
  for (const title of todo) {
    try { await fetchPage(title.replace(/ /g, "_"), { cacheDir, gapMs: 1000 }); got++; }
    catch (e) { if (/has no page/.test((e as Error).message)) missing.add(title); else { console.error(`stopped: ${(e as Error).message}`); break; } }
  }
  fs.writeFileSync(missingFile, JSON.stringify([...missing].sort()));
  forgetFightIndex(cacheDir); // the articles just fetched are read by the checks below
  fetched = { found: got, missing: missing.size };
  console.log(`${got} fight articles found; ${missing.size} titles Wikipedia does not have (remembered).`);
}
// round 256 (option 3): judges' scores of decisions held without them, into the queue (an administrator approves); the held ones compared
const sc = readScores(db, cacheDir);
const scStored = proposeScores(accountsDb(), sc);
for (const f of sc.missing.slice(0, 20)) console.log(`  SCORES #${f.boutId} ${f.red} v ${f.blue} (${f.date}): ${f.says}`);
for (const f of sc.differ.slice(0, 20)) console.log(`  SCORES DIFFER #${f.boutId} ${f.red} v ${f.blue} (${f.date}): held ${f.held}; the article ${f.says}${f.likely ? ` — LIKELY WRONG: ${f.likely}` : ""}`);
console.log(`judges' scores: ${sc.missing.length} found for decisions held without them (${scStored.added} new in the queue); ${sc.agree.length + sc.differ.length} held compared, ${sc.differ.length} differ.`);
// round 257 (option 5): referees of fights held without one, into the queue; a different held referee is listed
const rf = readReferees(db, cacheDir);
const rfStored = proposeReferees(accountsDb(), rf);
for (const f of rf.missing.slice(0, 20)) console.log(`  REFEREE #${f.boutId} ${f.red} v ${f.blue} (${f.date}): ${f.name}`);
for (const f of rf.differ.slice(0, 20)) console.log(`  REFEREE DIFFERS #${f.boutId} ${f.red} v ${f.blue} (${f.date}): held ${f.held}; the article ${f.name}`);
console.log(`referees: ${rf.missing.length} found for fights held without one (${rfStored.added} new in the queue); ${rf.agree.length + rf.differ.length} held compared, ${rf.differ.length} differ.`);
// round 256 (option 1): fights the site does not hold, from their own article and a fighter's record, into the Wikipedia-records queue (an administrator approves)
const fa = fightArticleChanges(db, accountsDbIfAny(), cacheDir);
const faStored = proposeFightArticles(accountsDb(), fa); // round 259: always, so waiting ones it no longer gives are withdrawn
for (const c of fa.changes.slice(0, 20)) console.log(`  NEW ${c.label}`);
for (const x of fa.refused.slice(0, 10)) console.log(`  not proposed: ${x.fight}: ${x.reason}`);
console.log(`fight articles: ${fa.read} read; ${fa.changes.length} fights we do not hold proposed${faStored ? ` (${faStored.added} new, ${faStored.unchanged + faStored.updated} already waiting)` : ""}; ${fa.refused.length} not proposed.`);
// round 256 (option 5): how far the fetching has got: fight articles cached, and linked and guessed titles still to fetch
const left: { linked: number; dropped?: number } = { linked: 0 };
const leftAll = fightArticlesToFetch(db, cacheDir, new Set<string>((() => { try { return JSON.parse(fs.readFileSync(path.join(cacheDir, "_missing-fight-articles.json"), "utf8")) as string[]; } catch { return []; } })()), Number.MAX_SAFE_INTEGER, left);
const articles = { cached: fightIndex(cacheDir).size, linkedLeft: left.linked, guessedLeft: leftAll.length - left.linked, dropped: left.dropped ?? 0 };
console.log(`fight articles cached: ${articles.cached}; still to fetch: ${articles.linkedLeft} linked, ${articles.guessedLeft} guessed (open questions first); ${articles.dropped} guesses dropped (the pair missed twice).`);
// round 258 (option 2): corrections already made from a box that was another fight's
const accForRecheck = accountsDbIfAny();
const recheck = accForRecheck ? boxCorrectionsToRecheck(db, accForRecheck, cacheDir) : [];
for (const x of recheck) console.log(`  RECHECK correction #${x.id} on #${x.boutId} ${x.red} v ${x.blue} (${x.date}): ${x.field} -> ${x.value}; ${x.why}\n    "${x.quote.slice(0, 200)}"`);
console.log(`corrections made from a summary box: ${recheck.length} to look at again (another fight's box).`);
// round 259 (option 5): what the stricter readers withdrew from the queue
const withdrawn = { fights: faStored.superseded, scores: scStored.superseded, referees: rfStored.superseded };
console.log(`withdrawn from the queue (the readers no longer give them): ${withdrawn.fights} fights, ${withdrawn.scores} judges' scores, ${withdrawn.referees} referees.`);
const r = { ...checkRetirements(db, cacheDir), ...(fetched ? { fetched } : {}), articles, recheck, withdrawn };
for (const f of r.differ) console.log(`  #${f.boutId} ${f.date} ${f.red} v ${f.blue}: held RTD ${f.held}; ${f.article.replace(/_/g, " ")} (${f.origin}) says the round just finished was ${f.says}\n    "${f.sentence.slice(0, 220)}"`);
const file = rtdCheckPath(accountsPath());
fs.writeFileSync(file, JSON.stringify(r, null, 1));
// round 253 (the owner's option 4): KO or TKO, from the same articles; its own file, shown on the same tab
const st = { at: r.at, ...checkStoppages(db, cacheDir) };
for (const f of st.differ.slice(0, 40)) console.log(`  #${f.boutId} ${f.date} ${f.red} v ${f.blue}: held ${f.held}; ${f.article.replace(/_/g, " ")} (${f.origin}) says ${f.says}\n    "${f.sentence.slice(0, 220)}"`);
if (st.differ.length > 40) console.log(`  … and ${st.differ.length - 40} more (all on the Retirement rounds tab)`);
// round 254 (option 3): disqualifications
const dq = st.dq!;
for (const f of dq.differ.slice(0, 20)) console.log(`  DQ #${f.boutId} ${f.date} ${f.red} v ${f.blue}: held ${f.held}; ${f.article.replace(/_/g, " ")} (${f.origin}) says ${f.says}\n    "${f.sentence.slice(0, 220)}"`);
// round 255 (option 4): the summary boxes' winner and round
const bx = st.box!;
for (const f of bx.differ.slice(0, 20)) console.log(`  BOX #${f.boutId} ${f.date} ${f.red} v ${f.blue}: held ${f.held}; ${f.article.replace(/_/g, " ")} says ${f.says}\n    "${f.sentence.slice(0, 220)}"`);
// round 256 (options 2-4): titles and place from the boxes, and the held judges' scores the articles give otherwise: listed on the same tab
// round 258 (option 4): the scores that differ carry no correction: the held cards are the vendor's, and most differences were misreadings
const asPart = (agree: typeof sc.agree, differ: typeof sc.differ) => ({ checked: agree.length + differ.length, withText: agree.length + differ.length, agree: agree.length, differ: differ.map((f) => ({ ...f, origin: "fight" as const })), agreed: agree.map((f) => ({ ...f, origin: "fight" as const })), bySource: { fighter: 0, fight: agree.length + differ.length, list: 0, box: 0 } });
// round 260 (option 2): the held cards likely wrong go first and carry a correction (the article's); the rest stay listed only
const scParts = asPart(sc.agree, [...sc.differ.filter((f) => f.likely), ...sc.differ.filter((f) => !f.likely)]);
const listed = { ...st, scores: scParts, referee: { ...asPart(rf.agree as unknown as typeof sc.agree, rf.differ as unknown as typeof sc.differ), differ: rf.differ.map((f) => ({ ...f, origin: "fight" as const })) } };
for (const f of st.titles!.differ.slice(0, 20)) console.log(`  TITLES #${f.boutId} ${f.date} ${f.red} v ${f.blue}: held ${f.held}; ${f.article.replace(/_/g, " ")} says ${f.says}`);
for (const f of st.place!.differ.slice(0, 20)) console.log(`  PLACE #${f.boutId} ${f.date} ${f.red} v ${f.blue}: held ${f.held}; ${f.article.replace(/_/g, " ")} says ${f.says}`);
fs.writeFileSync(stoppagePath(accountsPath()), JSON.stringify(listed, null, 1));
console.log(`\n${r.checked} corner retirements with a round; ${r.withText} described in prose (fighters' articles ${r.bySource.fighter}, fight articles ${r.bySource.fight}, title lists ${r.bySource.list}); ${r.agree} agree, ${r.differ.length} differ. KO or TKO: ${st.withText} of ${st.checked} described, ${st.agree} agree, ${st.differ.length} differ. Disqualifications: ${dq.withText} described, ${dq.agree} agree, ${dq.differ.length} differ. Winner and round (summary boxes): ${bx.withText} read, ${bx.agree} agree, ${bx.differ.length} differ. Summary boxes read: retirements ${r.bySource.box}, KO or TKO ${st.bySource.box}, DQ ${dq.bySource.box}. Saved to ${file}. Nothing was changed.`);
console.log(`Titles on the line (summary boxes): ${st.titles!.withText} read, ${st.titles!.agree} agree, ${st.titles!.differ.length} differ. Place (summary boxes): ${st.place!.withText} read, ${st.place!.agree} agree, ${st.place!.differ.length} differ.`);
})();

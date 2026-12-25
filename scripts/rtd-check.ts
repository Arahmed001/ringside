/**
 * npm run rtd:check [-- --cache-dir DIR] [--fetch]   corner retirements whose round Wikipedia's prose counts differently (round 250, option 5; round 251, option 4),
 *                                                    and from round 253 KO or TKO as the words tell it (stoppage-check.json beside it)
 *
 * --fighter-max N (round 270): with --fetch, first up to N fighters' own articles (200 by default, at most 1,000) for the open rows: the corner retirements and
 *   titles rows the last run listed, then the fights held in a division far from both fighters' own that have no source yet. Profile titles only.
 * --fetch-max N (round 255): at most N fight article titles a run (500 by default), the retirements' first, then title fights, then fights between two
 *   fighters with articles, newest first; from round 257 the fights with an open question (retirement round, KO/TKO/DQ, a decision without scores) first. The titles the cached fighter articles link to come before any guess: those exist.
 * Round 261: which titles exist is asked 50 a request before any is fetched, so a run of 500 is 500 articles found, not 500 titles tried; the run is
 *   recorded as it goes in rtd-run.json beside the accounts database (shown on the Retirement rounds tab), finished or stopped.
 * --fetch (round 251): first fetches each retirement's own fight article ("A vs. B", either way round) into the page cache, one request a second; titles
 * Wikipedia does not have are remembered (_missing-fight-articles.json in the cache, the day beside it in _missing-since.json) and not asked for again
 * for 90 days (round 262). Needs WIKIMEDIA_CONTACT.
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
import { DRY_REQUESTS, FETCH_CAP, FETCH_MAX, MISSING_RECHECK_DAYS, type RtdFinding, type RtdRun, loadMissing, saveMissing, checkRetirements, fightArticlesToFetch, fightIndex, fightKey, forgetFightIndex, rtdCheckPath, rtdRunPath } from "../lib/rtd-check";
import { existingTitles, fetchPage } from "../lib/importers/wikipedia-champions";
import { type OtherOnly, type StopFinding, type StopReport, checkStoppages, loadStopReport, stoppagePath } from "../lib/stoppage-check";
import { FIGHTER_FETCH_CAP, FIGHTER_FETCH_MAX, fighterArticlesToFetch } from "../lib/fighter-fetch";
import { checkDivisions } from "../lib/division-check";
import { venueKey, siteRightKey } from "../lib/site-right";
import { OTHER_MAX, type OtherQuestion, type OtherRun, type OtherVote, countedAgreeing, fold, heldBacked, otherVotes, splitVotes } from "../lib/other-wikis";
import { boxCorrectionsToRecheck } from "../lib/correction-audit";
import { setFirstNames } from "../lib/fight-infobox";

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };
const dbPath = process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "ringside.db");
const db = new DatabaseSync(dbPath, { readOnly: true });
const cacheDir = path.resolve(arg("cache-dir") ?? path.join(path.dirname(dbPath), "wikipedia-cache"));
if (!fs.existsSync(cacheDir)) { console.error(`no page cache at ${cacheDir} (give --cache-dir)`); process.exit(2); }
// round 261 (the owner's option 2): the run as it goes, beside the accounts database, so its outcome outlives the terminal
const runFile = rtdRunPath(accountsPath());
const run: RtdRun = { startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), state: "running", args: process.argv.slice(2), lines: [] };
const saveRun = () => { run.updatedAt = new Date().toISOString(); try { const tmp = `${runFile}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(run, null, 1)); fs.renameSync(tmp, runFile); } catch { /* the record is a convenience */ } };
for (const k of ["log", "error"] as const) {
  const orig = console[k].bind(console);
  console[k] = (...xs: unknown[]) => { orig(...xs); for (const l of xs.map(String).join(" ").split("\n")) run.lines.push(l.slice(0, 400)); if (run.lines.length > 800) run.lines.splice(0, run.lines.length - 800); };
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => { run.state = "stopped"; run.finishedAt = new Date().toISOString(); run.lines.push(`stopped (${sig})`); saveRun(); process.exit(130); });
saveRun();
// round 262 (the owner's option 1): the first names taught from "Boxes set aside", before any reader runs
{ const acc = accountsDbIfAny(); if (acc) setFirstNames(acc.prepare("SELECT surname, held, box FROM first_names").all() as { surname: string; held: string; box: string }[]); }
void (async () => {
let fetched: { found: number; missing: number } | undefined;
if (process.argv.includes("--fetch")) {
  if (!process.env.WIKIMEDIA_CONTACT) { console.error("--fetch needs WIKIMEDIA_CONTACT (sent to Wikimedia with every request)"); process.exit(2); }
  // round 262 (the owner's option 3): a title missing for more than 90 days is asked again
  const { missing, since, expired } = loadMissing(cacheDir);
  if (expired) console.log(`${expired} titles missing for more than ${MISSING_RECHECK_DAYS} days are asked again.`);
  // round 255 (option 3): beyond the retirements, at most --fetch-max titles a run (500 by default: under ten minutes at one a second)
  const max = arg("fetch-max") !== undefined ? Number(arg("fetch-max")) : FETCH_MAX;
  if (!Number.isInteger(max) || max < 0) { console.error("--fetch-max takes a whole number"); process.exit(2); }
  // round 260 (option 5): a larger run is allowed up to 2,000 (about 35 minutes at one a second); more is refused, to stay a polite client
  if (max > FETCH_CAP) { console.error(`--fetch-max is at most ${FETCH_CAP} a run (one request a second)`); process.exit(2); }
  // round 261 (the owner's option 1): which titles Wikipedia has is asked 50 at a time, and only those are fetched; most guessed titles do not exist, and
  // one request a title for them made a run of 500 find two. The candidates go in the same order as before; the checking stops once `max` are fetched,
  // or after CHECK_REQUESTS requests
  // round 270 (the owner's options 1 and 4): the fighters' own articles first, for the record-table rows beside the open questions (--fighter-max, 200 by default)
  const fmax = arg("fighter-max") !== undefined ? Number(arg("fighter-max")) : FIGHTER_FETCH_MAX;
  if (!Number.isInteger(fmax) || fmax < 0 || fmax > FIGHTER_FETCH_CAP) { console.error(`--fighter-max takes a whole number up to ${FIGHTER_FETCH_CAP} (one request a second)`); process.exit(2); }
  {
    const want = fighterArticlesToFetch(db, cacheDir, loadStopReport(stoppagePath(accountsPath())), missing);
    console.log(`fighters' own articles: ${want.titles.length} to fetch (corner retirements ${want.why.corner}, titles ${want.why.titles}, divisions without a source ${want.why.division}); fetching up to ${fmax} (one a second)…`);
    let fgot = 0, fmissing = 0;
    for (const title of want.titles.slice(0, fmax)) {
      try { await fetchPage(title.replace(/ /g, "_"), { cacheDir, gapMs: 1000 }); fgot++; }
      catch (e) { if (/has no page/.test((e as Error).message)) { missing.add(title); fmissing++; } else { console.error(`fighters' articles stopped: ${(e as Error).message}`); break; } }
    }
    saveMissing(cacheDir, missing, since);
    console.log(`fighters' own articles: ${fgot} fetched, ${fmissing} not on Wikipedia (remembered), ${Math.max(0, want.titles.length - fmax)} left for another run.`);
  }
  const CHECK_REQUESTS = 300;
  const counts: { linked: number } = { linked: 0 };
  const candidates = fightArticlesToFetch(db, cacheDir, missing, Number.MAX_SAFE_INTEGER, counts);
  // round 263 (the owner's option 3): the linked titles always; the guesses until DRY_REQUESTS requests in a row find nothing (--keep-guessing: no such stop)
  const keepGuessing = process.argv.includes("--keep-guessing");
  console.log(`checking which of up to ${Math.min(candidates.length, CHECK_REQUESTS * 50)} titles Wikipedia has (50 a request; ${counts.linked} linked from articles already read, the rest guessed${keepGuessing ? "" : `, guessing stops after ${DRY_REQUESTS} requests in a row find nothing`}), then fetching up to ${max} (one a second)…`);
  const prog: NonNullable<RtdRun["fetch"]> = { max, checked: 0, exist: 0, fetched: 0, missingNew: 0, requests: 0, linked: counts.linked };
  run.fetch = prog;
  let got = 0, stopped = false, dry = 0;
  for (let i = 0; i < candidates.length && got < max && prog.requests < CHECK_REQUESTS && !stopped; i += 50) {
    if (!keepGuessing && dry >= DRY_REQUESTS) { prog.guessStopped = candidates.length - i; console.log(`guessing stopped: ${DRY_REQUESTS} requests in a row found no article; ${prog.guessStopped} guessed titles left for another run (--keep-guessing goes on).`); break; }
    const batch = candidates.slice(i, i + 50);
    let have: Set<string>;
    try { have = await existingTitles(batch, { gapMs: 1000 }); } catch (e) { console.error(`stopped: ${(e as Error).message}`); break; }
    prog.requests++; prog.checked += batch.length; prog.exist += have.size;
    // only a batch of guesses alone counts towards the stop; any article found starts the count again
    if (i >= counts.linked) dry = have.size ? 0 : dry + 1;
    for (const t of batch) if (!have.has(t)) { missing.add(t); prog.missingNew++; }
    for (const title of batch) {
      if (!have.has(title) || got >= max) continue;
      try { await fetchPage(title.replace(/ /g, "_"), { cacheDir, gapMs: 1000 }); got++; prog.fetched = got; }
      catch (e) { if (/has no page/.test((e as Error).message)) { missing.add(title); prog.missingNew++; } else { console.error(`stopped: ${(e as Error).message}`); stopped = true; break; } }
    }
    saveMissing(cacheDir, missing, since);
    saveRun();
  }
  console.log(`checked ${prog.checked} titles in ${prog.requests} requests: ${prog.exist} exist, ${prog.missingNew} newly remembered as missing.`);
  saveMissing(cacheDir, missing, since);
  forgetFightIndex(cacheDir); // the articles just fetched are read by the checks below
  fetched = { found: got, missing: missing.size };
  console.log(`${got} fight articles found; ${missing.size} titles Wikipedia does not have (remembered).`);
}
// round 256 (option 3): judges' scores of decisions held without them, into the queue (an administrator approves); the held ones compared
const sc = readScores(db, cacheDir);
// round 265 (the owner's options 2 and 3): the judges' scores and referees about to go to the queue, checked in the other Wikipedias' fight articles first, so
// the approver sees whether another language gives the same (at most half the run's page budget here)
const rf = readReferees(db, cacheDir);
const otherFetch = process.argv.includes("--fetch") && !process.argv.includes("--no-other-wikis");
let queueRun: OtherRun | null = null;
try {
  const qq: OtherQuestion[] = [...sc.missing.map((f) => ({ article: f.article, kind: "card" as const, says: f.scores })), ...rf.missing.map((f) => ({ article: f.article, kind: "referee" as const, says: f.name }))];
  const qv = await otherVotes(qq, { cacheDir, fetchNew: otherFetch, max: Math.floor(OTHER_MAX / 2), log: (m) => console.log(m) });
  [...sc.missing, ...rf.missing].forEach((f, i) => { const v = qv.votes[i]; if (v) (f as { others?: OtherVote[] }).others = v; });
  queueRun = qv.run;
  console.log(`other Wikipedias, for the queue: ${qv.run.answered} of ${qv.run.questions} judges' scores and referees found in another language (${qv.run.pages} pages fetched).`);
} catch (e) { console.error(`other Wikipedias (queue): stopped: ${(e as Error).message}`); }
const scStored = proposeScores(accountsDb(), sc);
for (const f of sc.missing.slice(0, 20)) console.log(`  SCORES #${f.boutId} ${f.red} v ${f.blue} (${f.date}): ${f.says}`);
for (const f of sc.differ.slice(0, 20)) console.log(`  SCORES DIFFER #${f.boutId} ${f.red} v ${f.blue} (${f.date}): held ${f.held}; the article ${f.says}${f.likely ? ` — THE SITE'S CARDS LOOK WRONG: ${f.likely}` : ""}`); // round 269 (option 5): whose cards
console.log(`judges' scores: ${sc.missing.length} found for decisions held without them (${scStored.added} new in the queue); ${sc.agree.length + sc.differ.length} held compared, ${sc.differ.length} differ.`);
// round 257 (option 5): referees of fights held without one, into the queue; a different held referee is listed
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
const leftAll = fightArticlesToFetch(db, cacheDir, loadMissing(cacheDir).missing, Number.MAX_SAFE_INTEGER, left);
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
for (const f of st.differ.slice(0, 40)) console.log(`  #${f.boutId} ${f.date} ${f.red} v ${f.blue}: held ${f.held}; ${f.article.replace(/_/g, " ")} (${f.origin}) says ${f.says}${f.round ? ` ${f.round} (a corner retirement)` : ""}\n    "${f.sentence.slice(0, 220)}"`);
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
// round 267 (the owner's option 1): the site holding no title where the box names only The Ring is listed after the real differences, and counted apart
const ringOnly = (f: { held: string; says: string }) => (!f.held || f.held === "—") && f.says === "The Ring";
const titleDiffer = st.titles!.differ, ringRows = titleDiffer.filter(ringOnly);
for (const f of [...titleDiffer.filter((f) => !ringOnly(f)), ...ringRows].slice(0, 20)) console.log(`  TITLES #${f.boutId} ${f.date} ${f.red} v ${f.blue}: held ${f.held}; ${f.article.replace(/_/g, " ")} says ${f.says}`);
// round 267 (option 2): the site's place broken first, then the rest, then the same venue with only the town differing
const placeOrder = (f: { placeKind?: string }) => (f.placeKind === "broken" ? 0 : f.placeKind === "town" ? 2 : 1);
for (const f of [...st.place!.differ].sort((a, b) => placeOrder(a) - placeOrder(b)).slice(0, 20)) console.log(`  PLACE #${f.boutId} ${f.date} ${f.red} v ${f.blue}: held ${f.held}; ${f.article.replace(/_/g, " ")} says ${f.says}${f.placeKind === "broken" ? " — the site's place looks broken" : f.placeKind === "town" ? " — the same venue, only the town differs" : ""}`);
// round 269 (the owner's option 1): the divisions, read before the rows kept as the site has them are left out
const dv = checkDivisions(db, cacheDir);
(listed as StopReport).divisions = dv;
// round 266 (the owner's option 1): the rows an administrator kept as the site has them are left out (they come back if the article's words change)
{
  const acc = accountsDbIfAny();
  const rightRows = acc ? (acc.prepare("SELECT bout_id, question, says FROM site_right").all() as { bout_id: number; question: string; says: string }[]) : [];
  const kept = new Set(rightRows.map((x) => siteRightKey(x.question, x.bout_id, x.says)));
  const keptVenues = new Set(rightRows.filter((x) => x.question === "place-venue").map((x) => x.says.replace(/\s+/g, " ").trim().toLowerCase())); // round 268 (option 3)
  let n = 0;
  const drop = <T extends { boutId: number; says: string | number }>(q: string, rows: T[]) => rows.filter((f) => { const k = kept.has(siteRightKey(q, f.boutId, f.says)); if (k) n++; return !k; });
  r.differ = drop("rtd", r.differ);
  listed.differ = drop("stop", listed.differ);
  if (listed.dq) listed.dq.differ = drop("dq", listed.dq.differ);
  if (listed.box) listed.box.differ = drop("box", listed.box.differ);
  if (listed.titles) listed.titles.differ = drop("titles", listed.titles.differ);
  if (listed.place) listed.place.differ = drop("place", listed.place.differ).filter((f) => { const k = f.placeKind === "town" && keptVenues.has(venueKey(f.held, f.says)); if (k) n++; return !k; });
  listed.scores.differ = drop("scores", listed.scores.differ);
  listed.referee.differ = drop("referee", listed.referee.differ);
  dv.listed = dv.listed.filter((f) => { const k = !!f.source && kept.has(siteRightKey("division", f.boutId, f.source.division)); if (k) n++; return !k; }); // round 269
  (listed as StopReport).kept = n;
  if (n) console.log(`kept as the site has them (an administrator's decision): ${n} rows left out.`);
}
// round 263 (the owner's option 2): the same fight's article in other Wikipedias, for the KO, TKO and DQ rows and the held cards likely wrong; pages already
// held are always read, new ones fetched with --fetch (not with --no-other-wikis), up to OTHER_MAX a run. Round 264: a fighter's article too, by the record
// row naming the opponent and year (option 1); the corner retirements' rounds (option 3); the held method backed (option 2); the run's numbers (option 4)
{
  const methodRows = [...listed.differ, ...(listed.dq?.differ ?? [])].filter((f) => f.says !== "RTD"); // round 267 (option 6): a corner retirement read in the words is not a method question
  const cardRows = listed.scores.differ.filter((f) => (f as { likely?: string }).likely) as StopFinding[];
  const rtdRows = r.differ;
  const refRows = listed.referee.differ as unknown as (StopFinding & { name?: string })[]; // round 265 (option 2): the referees that differ
  const titleRows = listed.titles?.differ ?? []; // round 266 (option 2): the titles on the line
  const cornerRows = listed.differ.filter((f) => f.says === "RTD" && f.round); // round 268 (option 2): corner retirements read in the words: the round asked
  // round 266 (option 3): fights held as KO, TKO or DQ whose English fight article is held but gave no method: what other languages' fight articles say
  const described = new Set([...listed.differ, ...listed.agreed, ...(listed.dq?.differ ?? []), ...(listed.dq?.agreed ?? [])].map((f) => f.boutId));
  const ix = fightIndex(cacheDir), pairs = new Map<string, number>();
  const onlyRows: { boutId: number; date: string; red: string; blue: string; held: string; article: string }[] = [];
  for (const b of db.prepare("SELECT b.id, r.name red, u.name blue, e.date, b.method FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id WHERE COALESCE(b.status, '') <> 'cancelled' AND b.method IS NOT NULL ORDER BY e.date, b.id").all() as { id: number; red: string; blue: string; date: string; method: string }[]) {
    const pair = fightKey(b.red, b.blue, 0), nth = (pairs.get(pair) ?? 0) + 1; pairs.set(pair, nth);
    if (!["KO", "TKO", "DQ"].includes(b.method) || described.has(b.id)) continue;
    const a = ix.get(fightKey(b.red, b.blue, nth));
    if (a) onlyRows.push({ boutId: b.id, date: b.date, red: b.red, blue: b.blue, held: b.method, article: a.article });
  }
  // a fighter's article: the other fighter is the opponent in its record table
  const rowOf = (f: { article: string; red: string; blue: string; date: string; origin: string }) => {
    if (f.origin !== "fighter") return undefined;
    const sur = (n: string) => fold(n.trim().split(/\s+/).filter((w) => !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(w)).pop() ?? n);
    const a = fold(f.article.replace(/_/g, " "));
    const opponent = a.includes(sur(f.red)) && !a.includes(sur(f.blue)) ? f.blue : a.includes(sur(f.blue)) && !a.includes(sur(f.red)) ? f.red : null;
    return opponent ? { opponent, year: f.date.slice(0, 4) } : undefined;
  };
  const qs: OtherQuestion[] = [
    ...methodRows.map((f) => ({ article: f.article, kind: "method" as const, says: f.says, held: f.held, row: rowOf(f) })),
    ...cardRows.map((f) => ({ article: f.article, kind: "card" as const, says: (f as { scores?: string[] }).scores ?? f.says.split(/,\s*/), held: f.held.split(/,\s*/) })),
    ...rtdRows.map((f) => ({ article: f.article, kind: "rtd" as const, says: f.says, held: f.held, row: rowOf(f) })),
    ...refRows.map((f) => ({ article: f.article, kind: "referee" as const, says: f.name ?? f.says, held: f.held })),
    ...titleRows.map((f) => ({ article: f.article, kind: "titles" as const, says: f.says, held: f.held })),
    ...cornerRows.map((f) => ({ article: f.article, kind: "rtd" as const, says: f.round!, row: rowOf(f) })),
    ...onlyRows.map((f) => ({ article: f.article, kind: "method" as const, says: f.held, held: f.held })), // "agrees" here: gives what the site holds
  ];
  const fetchNew = process.argv.includes("--fetch") && !process.argv.includes("--no-other-wikis");
  try {
    const ov = await otherVotes(qs, { cacheDir, fetchNew, max: OTHER_MAX - (queueRun?.pages ?? 0), log: (m) => console.log(m) });
    const rows: { f: StopFinding | RtdFinding; kind: string; held: string }[] = [
      ...methodRows.map((f) => ({ f, kind: f.says, held: f.held })), ...cardRows.map((f) => ({ f, kind: "the card", held: f.held })), ...rtdRows.map((f) => ({ f, kind: `RTD ${f.says}`, held: String(f.held) })),
      ...refRows.map((f) => ({ f, kind: "the referee", held: f.held })),
      ...titleRows.map((f) => ({ f, kind: "the titles", held: f.held })),
      ...cornerRows.map((f) => ({ f, kind: `RTD ${f.round}`, held: f.held })),
    ];
    rows.forEach(({ f, kind, held }, i) => {
      const v = ov.votes[i]; if (!v) return;
      f.others = v; f.articles = (f.articles ?? 1) + countedAgreeing(v); // round 265 (option 1): record tables shown, not counted
      const backed = heldBacked(v, held); if (backed) f.heldBacked = backed;
      const split = splitVotes(v); if (split) f.split = true; // round 267 (option 4)
      console.log(`  OTHER WIKIS #${f.boutId} ${f.red} v ${f.blue} (${kind}): ${v.map((x) => `${x.lang} ${x.agrees ? "agrees" : `gives ${x.says}`}`).join(", ")}${backed ? " — the other Wikipedias side with the site" : split ? " — the other Wikipedias are split (counted neither way)" : ""}`);
    });
    // round 266 (option 3): the fights only another language describes otherwise: every vote gives another method than the site holds
    const offset = rows.length;
    const only: OtherOnly[] = [];
    onlyRows.forEach((f, i) => { const v = ov.votes[offset + i]; if (v?.length && v.every((x) => !x.agrees) && v.every((x) => x.says === v[0].says)) only.push({ ...f, says: v[0].says!, others: v }); });
    (listed as StopReport).otherOnly = only;
    for (const f of only.slice(0, 20)) console.log(`  ONLY IN ANOTHER LANGUAGE #${f.boutId} ${f.red} v ${f.blue} (${f.date}): held ${f.held}; ${f.others.map((x) => x.lang).join(", ")} give ${f.says}`);
    console.log(`fights whose English article gives no method: ${onlyRows.length} asked of other languages; ${only.length} described otherwise there.`);
    // round 265: the queue's part and this part, as one run
    run.other = queueRun ? { ...ov.run, questions: ov.run.questions + queueRun.questions, linked: ov.run.linked + queueRun.linked, answered: ov.run.answered + queueRun.answered, pages: ov.run.pages + queueRun.pages, max: OTHER_MAX, waiting: ov.run.waiting + queueRun.waiting, refreshed: (ov.run.refreshed ?? 0) + (queueRun.refreshed ?? 0) } : ov.run;
    console.log(`other Wikipedias: ${ov.run.questions} questions; ${ov.run.linked} articles have a Spanish, German, French, Italian or Portuguese page; ${ov.run.answered} give an answer (${ov.run.pages} of up to ${ov.run.max} pages fetched this run${fetchNew ? "" : ", none asked for: --fetch fetches them"}; ${ov.run.waiting} left for another run).`);
  } catch (e) { console.error(`other Wikipedias: stopped: ${(e as Error).message}`); }
  fs.writeFileSync(file, JSON.stringify(r, null, 1)); // the retirements' votes too
}
// round 269 (the owner's option 1): fights held in a division far from both fighters' own (the vendor's lighter fights sent as Light Heavyweight)
for (const f of dv.listed.filter((x) => x.source).slice(0, 20)) console.log(`  DIVISION #${f.boutId} ${f.date} ${f.red} v ${f.blue}: held ${f.held}; ${f.source!.from} says ${f.source!.division} (their own divisions: ${f.usual.join(", ")})`);
console.log(`Divisions: ${dv.checked} fights read; ${dv.listed.length} held in a division far from both fighters' own (${dv.listed.filter((x) => x.source).length} with a source outside the site to correct from), ${dv.backed} where a source gives the held division.`);
fs.writeFileSync(stoppagePath(accountsPath()), JSON.stringify(listed, null, 1));
console.log(`\n${r.checked} corner retirements with a round; ${r.withText} described in prose (fighters' articles ${r.bySource.fighter}, fight articles ${r.bySource.fight}, title lists ${r.bySource.list}); ${r.agree} agree, ${r.differ.length} differ. KO or TKO: ${st.withText} of ${st.checked} described, ${st.agree} agree, ${st.differ.length} differ. Disqualifications: ${dq.withText} described, ${dq.agree} agree, ${dq.differ.length} differ. Winner and round (summary boxes): ${bx.withText} read, ${bx.agree} agree, ${bx.differ.length} differ. Summary boxes read: retirements ${r.bySource.box}, KO or TKO ${st.bySource.box}, DQ ${dq.bySource.box}. Saved to ${file}. Nothing was changed.`);
console.log(`Titles on the line (summary boxes): ${st.titles!.withText} read, ${st.titles!.agree} agree, ${titleDiffer.length} differ (${ringRows.length} of them only The Ring, where the site holds no title). Place (summary boxes): ${st.place!.withText} read, ${st.place!.agree} agree, ${st.place!.differ.length} differ (${st.place!.differ.filter((f) => f.placeKind === "town").length} only the town, ${st.place!.differ.filter((f) => f.placeKind === "broken").length} the site's place broken).`);
// round 261 (option 3): the boxes set aside because a first name does not fit
for (const x of (st.setAside ?? []).slice(0, 20)) console.log(`  SET ASIDE #${x.boutId} ${x.date} ${x.red} v ${x.blue}: the box names ${x.box}`);
console.log(`Summary boxes set aside (the surnames fit, a first name does not): ${(st.setAside ?? []).length}.`);
run.state = "finished"; run.finishedAt = new Date().toISOString(); saveRun();
})();

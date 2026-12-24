/**
 * npm run rtd:check [-- --cache-dir DIR] [--fetch]   corner retirements whose round Wikipedia's prose counts differently (round 250, option 5; round 251, option 4),
 *                                                    and from round 253 KO or TKO as the words tell it (stoppage-check.json beside it)
 *
 * --fetch-max N (round 255): at most N fight article titles a run (500 by default), the retirements' first, then title fights, then fights between two
 *   fighters with articles, newest first. The titles the cached fighter articles link to come before any guess: those exist.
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
import { accountsPath } from "../lib/accounts/store";
import { FETCH_MAX, checkRetirements, fightArticlesToFetch, forgetFightIndex, rtdCheckPath } from "../lib/rtd-check";
import { fetchPage } from "../lib/importers/wikipedia-champions";
import { checkStoppages, stoppagePath } from "../lib/stoppage-check";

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
const r = { ...checkRetirements(db, cacheDir), ...(fetched ? { fetched } : {}) };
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
fs.writeFileSync(stoppagePath(accountsPath()), JSON.stringify(st, null, 1));
console.log(`\n${r.checked} corner retirements with a round; ${r.withText} described in prose (fighters' articles ${r.bySource.fighter}, fight articles ${r.bySource.fight}, title lists ${r.bySource.list}); ${r.agree} agree, ${r.differ.length} differ. KO or TKO: ${st.withText} of ${st.checked} described, ${st.agree} agree, ${st.differ.length} differ. Disqualifications: ${dq.withText} described, ${dq.agree} agree, ${dq.differ.length} differ. Winner and round (summary boxes): ${bx.withText} read, ${bx.agree} agree, ${bx.differ.length} differ. Summary boxes read: retirements ${r.bySource.box}, KO or TKO ${st.bySource.box}, DQ ${dq.bySource.box}. Saved to ${file}. Nothing was changed.`);
})();

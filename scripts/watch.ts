/**
 * Looks at a public source and stores what differs from our data as PENDING proposals. It never changes the live data: only an admin's approval does that (PLAN 253).
 *
 *   npm run watch -- --source champions            read the Wikipedia lists (cached), compare with the reigns held, store the differences
 *   npm run watch -- --source champions --dry-run  show the differences and store nothing
 *   npm run watch -- --source results --recent 14 --limit 60   the same for fights held in the last 14 days only, reading fresh pages (round 250; nightly)
 *   npm run watch -- --source results --limit 40  read the Wikipedia records of 40 fighters with past fights held without a result, propose the results found
 *   npm run watch -- --source boxers --limit 100   Hall of Famers and world champions we do not hold, from the Wikidata staging table (round 235; a new fighter is written on approval)
 *   npm run watch -- --source history --limit 200 fights between held boxers on nights no card is held for them, from the 200 best-rated boxers' Wikipedia records (round 234; a new card is written on approval)
 *   npm run watch -- --source history --boxer muhammad-ali[,joe-frazier]   the same, from these fighters' records only (by address; round 243)
 *   npm run watch -- --source history --unrated   the same, from every fighter with an article and no fight held (new Hall of Famers; round 244)
 *   npm run watch -- --source history --unrated --resume [--limit 200]   the same, skipping the fighters an earlier --resume run read; saves as it goes (round 246)
 *   npm run watch -- --source boxers --boxer muhammad-ali | --hall-of-fame   the opponents those fighters' records name whom we do not hold (round 244)
 *   npm run watch -- --source fights --limit 40   named main events the vendor lacks, from the named boxers' Wikipedia records (PLAN §347; proposals only)
 *   npm run watch -- --source news:results       card-results pages of boxing sites -> results for fights held with no result (docs/scraping.md)
 *   npm run watch -- --source news:team          trainer-change stories -> dated trainer stints
 *   npm run watch -- --fix-divisions                fighters added from Wikidata without a division get one (round 236; their pages failed without)
 *   npm run watch -- --fix-divisions --recheck      every fighter added from Wikidata by the current order (round 237: the infobox's division before Wikidata's weight); lists each change
 *   npm run watch -- --doubles [--remove]           fights from Wikipedia the vendor also holds under another date (round 236): listed; --remove takes the copies away
 *   npm run watch -- --source photos --apply-pending   puts on the promoters' pictures already waiting, without reading the pages again (round 241)
 *   npm run watch -- --replay                      put every approved result back after the database was loaded again (the approvals live in the accounts database)
 *   npm run watch -- --list                        the pending proposals
 *
 * Options: --org WBO,IBF (only some bodies)  --cache-dir <dir> (default data/wikipedia-cache)  --refresh (ignore the cache)  --gap-ms 1500
 * Needs WIKIMEDIA_CONTACT for the Wikipedia source (your own email or site: Wikimedia asks automated clients to identify themselves).
 */
import path from "node:path";
import { getDb } from "../lib/db";
import { accountsDb, accountsPath } from "../lib/accounts/store";
import fs from "node:fs";
import { cpuPacer, holdLock, lowerPriority } from "../lib/jobs";
import { CHAMPION_SOURCES } from "../lib/importers/wikipedia-champions";
import { SOURCES, applyAutomatically, runWatch } from "../lib/watch/run";
import { listProposals } from "../lib/watch/proposals";
import { reportLines } from "../lib/watch/report";
import { replayApproved } from "../lib/watch/results";
import { replayFights } from "../lib/watch/fights";
import { replayHistory, wikiDuplicates } from "../lib/watch/history";
import { applyFightCorrections, loadFightCorrections, movedCards } from "../lib/fight-corrections";
import { replayFixtures } from "../lib/watch/fixtures";
import { replayPhotos } from "../lib/photos/web";
import { fixNewDivisions, replayNewBoxers } from "../lib/watch/new-boxers";
import { replayTeam } from "../lib/watch/team";
import { replayDatedTeam } from "../lib/watch/news-team";
import { recomputeRatings } from "../lib/ingest";
import { readVendorOutcomes } from "../lib/watch/vendor-outcomes";
import { defaultCacheDir } from "../lib/vendor-fetch";

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > -1 ? process.argv[i + 1] : undefined; };
const flag = (k: string) => process.argv.includes(`--${k}`);

async function main() {
  const acc = accountsDb();
  if (!flag("list")) {
    // round 236: one watch run at a time, and behind the site's own requests
    lowerPriority();
    const lock = holdLock("watch", path.dirname(accountsPath()));
    if (!lock.ok) { console.error(`another watch run (process ${lock.pid}, since ${lock.since}) is still going: wait for it to finish, then run this again`); process.exit(4); }
  }
  if (flag("list")) {
    const rows = listProposals(acc, { limit: -1 }); // every one (round 356: it stopped at 500)
    for (const p of rows) console.log(`#${p.id} [${p.source}] ${p.kind}: ${p.label}`);
    console.log(`${rows.length} pending`);
    return;
  }
  if (flag("fix-divisions")) {
    // round 236: fighters added from Wikidata without a division (their pages fail): set from their reigns, fights, Wikidata weight or article infobox
    const m = await getDb();
    const r = await fixNewDivisions(m, { cacheDir: path.resolve(arg("cache-dir") ?? path.join(process.cwd(), "data", "wikipedia-cache")), gapMs: Number(arg("gap-ms") ?? 1500), log: (x) => console.log(x) }, undefined, { recheck: flag("recheck") });
    const by = new Map<string, number>(); for (const x of r.set) by.set(x.from.replace(/ \(.*\)$/, ""), (by.get(x.from.replace(/ \(.*\)$/, "")) ?? 0) + 1);
    console.log(`${r.set.length} given a division (${[...by].map(([k, v]) => `${v} from ${k}`).join(", ")}); ${r.left.length} still without one${r.left.length ? `: ${r.left.join(", ")}` : ""}`);
    if (r.changed.length) console.log(`${r.changed.length} division(s) changed by the current order: ${r.changed.join("; ")}`);
    console.log(`${r.deaths.length} death date(s) written from Wikidata${r.deaths.length ? `: ${r.deaths.join(", ")}` : ""}`);
    console.log(`${r.roles.length} role(s) outside the ring written${r.roles.length ? `: ${r.roles.join("; ")}` : ""}`);
    return;
  }
  if (flag("doubles")) {
    // round 236: fights added from Wikipedia that the vendor also holds (within three days, or within 120 with the same outcome: one fight under two dates).
    // Lists them; with --remove takes them away (and the cards this source wrote that are left empty) and recomputes the ratings.
    const m = await getDb();
    const list = wikiDuplicates(m);
    for (const d of list) console.log(`  ${d.fight}: Wikipedia ${d.wikiDate}, vendor ${d.vendorDate}`);
    if (!flag("remove")) { console.log(`${list.length} fight(s) shown twice; nothing removed (add --remove to take the Wikipedia copies away)`); return; }
    // round 253: by hand too, corrections move to the vendor's copy and differences are kept for /review/handover
    const h = (await import("../lib/watch/handover")).handOver(m, acc);
    if (h.length) recomputeRatings(m);
    console.log(h.length ? `${h.length} Wikipedia copies removed (${h.filter((x) => x.differs.length).length} told differently by the vendor, ${h.reduce((n, x) => n + x.carried.length, 0)} correction(s) moved); ratings recomputed` : "nothing to remove");
    return;
  }
  if (flag("replay")) {
    const m = await getDb();
    const r = replayApproved(m, acc);
    const fx = replayFights(m, acc);
    const nb = replayNewBoxers(m, acc); // round 235: fighters added from Wikidata first: the fights below may need them
    console.log(`approved new fighters (Wikidata): ${nb.applied} put back, ${nb.alreadyThere} already in place, ${nb.skipped} left alone (a fighter of ours now carries the Wikidata item)`);
    if (nb.applied) { // round 236: those approved before divisions were set get theirs again (from the Wikipedia cache the first fix filled)
      const fd = await fixNewDivisions(m, { cacheDir: path.resolve(arg("cache-dir") ?? path.join(process.cwd(), "data", "wikipedia-cache")), gapMs: 1500 });
      console.log(`divisions of new fighters: ${fd.set.length} set, ${fd.left.length} not known; ${fd.deaths.length} death date(s) written`);
    }
    const hx = replayHistory(m, acc, movedCards(loadFightCorrections())); // round 234: fights on cards the vendor does not have, with their cards (round 315: or on the card theirs was merged into)
    const { rereadWikiPlaces, placeStoredCards } = await import("../lib/card-places"); // round 354: fights approved before a state was known from a country
    if (hx.applied) { const re = rereadWikiPlaces(m).length; placeStoredCards(m); if (re) console.log(`places of cards from Wikipedia read again: ${re}`); }
    const again = applyFightCorrections(m, loadFightCorrections().filter((c) => c.drop?.startsWith("wikipedia:") || c.remove || c.cardDate?.startsWith("wikipedia:") || c.cardPlace?.startsWith("wikipedia:"))); // round 336: a fight approved twice, under each article's date, was just put back twice; round 337: so was one with the wrong fighter linked, and a card under a wrong date
    const copies = again.dropped + (again.removed ?? 0) + again.cardsRedated;
    if (copies) console.log(`fights from Wikipedia corrected again: ${again.dropped} copy(ies) and ${again.removed ?? 0} with the wrong fighter removed, ${again.cardsRedated} card date(s) changed`);
    // round 317: the fighters put back above may be second profiles the owner has merged (the merges ran with the load, before they were here): merged now,
    // and the fights they brought that the vendor holds are taken away
    const { applyFighterCorrections } = await import("../lib/fighter-merge");
    const fm = applyFighterCorrections(m), two = fm.merged.length ? (await import("../lib/watch/handover")).handOver(m, acc).length : 0;
    if (fm.merged.length) console.log(`second profiles merged again: ${fm.merged.length}; ${two} fight(s) the vendor also holds removed`);
    if (r.applied || fx.applied || hx.applied || copies || fm.merged.length) recomputeRatings(m);
    const { fillRecordTitles } = await import("../lib/record-titles"); // round 334: titles the records name, also on a copy the vendor has brought
    const rt = fillRecordTitles(m, acc, new Set(loadFightCorrections().filter((c) => c.titles).map((c) => c.titles!)));
    if (rt.set) console.log(`titles from the fighters' records: ${rt.set} fight(s) given theirs`);
    console.log(`approved fights on new cards (Wikipedia): ${hx.applied} put back, ${hx.alreadyThere} already in place, ${hx.skipped} left alone (the vendor has brought the fight, or a boxer is gone)`);
    console.log(`approved Wikipedia fights: ${fx.applied} put back, ${fx.alreadyThere} already in place, ${fx.skipped} left alone (the vendor has brought the fight, or a boxer or card is gone)`);
    const fs2 = replayFixtures(m, acc); // round 238: coming fights from the online schedules, those still to come
    console.log(`approved coming fights (online schedules): ${fs2.applied} put back, ${fs2.alreadyThere} already in place, ${fs2.skipped} left alone (past, or the vendor has them)`);
    const ph = replayPhotos(m, acc); // round 239: approved pictures from the promoters and news stories
    console.log(`approved pictures (web): ${ph.applied} put back, ${ph.alreadyThere} already in place, ${ph.skipped} left alone (the fighter has a photo, or the file is gone)`);
    const tm = replayTeam(m, acc);
    console.log(`approved corners: ${tm.applied} put back, ${tm.alreadyThere} already in place, ${tm.skipped} left alone`);
    const td = replayDatedTeam(m, acc);
    console.log(`approved trainer dates: ${td.applied} put back, ${td.alreadyThere} already in place, ${td.skipped} left alone`);
    console.log(`approved results: ${r.applied} put back, ${r.alreadyThere} already in place, ${r.skipped} left alone (the fight has the vendor's own result, or is gone); ${r.marked} fighter(s) newly marked disputed${r.applied ? "; ratings recomputed" : ""}.`);
    return;
  }
  const id = arg("source");
  if (!id) throw new Error(`Say which source: --source ${SOURCES.filter((s) => s.run).map((s) => s.id.split(":").pop()).join(" | ")}`);
  // round 245: a source run reads the data and stores proposals; the community edits, corrections and addresses are the site's to write (lib/db.ts), and a
  // write it does make (a source that applies by itself) waits up to 30 seconds for the site instead of 5
  if (!flag("apply-pending")) process.env.RINGSIDE_NO_SYNC = "1";
  const main = await getDb();
  main.exec("PRAGMA busy_timeout = 30000");
  if (flag("apply-pending")) { // round 241: applies what the source applies by itself among its pending changes, without looking at the source again
    const src = SOURCES.find((s) => s.id === id || s.id.endsWith(`:${id}`));
    if (!src?.autoApply) throw new Error(`${id}: nothing of it is applied without review.`);
    const a = applyAutomatically(src, main, acc);
    console.log(`applied by the run (${src.autoApply.note}): ${a.applied}${a.refused ? `; ${a.refused} could not be applied and wait for review` : ""}`);
    return;
  }
  if ((arg("boxer") || flag("hall-of-fame")) && !/(^|:)(history|boxers)$/.test(id)) { console.error("--boxer and --hall-of-fame are for --source history or boxers only"); process.exit(2); }
  if (arg("recent") && (!/(^|:)results$/.test(id) || !/^\d{1,3}$/.test(arg("recent")!) || Number(arg("recent")) < 1)) { console.error("--recent N (days, 1-999) is for --source results only"); process.exit(2); }
  if (flag("unrated") && !/(^|:)history$/.test(id)) { console.error("--unrated is for --source history only"); process.exit(2); }
  if (flag("resume") && (!/(^|:)history$/.test(id) || arg("boxer"))) { console.error("--resume is for --source history, without --boxer"); process.exit(2); }
  // round 246 (option 2): with --resume, the fighters read by earlier runs of this kind are skipped; the list is written beside the accounts database, only
  // when what was found has been stored, and starts again once every fighter has been read
  const progressFile = path.join(path.dirname(accountsPath()), `watch-progress-history-${flag("unrated") ? "unrated" : "all"}.json`);
  const progress = flag("resume") && !flag("dry-run") ? (() => {
    let done = new Set<number>(); try { done = new Set((JSON.parse(fs.readFileSync(progressFile, "utf8")) as { done: number[] }).done); } catch { /* none yet */ }
    const flush = () => { const tmp = `${progressFile}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ updated: new Date().toISOString(), done: [...done] })); fs.renameSync(tmp, progressFile); };
    const pending: number[] = [];
    console.log(`--resume: ${done.size} fighter(s) already read by earlier runs are skipped`);
    return { done, mark: (n: number) => { pending.push(n); }, reset: () => { done = new Set(); pending.length = 0; flush(); }, flush: () => { for (const n of pending.splice(0)) done.add(n); flush(); } };
  })() : undefined;
  // round 246 (option 1): every source run keeps to a share of one processor core between fighters (WATCH_CPU_SHARE; default 0.15)
  const pacer = cpuPacer();
  const dryRun = flag("dry-run");
  const orgs = arg("org")?.split(",").map((x) => x.trim().toUpperCase());
  const r = await runWatch(id, {
    main, vendorCheck: readVendorOutcomes(arg("vendor-cache") ?? defaultCacheDir()), limit: arg("limit") ? Number(arg("limit")) : undefined, recentDays: arg("recent") ? Number(arg("recent")) : undefined, boxers: arg("boxer")?.split(",").filter(Boolean), unrated: flag("unrated"), hallOfFame: flag("hall-of-fame"), pace: pacer.breathe, progress, log: (m) => console.log(m), championSources: CHAMPION_SOURCES.filter((x) => !orgs || orgs.includes(x.org)),
    // round 250: with --recent the pages are read fresh: last week's results are only in a fresh copy of the article
    fetch: { refresh: flag("refresh") || !!arg("recent"), gapMs: Number(arg("gap-ms") ?? 1500), cacheDir: path.resolve(arg("cache-dir") ?? path.join(process.cwd(), "data", "wikipedia-cache")) },
  }, acc, { dryRun });
  console.log(`\n${reportLines(r, dryRun).join("\n")}`);
  if (pacer.restedMs() > 1000) console.log(`rested ${Math.round(pacer.restedMs() / 1000)} s to keep to its share of the processor (WATCH_CPU_SHARE)`);
  if (r.refused.length) process.exitCode = 3;
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });

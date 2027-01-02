/**
 * The licensed feed's whole life: first load, then daily updates. Read docs/real-data-runbook.md before the first run.
 *
 *   npm run vendor:backfill -- --plan              fetch the fight list and say what the fighters will cost; writes nothing (needs only BOXING_API_KEY).
 *                                                  With --cache-dir it keeps the fight-list pages there (and says storing is provisional until confirmed), so the list is paid for once:
 *                                                  the --check or load that follows reads it from the cache. Without --cache-dir, stopping a plan loses the pages read so far.
 *   npm run vendor:backfill -- --check             fetch (resumable), run the validator over everything, print the report; the database is not touched
 *   npm run vendor:backfill                        fetch (resumable), validate (strict), back up, load into the database, recompute ratings
 *   npm run vendor:backfill -- --update            the daily job: fights since the latest card in the database (less 14 days) and the coming weeks, with fresh fighter records
 *
 * Options: --since YYYY-MM-DD  --refresh (fetch everything again)  --refetch-all (an update fetches every fighter of the window again, even for unchanged fights)  --gap-ms 300  --retries 4  --max-requests 100000
 *          --per-hour N (never more than N requests an hour, evenly spaced: for a plan with its own hourly limit; or set BOXING_API_PER_HOUR)  --patience-min 90 (how long to wait out a rate-limit refusal before giving up; 0 = don't wait)  --cache-dir <dir>  --offset-limit 10000 (documents a page number can reach; a longer list is read in date windows)
 *          --fighters N (take only the N most recently active fighters, coming fights counting: the fights between two of them are loaded; run again with a bigger N, or none, for the rest: what is fetched is cached)
 *          --with-opponents | --whole-groups (with --fighters N: also fetch every opponent of the N, so each of the N has all his fights; or take whole groups of fighters, newest group first, while they fit in N, so nobody in them has a fight outside: `--plan` prints what each would ask for)
 *          --complete-only (load only the fighters whose records add up exactly to the vendor's career totals, and whose opponents' do: a smaller league in which no record is short)
 *          --cached-only (with --check or a load: make no request, use only what --cache-dir holds, and leave out the fighters not fetched yet; needs no key and does not wait for a fetch under way)
 *          --keep-disputed (keep the fighters whose loaded fights come to more than the vendor's career total, but MARK them: their pages show the vendor's total and say it and its own fight list disagree; --disputed-file path.csv lists them; not with --drop-conflicts, --allow-conflicts, --complete-only or --update)
 *          --drop-conflicts (leave out the fighters whose loaded fights come to more than the vendor's career total, with their fights, and list them (--dropped-file path.csv lists all); the rest loads; not with --allow-conflicts or --complete-only)
 *          --explain-conflicts (with --check: list the fights behind the first --show 10 conflicts; the tally of causes is always printed)
 *          --allow-incomplete (load even though some fighters could not be fetched)  --allow-errors (load even though the validator found errors)
 *          --min-complete 0.9 (the share of fighters whose loaded fights must add up to the vendor's career record)  --allow-partial  --allow-conflicts
 *          --into-existing (the database already holds other fighters: load alongside them)  --no-backup
 *          --gate-report (the vendor update gate's dry run: say what an update would hold for an administrator, then roll the whole update back; --baseline skips the flood guard in it). VENDOR_GATE=observe
 *          records the same report on every real update (docs/vendor-gate-plan.md). Neither holds or changes anything yet.
 * Everything except --plan fills the cache and the database. Storing is ON by default while the vendor's answer on storage is pending (every run
 * says so); BOXING_API_STORAGE_CONFIRMED=1 records that the vendor agreed in writing and silences the warning, =0 refuses to store.
 * Point DATABASE_PATH at a NEW file for the real league; never at the demo database.
 */
process.env.RINGSIDE_NO_SEED = "1"; // an empty database is what we are here to fill: the app's own first-request seeding must not start
import { rankingsConfirmed } from "../lib/site-info";
import fs from "node:fs";
import path from "node:path";
import { boxingDataApiProvider, storageStatus, type BoxingDataApiOptions } from "../lib/providers/boxing-data-api";
import { loadFeed } from "../lib/feed";
import type { DataProvider } from "../lib/providers";
import { countBySeverity, groupIssues, sanitizeFeed } from "../lib/validate";
import { todayIso } from "../lib/clock";
import { CheckRefusedError, acquireBackfillLock, describeNothingToUpdate, describePlan, exitCodeFor, skippedSummary, lagDays, foreignFighters, releaseBackfillLock, updateSince, vendorHeldUntil, catchupPath, writeCatchup } from "../lib/vendor-backfill";
import { coherentCore, describeConflictReport, disputedCsv, dropConflicted, describeReconciliation, explainConflicts, reconcileDb, reconcileFeed, recordGate, restrictFeed } from "../lib/vendor-verify";

/** how many days the vendor's career totals may trail a result before a surplus counts as a contradiction: one setting for the daily update audit, a longer one for a load */
const LAG_DAYS = lagDays("update"), LOAD_LAG_DAYS = lagDays("load"); // see lagDays
const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i > -1 ? argv[i + 1] : undefined; };
const flag = (k: string) => argv.includes(`--${k}`);
const stamp = () => new Date().toISOString().slice(11, 19);
const log = (m: string) => console.log(`${stamp()}  ${m}`);

/** round 254: the database file (the same rule as lib/db.ts), for the catch-up record beside it */
const mainDbFile = () => process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "ringside.db");

async function main() {
  const cachedOnly = flag("cached-only");
  // --cached-only sends nothing, so it needs no key and no lock (it shares no allowance); the key is only a placeholder the adapter never sends
  const key = process.env.BOXING_API_KEY || (cachedOnly ? "cached-only-no-request-is-ever-sent-0000000000" : undefined);
  if (!key) throw new Error("Set BOXING_API_KEY (your RapidAPI key for the Boxing Data API).");
  const plan = flag("plan"), check = flag("check"), update = flag("update");
  if (cachedOnly && (plan || update || flag("refresh") || arg("cache-dir") === undefined)) throw new Error("--cached-only reads what --cache-dir already holds and makes no request: give --cache-dir, and not --plan, --update or --refresh.");
  const planCaches = plan && arg("cache-dir") !== undefined; // a plan told where to cache keeps the list pages: the 400-odd list requests are an hour of the plan's allowance
  // one run at a time per key on this machine: they share the plan's hourly allowance (a plan that keeps nothing still spends it, so it is locked too)
  const lock = cachedOnly ? undefined : acquireBackfillLock(key, { command: process.argv.slice(2).join(" ") });
  const unlock = () => { if (lock) releaseBackfillLock(lock); };
  process.on("exit", unlock);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => process.exit(130));
  if ((!plan || planCaches) && !cachedOnly) storageStatus(); // before anything is created: if storing is switched off (=0) the refusal leaves no cache and no empty database behind
  const gapMs = Number(arg("gap-ms") ?? 300);
  const perHourText = arg("per-hour") ?? process.env.BOXING_API_PER_HOUR; // the plan's own hourly limit: 500 on the Mega plan
  const perHour = perHourText ? Number(perHourText) : undefined;
  if (perHour !== undefined && !(perHour > 0)) throw new Error(`--per-hour (or BOXING_API_PER_HOUR) must be a number above 0, not "${perHourText}".`);
  const fightersText = arg("fighters");
  const maxFighters = fightersText === undefined ? undefined : Number(fightersText);
  if (maxFighters !== undefined && !(Number.isInteger(maxFighters) && maxFighters > 0)) throw new Error(`--fighters must be a whole number above 0, not "${fightersText}".`);
  // round 253 (the owner's option 2): a long catch-up (after the vendor's allowance ran out) is split over nights: at most N fighters a night, the oldest
  // results first, in whole groups (every fight loaded has both its fighters); the rest wait for the next night, which starts from the newest loaded card
  const perNightText = arg("fighters-per-night");
  const perNight = perNightText === undefined ? undefined : Number(perNightText);
  if (perNight !== undefined && !(Number.isInteger(perNight) && perNight > 0)) throw new Error(`--fighters-per-night must be a whole number above 0, not "${perNightText}".`);
  const completeOnly = flag("complete-only"), dropConflicts = flag("drop-conflicts");
  const keepDisputed = flag("keep-disputed");
  if (keepDisputed && (dropConflicts || flag("allow-conflicts") || completeOnly || update)) throw new Error("--keep-disputed keeps the fighters whose records contradict the feed and marks them: not with --drop-conflicts (which leaves them out), --allow-conflicts (which loads them unmarked), --complete-only or --update.");
  if (dropConflicts && (flag("allow-conflicts") || completeOnly || update)) throw new Error("--drop-conflicts leaves out the fighters whose records contradict the feed: not with --allow-conflicts (which keeps them), --complete-only (which already leaves them out) or --update.");
  const withOpponents = flag("with-opponents"), wholeGroups = flag("whole-groups");
  if (withOpponents && wholeGroups) throw new Error("--with-opponents and --whole-groups are two ways to choose the fighters: use one.");
  if ((withOpponents || wholeGroups) && maxFighters === undefined) throw new Error("--with-opponents and --whole-groups choose from the first --fighters N: give --fighters N too (without it every fighter is taken anyway).");
  if (update && (maxFighters !== undefined || completeOnly)) throw new Error("--fighters and --complete-only are for the first load, not for --update (an update fetches the fighters of the recent fights, all of them).");
  if (perNight !== undefined && !update) throw new Error("--fighters-per-night is for --update (a catch-up split over nights); a first load chooses with --fighters N.");
  const base: BoxingDataApiOptions = {
    key, baseUrl: process.env.BOXING_API_URL || undefined, purpose: plan && !planCaches ? "evaluation" : "ingest", // a plan with no --cache-dir reads the list in memory and keeps nothing
    retries: Number(arg("retries") ?? 4), gapMs, perHour, maxFighters: perNight ?? maxFighters, selectMode: perNight ? "catchup" : wholeGroups ? "groups" : withOpponents ? "opponents" : "recent", patienceMs: Math.max(0, Number(arg("patience-min") ?? 90)) * 60_000, maxRequests: Number(arg("max-requests") ?? 100_000), log, since: arg("since"), offsetLimit: arg("offset-limit") ? Number(arg("offset-limit")) : undefined,
    ...(plan && !planCaches ? {} : { cacheDir: path.resolve(arg("cache-dir") ?? path.join(process.cwd(), "data", "vendor-cache", "boxing-data-api")) }),
    // a daily update must see today's results (not yesterday's cached pages) and fresh career records for the fighters who just fought (a cached record predates the fight, and the audit would call it a contradiction)
    refresh: flag("refresh") || update,
    ...(cachedOnly ? { cachedOnly: true, retries: 0, gapMs: 0 } : {}),
  };

  let db: Awaited<ReturnType<typeof import("../lib/db").getDb>> | undefined;
  if (!plan && !check) {
    db = await (await import("../lib/db")).getDb();
    const f = foreignFighters(db);
    if (f.foreign > 0 && !flag("into-existing")) throw new Error(`This database already holds ${f.foreign} fighter(s) that did not come from this feed${f.example ? ` (for example ${f.example})` : ""}. Loading real fighters next to them would mix the two. Point DATABASE_PATH at a new file, or pass --into-existing if you mean it.`);
    if (update) {
      const since = updateSince(db, todayIso(), 14, catchupPath(mainDbFile())); // round 254: never past a fight a catch-up left for tonight
      if (!since) throw new Error(describeNothingToUpdate(db, todayIso()));
      base.since = arg("since") ?? since;
      if (!arg("since")) base.heldUntil = vendorHeldUntil(db, todayIso()) ?? undefined; // round 355: not a card from Wikipedia, nor one announced ahead: they hid the days a short plan leaves out
      log(`updating from ${base.since}`);
      // fights the database already holds, unchanged, are not fetched again (their fighters would cost an hour-limited request each, for nothing); --refetch-all brings the old behaviour back
      if (!flag("refetch-all")) { const { knownSignatures } = await import("../lib/vendor-unchanged"); base.known = knownSignatures(db, base.since); if (arg("fighter-max-age-days") !== undefined) base.fighterMaxAgeDays = Number(arg("fighter-max-age-days")); log(`${base.known.size} fights from ${base.since} on are already in the database`); }
    } else if (f.fromFeed > 0) log(`the database already holds ${f.fromFeed} fighters from this feed: this load updates them in place`);
  }

  const provider = boxingDataApiProvider({ ...base, rankings: rankingsConfirmed() });
  const started = Date.now();

  if (plan) {
    for (const line of describePlan(await provider.plan(), { gapMs, perHour })) console.log(line);
    console.log("\nNothing was written. Decide from these numbers, then run without --plan once storage is confirmed.");
    return;
  }

  let raw = await loadFeed(provider);
  const notes = Object.entries(provider.notes()).filter(([, v]) => v > 0);
  log(`fetched: ${raw.boxers.length} fighters, ${raw.events.length} events, ${raw.bouts.length} bouts; ${provider.requests()} request(s) made, ${provider.cacheHits()} answered from the cache, ${(provider.bytes() / 1_048_576).toFixed(1)} MB downloaded, ${Math.round((Date.now() - started) / 1000)} s`);
  if (notes.length) console.log(`approximated or skipped:\n${notes.map(([k, v]) => `  ${k.padEnd(28)} ${v}`).join("\n")}`);
  if (provider.notes().boutsDroppedUnknownFighter > 0 && !flag("allow-incomplete")) {
    throw new CheckRefusedError(`${provider.notes().boutsDroppedUnknownFighter} fight(s) were left out because a fighter could not be fetched (see the "skipped" lines above). Run the same command again: what already succeeded is cached, so it only retries the rest. --allow-incomplete loads without them.`);
  }

  let source: DataProvider = provider;
  if (completeOnly) {
    const core = coherentCore(raw, provider.vendorRecords());
    if (core.fighters.size === 0) throw new Error("--complete-only: not one fighter's loaded fights add up to the vendor's career record (with their opponents', either), so there is nothing to load. Fetch more fighters (a bigger --fighters, or none) and try again.");
    const cut = restrictFeed(raw, core.fighters);
    console.log(`core (--complete-only): ${cut.boxers.length} of ${raw.boxers.length} fighters, ${cut.bouts.length} of ${raw.bouts.length} fights, ${cut.events.length} events. ${core.completeAlone} fighters add up to the vendor's record on their own; ${core.completeAlone - cut.boxers.length} of them are left out because an opponent in a fight that counts does not, and would show a short record. Every record in the core equals the vendor's career total.`);
    raw = cut;
    source = { ...provider, name: provider.name, fetchBoxers: async () => cut.boxers, fetchEvents: async () => cut.events, fetchBouts: async () => cut.bouts };
  } else if (maxFighters !== undefined) console.log(`selection: the ${maxFighters} most recently active fighters (and the fights between them). Their records come out short wherever an opponent was not taken; the records line below says how many (--complete-only keeps only the ones that are right).`);

  // --drop-conflicts: the fighters whose loaded fights come to more than the vendor's own career total are left out, with their fights, and listed; the rest is checked and loaded as usual.
  // Their opponents' records can only get shorter (partial, shown with the vendor's total), never become conflicts.
  // --keep-disputed: the fighters whose loaded fights come to more than the vendor's own career total stay, and are MARKED (`recordDisputed`): their pages show the vendor's total and
  // say that it and the vendor's own fight list disagree, instead of publishing the longer loaded record or leaving the fighter out. A mark is true or false for every fighter of a
  // load (so a re-load clears a mark whose conflict has gone); the daily update does not send one and leaves them as they are.
  if (keepDisputed) {
    const before = reconcileFeed(raw, provider.vendorRecords(), { today: todayIso(), days: LOAD_LAG_DAYS });
    const marked = new Set(before.conflicts.map((m) => m.externalId));
    // (the why-tally is printed once, with the records line below: the conflicts are still there after they are marked)
    console.log(`--keep-disputed: ${marked.size} fighter(s) whose loaded fights come to more than the vendor's career total are kept and marked (their pages show the vendor's total and say the two disagree)${marked.size ? " (first " + Math.min(20, marked.size) + "):" : "."}`);
    for (const m of before.conflicts.slice(0, 20)) console.log(`  ${m.name}: loaded ${m.loaded}, vendor ${m.vendor}`);
    const file = arg("disputed-file");
    if (file && marked.size) { fs.writeFileSync(file, disputedCsv(before.conflicts, explainConflicts(raw, provider.vendorRecords(), todayIso(), LOAD_LAG_DAYS))); console.log(`  all ${marked.size} are listed in ${file}`); }
    const boxers = raw.boxers.map((b) => ({ ...b, recordDisputed: marked.has(b.externalId) }));
    raw = { ...raw, boxers };
    source = { ...source, name: provider.name, fetchBoxers: async () => boxers };
  }
  if (dropConflicts) {
    const before = reconcileFeed(raw, provider.vendorRecords(), { today: todayIso(), days: LOAD_LAG_DAYS });
    const out = dropConflicted(raw, before);
    // the tally of WHY they conflict is read before they are dropped: afterwards there are none left to explain
    if (before.conflict && flag("explain-conflicts")) for (const line of describeConflictReport(explainConflicts(raw, provider.vendorRecords(), todayIso(), LOAD_LAG_DAYS), Number(arg("show") ?? 10))) console.log(line);
    if (out.dropped.length) {
      console.log(`--drop-conflicts: left out ${out.dropped.length} fighter(s) whose loaded fights come to more than the vendor's career total, and their ${out.fightsDropped} fights (first ${Math.min(20, out.dropped.length)}):`);
      for (const m of out.dropped.slice(0, 20)) console.log(`  ${m.name}: loaded ${m.loaded}, vendor ${m.vendor}`);
      const file = arg("dropped-file");
      if (file) { fs.writeFileSync(file, ["id,name,loaded,vendor", ...out.dropped.map((m) => [m.externalId, `"${m.name.replace(/"/g, '""')}"`, m.loaded, m.vendor].join(","))].join("\n") + "\n"); console.log(`  all ${out.dropped.length} are listed in ${file}`); }
      raw = out.feed;
      const cut = out.feed;
      source = { ...source, name: provider.name, fetchBoxers: async () => cut.boxers, fetchEvents: async () => cut.events, fetchBouts: async () => cut.bouts };
    } else console.log("--drop-conflicts: no fighter's record contradicts the feed; nothing left out.");
  }

  const { issues } = sanitizeFeed(raw, { today: todayIso() });
  const sev = countBySeverity(issues);
  console.log(`validator: ${sev.errors} error(s), ${sev.warnings} warning(s), ${sev.infos} note(s)`);
  for (const g of groupIssues(issues, 3)) {
    console.log(`  ${g.severity.toUpperCase().padEnd(7)} ${g.code}  x${g.count}`);
    for (const e of g.examples) console.log(`          ${e.entity} ${e.ref}: ${e.message}`);
  }
  // The one independent figure in the feed: each fighter's career record. A record the loaded fights do not add up to would be published wrongly.
  const gateOpts = { minComplete: Number(arg("min-complete") ?? 0.9), allowPartial: flag("allow-partial"), allowConflicts: flag("allow-conflicts") || keepDisputed };
  let gate = { ok: true, reasons: [] as string[] };
  if (!update) {
    const rec = reconcileFeed(raw, provider.vendorRecords(), { today: todayIso(), days: LOAD_LAG_DAYS });
    for (const line of describeReconciliation(rec)) console.log(line);
    if (rec.conflict) for (const line of describeConflictReport(explainConflicts(raw, provider.vendorRecords(), todayIso(), LOAD_LAG_DAYS), flag("explain-conflicts") ? Number(arg("show") ?? 10) : 0)) console.log(line);
    gate = recordGate(rec, gateOpts);
  }
  if (check) {
    process.exitCode = sev.errors || !gate.ok ? 1 : 0;
    if (!gate.ok) console.log(`\na load would be refused:\n  - ${gate.reasons.join("\n  - ")}`);
    console.log("\n--check: the database was not touched.");
    return;
  }
  if (!gate.ok) throw new CheckRefusedError(`Nothing was loaded, because ${gate.reasons.join(" Also, ")}`);
  if (sev.errors > 0 && !flag("allow-errors")) throw new CheckRefusedError(`The validator found ${sev.errors} error(s); nothing was loaded. Fix the cause (or pass --allow-errors to drop those rows and load the rest).`);

  const { ingest } = await import("../lib/ingest");
  // the vendor update gate (docs/vendor-gate-plan.md). VENDOR_GATE=observe records what each update changed in rows we hold (a report file, and lines in the log);
  // VENDOR_GATE=hold HOLDS the changes the policy says must wait: they are put back before the commit and become proposals for an administrator (/review/updates);
  // --gate-report shows the same and rolls the whole update back, writing nothing. A first load into an empty database is never held; --accept-all lets one update through
  // unheld (logged); --gate-baseline skips the flood guard for one night (the first night of holding does this by itself, so the pile left from before is recorded).
  const { gateSettings } = await import("../lib/watch/vendor-policy");
  const { gateHooks, GateRollback, GateRefusal, hasHeldBefore } = await import("../lib/watch/vendor-gate");
  const gateS = gateSettings();
  for (const w of gateS.warnings) console.log(`warning: ${w}`);
  const reportOnly = flag("gate-report");
  const acceptAll = flag("accept-all");
  const dbFile = process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "ringside.db");
  const hasData = !!db && (db.prepare("SELECT COUNT(*) c FROM boxers").get() as { c: number }).c > 0;
  const mode: "report" | "observe" | "hold" | null = reportOnly ? "report" : !update ? null : gateS.mode === "observe" ? "observe" : gateS.mode === "hold" && !acceptAll && hasData ? "hold" : null;
  if (gateS.mode === "hold" && update && !hasData && !reportOnly) console.log("vendor gate: the database holds no fighters yet, so there is nothing to hold changes against: this update goes in whole.");
  if (acceptAll && gateS.mode === "hold" && update) {
    console.log("vendor gate: --accept-all: this update is let through without being held (logged).");
    try { const { accountsDb, audit } = await import("../lib/accounts/store"); audit(accountsDb(), "operator", "update.accept_all", "vendor:boxing-data-api", JSON.stringify({ command: "vendor:backfill --update" })); } catch (e) { console.log(`vendor gate: could not write the audit row (${(e as Error).message})`); }
  }
  let rules: Awaited<ReturnType<typeof import("../lib/watch/rules")["listRules"]>> = [];
  if (mode === "hold") { // an administrator's standing rules: a change one of them accepts is not held
    const { accountsDb } = await import("../lib/accounts/store");
    rules = (await import("../lib/watch/rules")).listRules(accountsDb());
    if (rules.length) console.log(`vendor gate: ${rules.length} standing rule(s) in force`);
  }
  // the first night of holding records the pile left from before instead of being refused by the flood guard: no flag to remember (a night that is refused leaves no report, so the next still counts as the first)
  const firstHold = mode === "hold" && !hasHeldBefore(path.dirname(dbFile));
  if (firstHold) console.log("vendor gate: this is the first night of holding on this data folder: the flood guard is skipped once, so what the vendor has changed since before is recorded as proposals to decide on (or accept at once with the baseline button at /review/updates).");
  const vendorGate = mode ? gateHooks({ mode, rules, settings: gateS, log: (m) => console.log(m), baseline: flag("gate-baseline") || flag("baseline") || firstHold, dataDir: mode === "report" ? undefined : path.dirname(dbFile) }) : undefined;
  if (db && foreignFighters(db).total > 0 && !flag("no-backup") && !reportOnly) {
    const { backupDatabases } = await import("../lib/backup");
    const dbPath = process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "ringside.db");
    const backup = () => backupDatabases({ root: path.join(path.dirname(dbPath), "backups"), files: [{ name: "ringside", path: dbPath }], keep: 14 });
    let r;
    try { r = backup(); }
    catch (e) { // a backup folder is named to the second: two loads a second apart would collide, so wait it out once
      if (!/already exists/.test(String(e))) throw e;
      await new Promise((ok) => setTimeout(ok, 1100)); r = backup();
    }
    log(`backed up the database first: ${r.dir}`);
  }
  let report;
  try { report = await ingest(db!, source, { strict: !flag("allow-errors"), gate: vendorGate }); }
  catch (e) {
    if (e instanceof GateRollback) { console.log("\n--gate-report: the update was rolled back; the database was not changed."); return; }
    if (e instanceof GateRefusal) throw new CheckRefusedError(`${e.message}. If this is a real change of format, look at it first; to record this one night anyway as the baseline use --gate-baseline, to let it through unheld use --accept-all, or tune VENDOR_GATE_MAX_FIELD_SHARE, VENDOR_GATE_MAX_FIELD_ROWS and VENDOR_GATE_MAX_NIGHT.`);
    throw e;
  }
  if (vendorGate && mode === "hold") { // the update is committed with the held values put back: now the held changes become proposals
    const { accountsDb } = await import("../lib/accounts/store");
    const f = vendorGate.flush(accountsDb());
    if (f) console.log(`vendor gate: ${f.held} change(s) held for an administrator (${f.added} new proposal(s), ${f.updated} updated, ${f.unchanged} already waiting, ${f.remembered} rejected before and still the same, ${f.superseded} no longer true). Decide on them at /review/updates.`);
  }
  log(`loaded: ${Object.entries(report.counts).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${v}`).join(", ")}; ${report.errors} error(s), ${report.warnings} warning(s) (run ${report.runId})`);
  if (update) { // the feed held only recent fights, so judge the careers as the database now has them
    const rec = reconcileDb(db!, provider.vendorRecords(), raw.boxers.map((b) => b.externalId), { today: todayIso(), days: LAG_DAYS });
    console.log("after the update:");
    for (const line of describeReconciliation(rec)) console.log(line);
  }
  console.log("\nRatings were recomputed. A running app notices the change by itself: its next request rebuilds the world (no restart).");
  // round 253 (option 3): the plan's allowance as the gateway last told it; the nightly job keeps it for the health page and the administrators' page
  { const a = provider.allowance(); if (a) console.log(`vendor allowance: ${a.remaining} of ${a.limit} requests left${a.resetsAt ? ` (resets at ${a.resetsAt})` : ""}`); }
  if (update && db) { const left = provider.notes().boutsOutsideSelection; writeCatchup(catchupPath(mainDbFile()), provider.oldestLeft(), left); if (left > 0 && provider.oldestLeft()) console.log(`catch-up: the next night starts no later than ${provider.oldestLeft()} (the oldest fight left)`); }
  if (update) { const line = skippedSummary(provider.notes()); if (line) console.log(line); } // last, so `tail -n 3` of the log finds it
}
main().catch((e) => { console.error(`\n${e instanceof Error ? e.message : e}`); process.exit(exitCodeFor(e)); });

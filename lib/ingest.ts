import { applyCorrections } from "./accounts/corrections";
import { outOfRecords } from "./bare-knuckle";
import { clearSettledMarks } from "./in-records";
import { isExhibition } from "./exhibitions";
import { applyFightCorrections, mergeStoredDuplicates } from "./fight-corrections";
import { fillMoreTitles } from "./more-titles";
import { rereadWikiPlaces, placeStoredCards, fixCardCountries, placeUkNations, placeListedUkCards } from "./card-places";
import { countriesFromWikidata } from "./fighter-places";
import { applyFighterCorrections } from "./fighter-merge";
import type { DatabaseSync } from "node:sqlite";
import { demoProvider } from "./providers/demo";
import { licensedProvider } from "./providers/licensed";
import { fileProvider } from "./providers/file";
import type { DataProvider } from "./providers";
import { normalizeDivision } from "./divisions";
import { DIVISION_ISSUE, farDivisionFights } from "./division-far";
import { isStoppage } from "./methods";
import { nowMs, todayIso } from "./clock";
import { loadFeed } from "./feed";
import { countBySeverity, sanitizeFeed, type Issue } from "./validate";
import { writeMoney } from "./ingest-money";
import { slugify } from "./slug";
import { bumpDbVersion } from "./db-version";
import type { GateHooks } from "./watch/vendor-gate";

const K = 24;

export function getProvider(): DataProvider {
  if (process.env.BOXING_PROVIDER === "licensed") return licensedProvider();
  if (process.env.BOXING_PROVIDER === "file") {
    if (!process.env.BOXING_FILE) throw new Error("Set BOXING_FILE to the JSON feed path when BOXING_PROVIDER=file.");
    return fileProvider(process.env.BOXING_FILE);
  }
  return demoProvider(new Date(nowMs()));
}

export { slugify };

/** The validator has already rejected unknown divisions, so this never returns null for rows that reach the database. */
const division = (raw: string): string => normalizeDivision(raw) as string;

/** Unique slugs across a table, including rows that already exist from earlier ingests. */
function slugger(db: DatabaseSync, table: "boxers" | "people" | "orgs") {
  const taken = new Set((db.prepare(`SELECT slug FROM ${table}`).all() as { slug: string }[]).map((r) => r.slug));
  return (name: string) => {
    const base = slugify(name) || "x";
    let slug = base, n = 2;
    while (taken.has(slug)) slug = `${base}-${n++}`;
    taken.add(slug);
    return slug;
  };
}

const num = (v: number | null | undefined) => (v === undefined || v === null || Number.isNaN(v) ? null : v);

export interface IngestReport {
  runId: number;
  counts: Record<string, number>;
  dropped: Record<string, number>;
  issues: Issue[];
  errors: number;
  warnings: number;
}

/**
 * Loads a provider's feed, validates it, writes the clean rows, recomputes ratings, and records the run.
 * Rows that fail validation are dropped and reported, never written. With `strict`, any error aborts before the database is touched.
 */
export async function ingest(db: DatabaseSync, provider = getProvider(), opts: { strict?: boolean; gate?: GateHooks } = {}): Promise<IngestReport> {
  const raw = await loadFeed(provider);
  const { feed, issues, dropped } = sanitizeFeed(raw, { today: todayIso() });
  const sev = countBySeverity(issues);
  if (opts.strict && sev.errors > 0) throw new Error(`Feed has ${sev.errors} error(s); first: ${issues.find((i) => i.severity === "error")?.message}. Run \`npm run data:check\` for the full report.`);
  const { boxers, events, bouts, people, orgs, stints, weighIns, officials, scorecards, corners, punches, financials, purses, broadcasts, earnings, officialRankings } = feed;
  const src = (s?: string) => s ?? `provider:${provider.name}`;

  // round 270 (option 3): the fights this load adds (a fight already held keeps its division: the upsert does not change it)
  const lastBout = (db.prepare("SELECT COALESCE(MAX(id), 0) m FROM bouts").get() as { m: number }).m;
  let added: number[] = [];
  db.exec("BEGIN IMMEDIATE"); // the write lock first, so another writer is waited for (busy_timeout) rather than failing on a snapshot that went stale while this one read
  try {
    opts.gate?.before(db, feed); // the vendor update gate (docs/vendor-gate-plan.md): it copies the rows this feed touches, to compare them after the writes below
    // ----- organisations & people -----
    const orgSlug = slugger(db, "orgs");
    const og = new Map<string, number>();
    const insO = db.prepare(`INSERT INTO orgs (external_id, slug, name, kind, country, city) VALUES (?,?,?,?,?,?)
      ON CONFLICT(external_id) DO UPDATE SET name=excluded.name, kind=excluded.kind, country=COALESCE(excluded.country, orgs.country), city=COALESCE(excluded.city, orgs.city) RETURNING id`);
    for (const o of orgs) og.set(o.externalId, (insO.get(o.externalId, orgSlug(o.name), o.name, o.kind, o.country ?? null, o.city ?? null) as { id: number }).id);

    const personSlug = slugger(db, "people");
    const pe = new Map<string, number>();
    const insP = db.prepare(`INSERT INTO people (external_id, slug, name, country, wikidata_id) VALUES (?,?,?,?,?)
      ON CONFLICT(external_id) DO UPDATE SET name=excluded.name, country=COALESCE(excluded.country, people.country), wikidata_id=COALESCE(excluded.wikidata_id, people.wikidata_id) RETURNING id`);
    for (const p of people) pe.set(p.externalId, (insP.get(p.externalId, personSlug(p.name), p.name, p.country ?? null, p.wikidataId ?? null) as { id: number }).id);

    // ----- boxers -----
    const boxerSlug = slugger(db, "boxers");
    const bx = new Map<string, number>();
    const insB = db.prepare(`INSERT INTO boxers (external_id, slug, name, nickname, country, birth_year, stance, height_cm, reach_cm, weight_class, turned_pro, active, photo_url,
        birth_date, birth_place, residence, wikidata_id, boxrec_id, aliases, debut_date, retired_date, sex, vendor_wins, vendor_losses, vendor_draws, vendor_ko_wins, vendor_stopped, record_disputed)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(external_id) DO UPDATE SET name=excluded.name, active=excluded.active, reach_cm=excluded.reach_cm, height_cm=excluded.height_cm,
        stance=excluded.stance, sex=excluded.sex,
        weight_class=excluded.weight_class,
        country = CASE WHEN excluded.country IS NOT NULL AND excluded.country NOT IN ('', 'Unknown') THEN excluded.country ELSE boxers.country END,
        birth_year = COALESCE(excluded.birth_year, boxers.birth_year), turned_pro = COALESCE(excluded.turned_pro, boxers.turned_pro), nickname = COALESCE(excluded.nickname, boxers.nickname),
        photo_credit = CASE WHEN excluded.photo_url IS NOT NULL THEN NULL ELSE boxers.photo_credit END,
        photo_url = COALESCE(excluded.photo_url, boxers.photo_url),
        birth_date = COALESCE(excluded.birth_date, boxers.birth_date), birth_place = COALESCE(excluded.birth_place, boxers.birth_place),
        residence = COALESCE(excluded.residence, boxers.residence), wikidata_id = COALESCE(excluded.wikidata_id, boxers.wikidata_id),
        boxrec_id = COALESCE(excluded.boxrec_id, boxers.boxrec_id), aliases = COALESCE(excluded.aliases, boxers.aliases),
        debut_date = COALESCE(excluded.debut_date, boxers.debut_date), retired_date = excluded.retired_date,
        vendor_wins = COALESCE(excluded.vendor_wins, boxers.vendor_wins), vendor_losses = COALESCE(excluded.vendor_losses, boxers.vendor_losses), vendor_draws = COALESCE(excluded.vendor_draws, boxers.vendor_draws),
        vendor_ko_wins = COALESCE(excluded.vendor_ko_wins, boxers.vendor_ko_wins), vendor_stopped = COALESCE(excluded.vendor_stopped, boxers.vendor_stopped),
        record_disputed = COALESCE(excluded.record_disputed, boxers.record_disputed)
      RETURNING id`);
    // round 355: a feed that does not say keeps what we hold (4,000 fighters came without a gender, and each load read that as a man); a new fighter is a man until told
    const heldSex = db.prepare("SELECT sex FROM boxers WHERE external_id = ?");
    for (const b of boxers) {
      const row = insB.get(b.externalId, boxerSlug(b.name), b.name, b.nickname ?? null, b.country, b.birthYear, b.stance, b.heightCm, b.reachCm,
        division(b.weightClass), b.turnedPro, b.active ? 1 : 0, b.photoUrl ?? null, b.birthDate ?? null, b.birthPlace ?? null, b.residence ?? null,
        b.wikidataId ?? null, b.boxrecId ?? null, b.aliases?.length ? JSON.stringify(b.aliases) : null, b.debutDate ?? null, b.retiredDate ?? null,
        b.sex ?? (heldSex.get(b.externalId) as { sex: string | null } | undefined)?.sex ?? "male", b.careerRecord?.wins ?? null, b.careerRecord?.losses ?? null, b.careerRecord?.draws ?? null, b.careerRecord?.koWins ?? null, b.careerRecord?.stopped ?? null, b.recordDisputed === undefined ? null : b.recordDisputed ? 1 : 0) as { id: number };
      bx.set(b.externalId, row.id);
    }

    // ----- events & bouts -----
    const ev = new Map<string, number>();
    const insE = db.prepare(`INSERT INTO events (external_id, name, date, venue, city, country, poster_url, promoter_org_id, broadcaster, attendance, status) VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(external_id) DO UPDATE SET name=excluded.name, date=excluded.date, poster_url=excluded.poster_url, status=excluded.status,
        promoter_org_id=COALESCE(excluded.promoter_org_id, events.promoter_org_id), broadcaster=COALESCE(excluded.broadcaster, events.broadcaster),
        attendance=COALESCE(excluded.attendance, events.attendance) RETURNING id`);
    for (const e of events) {
      ev.set(e.externalId, (insE.get(e.externalId, e.name, e.date, e.venue, e.city, e.country, e.posterUrl ?? null,
        e.promoterExternalId ? og.get(e.promoterExternalId) ?? null : null, e.broadcaster ?? null, num(e.attendance), e.status ?? null) as { id: number }).id);
    }
    const bo = new Map<string, number>();
    const insBo = db.prepare(`INSERT INTO bouts (external_id, event_id, red_id, blue_id, weight_class, rounds, winner_id, method, end_round, title, position,
        round_time, kd_red, kd_blue, odds_red, odds_blue, contract_lb, title_org_id, title_vacant, status, vendor_scores, more_titles)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?23)
      ON CONFLICT(external_id) DO UPDATE SET title=excluded.title, more_titles=excluded.more_titles,
        -- a feed that flags a fight's result unsettled (a word for it the importer cannot read, a status it does not know, two listings that disagree: ?22 = 1) does not erase a stored
        -- result: it stays until the feed names another one. A feed with plainly no result still clears it, and a cancelled fight takes what the feed says.
        winner_id = CASE WHEN ?22 = 1 AND excluded.method IS NULL AND COALESCE(excluded.status, '') <> 'cancelled' THEN bouts.winner_id ELSE excluded.winner_id END,
        method = CASE WHEN ?22 = 1 AND excluded.method IS NULL AND COALESCE(excluded.status, '') <> 'cancelled' THEN bouts.method ELSE excluded.method END,
        end_round = CASE WHEN ?22 = 1 AND excluded.method IS NULL AND COALESCE(excluded.status, '') <> 'cancelled' THEN bouts.end_round ELSE excluded.end_round END,
        round_time=excluded.round_time, kd_red=excluded.kd_red, kd_blue=excluded.kd_blue, odds_red=excluded.odds_red, odds_blue=excluded.odds_blue,
        contract_lb=excluded.contract_lb, title_org_id=excluded.title_org_id, title_vacant=excluded.title_vacant, status=excluded.status, vendor_scores=COALESCE(excluded.vendor_scores, bouts.vendor_scores) RETURNING id`);
    for (const b of bouts) {
      bo.set(b.externalId, (insBo.get(b.externalId, ev.get(b.eventExternalId)!, bx.get(b.redExternalId)!, bx.get(b.blueExternalId)!, division(b.weightClass), b.rounds,
        b.winnerExternalId ? bx.get(b.winnerExternalId)! : null, b.method, b.endRound, b.title, b.position,
        b.roundTime ?? null, num(b.kdRed), num(b.kdBlue), num(b.oddsRed), num(b.oddsBlue), num(b.contractLb),
        b.titleOrgExternalId ? og.get(b.titleOrgExternalId) ?? null : null, b.titleVacant === undefined ? null : b.titleVacant ? 1 : 0, b.status ?? null, b.scores?.length ? JSON.stringify(b.scores) : null, b.resultUnsettled ? 1 : 0, b.moreTitles?.length ? JSON.stringify(b.moreTitles) : null) as { id: number }).id);
    }

    // ----- detail rows: replaced per source / per bout so a re-ingest never duplicates, and other sources' rows survive -----
    if (stints.length) {
      for (const s of new Set(stints.map((s) => src(s.source)))) db.prepare("DELETE FROM team_stints WHERE source = ?").run(s);
      const ins = db.prepare("INSERT INTO team_stints (boxer_id, role, person_id, org_id, start_date, end_date, source) VALUES (?,?,?,?,?,?,?)");
      for (const s of stints) ins.run(bx.get(s.boxerExternalId)!, s.role, s.personExternalId ? pe.get(s.personExternalId) ?? null : null, s.orgExternalId ? og.get(s.orgExternalId) ?? null : null, s.start ?? null, s.end ?? null, src(s.source));
    }
    if (weighIns.length) {
      const ins = db.prepare(`INSERT INTO weigh_ins (bout_id, boxer_id, official_lb, fight_night_lb, limit_lb, made_weight, source) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(bout_id, boxer_id) DO UPDATE SET official_lb=excluded.official_lb, fight_night_lb=excluded.fight_night_lb, limit_lb=excluded.limit_lb, made_weight=excluded.made_weight, source=excluded.source`);
      for (const w of weighIns) ins.run(bo.get(w.boutExternalId)!, bx.get(w.boxerExternalId)!, num(w.officialLb), num(w.fightNightLb), num(w.limitLb), w.madeWeight === undefined ? null : w.madeWeight ? 1 : 0, src(w.source));
    }
    const boutIds = [...bo.values()];
    added = boutIds.filter((id) => id > lastBout);
    const wipe = (table: "officials" | "scorecards" | "corners" | "punch_stats") => {
      const del = db.prepare(`DELETE FROM ${table} WHERE bout_id = ?`);
      for (const id of boutIds) del.run(id);
    };
    if (officials.length) {
      wipe("officials");
      const ins = db.prepare("INSERT INTO officials (bout_id, role, person_id, seat) VALUES (?,?,?,?)");
      for (const o of officials) ins.run(bo.get(o.boutExternalId)!, o.role, pe.get(o.personExternalId)!, num(o.seat));
    }
    if (scorecards.length) {
      wipe("scorecards");
      const ins = db.prepare("INSERT INTO scorecards (bout_id, judge_id, seat, red_score, blue_score) VALUES (?,?,?,?,?)");
      for (const s of scorecards) ins.run(bo.get(s.boutExternalId)!, pe.get(s.judgeExternalId)!, s.seat, s.red, s.blue);
    }
    // the sanctioning bodies' lists: always a whole snapshot, so the old one goes (a provider with none leaves what is stored alone). A fighter on a list is linked when we hold them,
    // from this batch or from an earlier load; otherwise the row keeps the name it came with
    if (officialRankings.length) {
      db.exec("DELETE FROM official_rankings");
      const known = db.prepare("SELECT id FROM boxers WHERE external_id = ?");
      const idOf = (ext: string | null) => (ext ? bx.get(ext) ?? (known.get(ext) as { id: number } | undefined)?.id ?? null : null);
      const ins = db.prepare("INSERT INTO official_rankings (body, division, sex, kind, rank, boxer_id, name, title_type, vacant, updated_at, position) VALUES (?,?,?,?,?,?,?,?,?,?,?)");
      for (const r of officialRankings) {
        let pos = 0;
        for (const c of r.champions) ins.run(r.body, r.division, r.sex, "champion", null, idOf(c.boxerExternalId), c.name, c.titleType, c.vacant ? 1 : 0, r.updatedAt, pos++);
        for (const c of r.contenders) ins.run(r.body, r.division, r.sex, "contender", c.rank, idOf(c.boxerExternalId), c.name, null, c.vacant ? 1 : 0, r.updatedAt, pos++);
      }
    }
    if (corners.length) {
      wipe("corners");
      const ins = db.prepare("INSERT INTO corners (bout_id, boxer_id, role, person_id) VALUES (?,?,?,?)");
      for (const c of corners) ins.run(bo.get(c.boutExternalId)!, bx.get(c.boxerExternalId)!, c.role, pe.get(c.personExternalId)!);
    }
    if (punches.length) {
      wipe("punch_stats");
      const ins = db.prepare("INSERT INTO punch_stats (bout_id, boxer_id, round, thrown, landed, power_thrown, power_landed, jab_thrown, jab_landed) VALUES (?,?,?,?,?,?,?,?,?)");
      for (const p of punches) ins.run(bo.get(p.boutExternalId)!, bx.get(p.boxerExternalId)!, p.round, p.thrown, p.landed, p.powerThrown, p.powerLanded, num(p.jabThrown), num(p.jabLanded));
    }
    writeMoney(db, { ev, bo, bx }, { financials, purses, broadcasts, earnings });
    opts.gate?.after(db, feed); // compares before the commit: it may only read, and "report" mode throws here so that everything above is rolled back
    db.exec("COMMIT");
  } catch (e) {
    // a full disk makes SQLite roll the transaction back itself, so this ROLLBACK can fail ("no transaction is active"): that must not hide the error that matters
    try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
    throw e;
  }
  // sourced corrections that editors accepted are put back over what the vendor just wrote (they would otherwise be undone by every daily update);
  // ratings are recomputed straight after, so a corrected result is in them
  try { applyCorrections(db); } catch (e) { console.error("corrections not applied:", (e as Error).message); }
  // profiles and fights the owner fixed by hand (one person under two profiles, a fight listed twice): put back over what the supplier just wrote,
  // before the ratings count them
  try { const r = applyFighterCorrections(db); for (const m of r.merged) console.log(`[fighter-corrections] ${m.name}: ${m.from} merged into ${m.into} (${m.fights} fight(s))`); for (const x of [...r.unlinked, ...r.cleared, ...r.placed.map((x) => `country: ${x}`), ...(r.renamed ?? []).map((x) => `rename: ${x}`), ...(r.born ?? []).map((x) => `born: ${x}`), ...(r.womenByRule ?? []).map((x) => `set to female by the rule: ${x}`), ...(r.split ?? [])]) console.log(`[fighter-corrections] ${x}`); for (const w of [...r.waiting, ...r.refused]) console.warn(`[fighter-corrections] ${w}`); } catch (e) { console.error("fighter corrections not applied:", (e as Error).message); }
  try { fillMoreTitles(db); } catch (e) { console.error("other titles not filled:", (e as Error).message); }
  try { const r = applyFightCorrections(db); if (r.touched.length) (await import("./watch/results")).markExcess(db, r.touched); for (const w of r.waiting) console.warn(`[fight-corrections] waiting: ${w}`); } catch (e) { console.error("fight corrections not applied:", (e as Error).message); }
  // round 348: a correction made by hand after the entry was decided stands over it, as it does when the site starts
  try { applyCorrections(db); } catch (e) { console.error("corrections not applied:", (e as Error).message); }
  // and copies of one fight that came in on different nights (an update merges only within its own batch)
  try { for (const m of mergeStoredDuplicates(db)) console.log(`[duplicates] ${m.fighters} (${m.date}): kept ${m.kept}, removed ${m.dropped.join(", ")}`); } catch (e) { console.error("stored duplicates not merged:", (e as Error).message); }
  // round 324: a mark that no longer fits comes off, as amateur bouts are in no record
  try { const n = clearSettledMarks(db).length; if (n) console.log(`[records] ${n} record(s) no longer marked disputed: the held fights that count fit the supplier's total`); } catch (e) { console.error("disputed marks not reviewed:", (e as Error).message); }
  // round 354: Wikipedia cards with a state or a town for a country
  try { for (const c of rereadWikiPlaces(db)) console.log(`[card-places] ${c.name}: "${c.from}" -> ${c.to}`); } catch (e) { console.error("Wikipedia card places not read again:", (e as Error).message); }
  // cards the supplier placed in one piece ("Mexico", "Las Vegas"): a country from their own text, or from their city
  try { for (const c of placeStoredCards(db)) console.log(`[card-places] ${c.name}: "${c.from}" -> ${c.city}, ${c.country}`); } catch (e) { console.error("cards not placed:", (e as Error).message); }
  // round 307: cards in a US Georgia city given the country Georgia, and countries given as a two-letter code ("MX", "CA")
  try { for (const c of fixCardCountries(db)) console.log(`[card-places] ${c.name}: ${c.city}, ${c.from} -> ${c.country}`); } catch (e) { console.error("card countries not fixed:", (e as Error).message); }
  // round 309: British venues given as the city, and towns, from data/corrections/uk-places.json (before the nation rule)
  try { for (const c of placeListedUkCards(db)) console.log(`[card-places] ${c.name}: ${c.from}, United Kingdom -> ${c.city}, ${c.country}`); } catch (e) { console.error("listed UK places not applied:", (e as Error).message); }
  // round 308: "United Kingdom" cards to the nation their city's other cards name (Bethnal Green: England)
  try { for (const c of placeUkNations(db)) console.log(`[card-places] ${c.name}: ${c.city}, United Kingdom -> ${c.nation}`); } catch (e) { console.error("UK cards not placed in their nation:", (e as Error).message); }
  // fighters the supplier gave no country, whose Wikidata person names one
  try { for (const f of countriesFromWikidata(db)) console.log(`[fighter-places] ${f.name}: ${f.country} (Wikidata ${f.qid})`); } catch (e) { console.error("fighter countries not filled:", (e as Error).message); }
  // round 234: a fight added from Wikipedia that the vendor has now brought itself is taken away, so it is not shown twice
  // round 253 (option 1): handed over: a correction on the Wikipedia copy moves to the vendor's, and where the two differ is listed (/review/handover)
  try {
    const { handOver } = await import("./watch/handover"); const { accountsDbIfAny } = await import("./accounts/store");
    const h = handOver(db, accountsDbIfAny());
    if (h.length) console.log(`[wikipedia] ${h.length} fight(s) added from Wikipedia are now in the vendor's data: removed; ${h.filter((x) => x.differs.length).length} told differently by the vendor, ${h.reduce((n, x) => n + x.carried.length, 0)} correction(s) moved to the vendor's copy`);
  } catch (e) { console.error("Wikipedia duplicates not checked:", (e as Error).message); }
  // round 256 (option 3): judges' scores an administrator approved from Wikipedia, put back where the fight has none (after a load from scratch)
  try { const { replayScores } = await import("./watch/fight-scores"); const { accountsDbIfAny } = await import("./accounts/store"); const acc = accountsDbIfAny(); const n = acc ? replayScores(db, acc) : 0; if (n) console.log(`[wikipedia] judges' scores put back on ${n} fight(s)`); } catch (e) { console.error("Wikipedia scores not put back:", (e as Error).message); }
  // round 257 (option 5): approved referees, where a load left the fight without one
  try { const { replayReferees } = await import("./watch/fight-referee"); const { accountsDbIfAny } = await import("./accounts/store"); const acc = accountsDbIfAny(); const n = acc ? replayReferees(db, acc) : 0; if (n) console.log(`[wikipedia] referees put back on ${n} fight(s)`); } catch (e) { console.error("Wikipedia referees not put back:", (e as Error).message); }
  // round 238: a coming fight from the online schedules that the vendor now has, or whose date is three days gone, is taken away
  try { const { dropOnlineFixtures } = await import("./watch/fixtures"); const r = dropOnlineFixtures(db); if (r.vendor || r.past) console.log(`[fixtures] coming fights from the online schedules removed: ${r.vendor} now the vendor's, ${r.past} past their date`); } catch (e) { console.error("online fixtures not tidied:", (e as Error).message); }
  // round 235: a fighter added from Wikidata whom the vendor now seems to hold too is reported for a merge decision (never merged here)
  try { const { wikidataTwins } = await import("./watch/new-boxers"); for (const t of wikidataTwins(db)) console.warn(`[wikidata] ${t.added} may be the vendor's ${t.vendor}: decide a merge in the fighter corrections`); } catch (e) { console.error("Wikidata fighters not compared:", (e as Error).message); }
  // round 270 (the owner's option 3): a fight this load added in a division far from both fighters' own is kept as sent, and marked: an issue of the run,
  // shown first on Retirement rounds, Division, until a source corrects it
  let farNew = 0;
  try {
    const far = farDivisionFights(db, new Set(added)).fights;
    for (const f of far.slice(0, 200)) issues.push({ severity: "warning", code: DIVISION_ISSUE, entity: "bout", ref: f.ext ?? String(f.id), message: `${f.red} v ${f.blue} (${f.date}) sent as ${f.wc}; both fighters' own divisions are ${f.usual.join(" and ")}: likely ${f.likely}` });
    farNew = Math.min(far.length, 200);
    if (far.length) console.warn(`[divisions] ${far.length} fight(s) in this load sent in a division far from both fighters' own: kept as sent and marked (Retirement rounds, Division)`);
  } catch (e) { console.error("divisions not checked:", (e as Error).message); }
  sev.warnings += farNew;
  recomputeRatings(db);

  // ----- record the run: what came in, what was dropped, and the issues found -----
  const counts = { boxers: boxers.length, events: events.length, bouts: bouts.length, people: people.length, orgs: orgs.length, stints: stints.length, weighIns: weighIns.length, officials: officials.length, scorecards: scorecards.length, corners: corners.length, punches: punches.length, financials: financials.length, purses: purses.length, broadcasts: broadcasts.length, earnings: earnings.length };
  const runId = Number((db.prepare("INSERT INTO ingest_runs (at, provider, errors, warnings, infos, counts, dropped) VALUES (?,?,?,?,?,?,?)").run(new Date().toISOString(), provider.name, sev.errors, sev.warnings, sev.infos, JSON.stringify(counts), JSON.stringify(dropped)) as { lastInsertRowid: number | bigint }).lastInsertRowid);
  const keep = [...issues].sort((a, b) => ({ error: 0, warning: 1, info: 2 }[a.severity] - { error: 0, warning: 1, info: 2 }[b.severity])).slice(0, 400);
  const insI = db.prepare("INSERT INTO ingest_issues (run_id, severity, code, entity, ref, message) VALUES (?,?,?,?,?,?)");
  db.exec("BEGIN IMMEDIATE");
  for (const i of keep) insI.run(runId, i.severity, i.code, i.entity, i.ref, i.message);
  db.exec("COMMIT");
  if (sev.errors || sev.warnings) console.warn(`[ingest] ${provider.name}: ${sev.errors} error(s), ${sev.warnings} warning(s); dropped ${JSON.stringify(dropped)}. Run \`npm run data:check\` for details.`);

  // New profiles get headshots straight away when the resolver is enabled (real data only: the demo fighters are fictional).
  if (process.env.MEDIA_RESOLVER === "wikimedia") {
    const { resolveMissingMedia } = await import("./media/resolve");
    await resolveMissingMedia(db, { limit: Number(process.env.MEDIA_RESOLVER_BATCH ?? 100), log: (m) => console.log("[media]", m) });
  }
  bumpDbVersion(); // a change made by this process shows at once: only another process's change waits for the world to settle (lib/world.ts)
  return { runId, counts, dropped, issues, errors: sev.errors, warnings: sev.warnings };
}

/** Replays every completed bout chronologically with Elo (K=24, KO bonus). */
export function recomputeRatings(db: DatabaseSync) {
  // round 297: exhibitions and bare-knuckle bouts stay out of the ratings, as they stay out of records (lib/world.ts); round 299: Team Combat League too
  const rows = (db.prepare(`SELECT b.id, e.date, e.name ev, b.red_id r, b.blue_id u, b.winner_id w, b.method m, rb.name rn, ub.name un
    FROM bouts b JOIN events e ON e.id=b.event_id LEFT JOIN boxers rb ON rb.id=b.red_id LEFT JOIN boxers ub ON ub.id=b.blue_id
    WHERE b.method IS NOT NULL AND b.method != 'NC' ORDER BY e.date, b.id`).all() as
    { id: number; date: string; ev: string | null; r: number; u: number; w: number | null; m: string; rn: string | null; un: string | null }[])
    .filter((x) => !outOfRecords(x.ev) && !isExhibition(x.date, x.rn ?? "", x.un ?? ""));
  const rating = new Map<number, number>();
  const get = (id: number) => rating.get(id) ?? 1500;
  db.exec("BEGIN IMMEDIATE; DELETE FROM rating_history; UPDATE boxers SET rating = 1500;");
  try {
    const ins = db.prepare("INSERT INTO rating_history (boxer_id, bout_id, date, rating, opp_rating) VALUES (?,?,?,?,?)");
    for (const x of rows) {
      const ra = get(x.r), rb = get(x.u);
      const ea = 1 / (1 + Math.pow(10, (rb - ra) / 400));
      const sa = x.w === x.r ? 1 : x.w === x.u ? 0 : 0.5;
      const k = K * (isStoppage(x.m) ? 1.15 : 1);
      const na = ra + k * (sa - ea), nb = rb + k * (1 - sa - (1 - ea));
      rating.set(x.r, na); rating.set(x.u, nb);
      ins.run(x.r, x.id, x.date, na, rb);
      ins.run(x.u, x.id, x.date, nb, ra);
    }
    const upd = db.prepare("UPDATE boxers SET rating=? WHERE id=?");
    for (const [id, r] of rating) upd.run(r, id);
    db.exec("COMMIT");
  } catch (e) {
    // an error half way (a full disk) must leave the old ratings whole and the connection outside a transaction: the site's connection lives on after it
    try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
    throw e;
  }
}

import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeBoxer, miniFeed, providerOf, tempDb } from "./helpers";
import type { DatabaseSync } from "node:sqlite";
import type { FeedData } from "../lib/feed";
import type { FighterCorrection } from "../lib/fighter-merge";

const cleanup = tempDb("fighter-merge");
const file = path.join(os.tmpdir(), `fighter-corrections-${process.pid}.json`);
process.env.FIGHTER_CORRECTIONS = file;
process.env.FIGHT_CORRECTIONS = path.join(os.tmpdir(), `fighter-merge-fights-${process.pid}.json`);
fs.writeFileSync(process.env.FIGHT_CORRECTIONS, "[]");
after(() => { cleanup(); for (const f of [file, process.env.FIGHT_CORRECTIONS!]) fs.rmSync(f, { force: true }); });
let fm: typeof import("../lib/fighter-merge");
let lib: { ingest: typeof import("../lib/ingest").ingest; recompute: typeof import("../lib/ingest").recomputeRatings; getDb: typeof import("../lib/db").getDb; acc: typeof import("../lib/accounts/store").accountsDb };
let db: DatabaseSync;

/** Fighter A under a second profile, A2 (the supplier's older record: an earlier fight, a stance A lacks); C and D are two people with one name. */
function feed(): FeedData {
  const f = miniFeed();
  f.events = [...f.events, { externalId: "E0", name: "Early Night", date: "2023-03-01", venue: "Hall", city: "Leeds", country: "England" }];
  f.boxers = [
    { ...f.boxers[0], stance: null, birthDate: "1995-06-08", birthYear: 1995, country: "England", heightCm: 173 }, f.boxers[1],
    makeBoxer("A2", "Lightweight", { name: f.boxers[0].name, stance: "Orthodox", birthDate: "1995-06-08", birthYear: 1995, country: "England", heightCm: 173, birthPlace: "Sunderland" }),
    makeBoxer("X", "Lightweight", { name: "Opponent X" }),
  ];
  f.bouts = [...f.bouts, { externalId: "E0-1", eventExternalId: "E0", redExternalId: "A2", blueExternalId: "X", weightClass: "Lightweight", rounds: 6, winnerExternalId: "A2", method: "UD", endRound: 6, title: null, position: 0 }];
  f.weighIns = [...f.weighIns, { boutExternalId: "E0-1", boxerExternalId: "A2", officialLb: 134, limitLb: 135, madeWeight: true }];
  return f;
}
const MERGE: FighterCorrection = { merge: "A2", into: "A", reason: "one person under two profiles (test)", decided: "owner, 2026-12-18" };
const fightsOf = (ext: string) => (db.prepare("SELECT count(*) n FROM bouts b JOIN boxers x ON x.id IN (b.red_id, b.blue_id) WHERE x.external_id = ?").get(ext) as { n: number }).n;
const row = (ext: string) => db.prepare("SELECT id, slug, stance, birth_place, debut_date FROM boxers WHERE external_id = ?").get(ext) as { id: number; slug: string; stance: string | null; birth_place: string | null } | undefined;

before(async () => {
  fm = await import("../lib/fighter-merge");
  const ing = await import("../lib/ingest");
  lib = { ingest: ing.ingest, recompute: ing.recomputeRatings, getDb: (await import("../lib/db")).getDb, acc: (await import("../lib/accounts/store")).accountsDb };
  db = await lib.getDb();
});

test("the report finds the two profiles; a merge moves the fights, weights and follows, fills blanks, keeps the old address; the next load does not undo it", async () => {
  fs.writeFileSync(file, "[]");
  await lib.ingest(db, providerOf(feed()));
  const found = fm.findDuplicateFighters(db, []);
  assert.equal(found.length, 1);
  assert.equal(found[0].level, "same birth date");
  assert.deepEqual(found[0].profiles.map((p) => p.ext).sort(), ["A", "A2"]);
  assert.deepEqual(found[0].against, []);

  const oldSlug = row("A2")!.slug, keptSlug = row("A")!.slug;
  // people attached things to both profiles
  const acc = lib.acc();
  acc.prepare("INSERT INTO users (id, username, pw_hash, created_at) VALUES (1, 'u1', 'x', '2026-01-01'), (2, 'u2', 'x', '2026-01-01')").run();
  acc.prepare("INSERT INTO watchlist (user_id, boxer_ext, added_at) VALUES (1, 'A2', '2026-01-01'), (1, 'A', '2026-01-01'), (2, 'A2', '2026-01-01')").run();
  acc.prepare("INSERT INTO picks (user_id, bout_ext, boxer_ext, picked_at) VALUES (1, 'E0-1', 'A2', '2026-01-01')").run();
  acc.prepare("INSERT INTO forum_threads (id, kind, subject_ext, created_at, last_post_at, post_count) VALUES (10, 'boxer', 'A2', '2026-01-01', '2026-02-01', 1), (11, 'boxer', 'A', '2026-01-01', '2026-01-05', 1)").run();
  acc.prepare("INSERT INTO forum_posts (thread_id, user_id, body, created_at) VALUES (10, 1, 'old profile', '2026-02-01'), (11, 2, 'kept profile', '2026-01-05')").run();

  fs.writeFileSync(file, JSON.stringify([MERGE]));
  const r = fm.applyFighterCorrections(db, [MERGE], acc);
  lib.recompute(db);
  assert.equal(r.merged.length, 1); assert.equal(r.merged[0].fights, 1);
  assert.equal(row("A2"), undefined);
  assert.equal(fightsOf("A"), 2);
  const a = row("A")!;
  assert.equal(a.stance, "Orthodox", "a blank on the kept profile is filled");
  assert.equal(a.birth_place, "Sunderland");
  assert.equal((db.prepare("SELECT count(*) n FROM weigh_ins WHERE boxer_id = ?").get(a.id) as { n: number }).n, 2, "the old profile's weigh-in moved");
  assert.deepEqual({ ...(db.prepare("SELECT boxer_id FROM boxer_aliases WHERE slug = ?").get(oldSlug) as object) }, { boxer_id: a.id });
  // the accounts: one follow each (no double), the pick, one thread with both posts
  assert.deepEqual((acc.prepare("SELECT user_id u, boxer_ext b FROM watchlist ORDER BY u").all() as object[]).map((x) => ({ ...x })), [{ u: 1, b: "A" }, { u: 2, b: "A" }]);
  assert.equal((acc.prepare("SELECT boxer_ext b FROM picks").get() as { b: string }).b, "A");
  assert.deepEqual((acc.prepare("SELECT id, post_count, last_post_at FROM forum_threads WHERE kind = 'boxer'").all() as object[]).map((x) => ({ ...x })), [{ id: 11, post_count: 2, last_post_at: "2026-02-01" }]);

  // the supplier sends the old profile again on the next update: the load puts it back, then merges it again
  await lib.ingest(db, providerOf(feed()));
  assert.equal(row("A2"), undefined, "merged again after the load");
  assert.deepEqual((db.prepare("SELECT slug FROM boxer_aliases").all() as { slug: string }[]).map((x) => x.slug), [oldSlug], "the passing address of the copy sent again is not kept");
  assert.equal(fightsOf("A"), 2);
  assert.equal(fm.findDuplicateFighters(db, [MERGE]).length, 0);
  // the old address still finds the kept profile
  const { getWorld } = await import("../lib/world");
  const w = await getWorld();
  assert.equal(w.bySlug.get(oldSlug)?.slug, keptSlug);
  // a second apply does nothing
  assert.equal(fm.applyFighterCorrections(db, [MERGE], acc).merged.length, 0);
});

test("two profiles that met in the ring are never merged; a missing profile to keep waits; bad entries are refused", () => {
  db.prepare("INSERT INTO boxers (external_id, slug, name) VALUES ('P1', 'same-name', 'Same Name'), ('P2', 'same-name-2', 'Same Name')").run();
  const ev = (db.prepare("SELECT id FROM events LIMIT 1").get() as { id: number }).id;
  const id = (e: string) => row(e)!.id;
  db.prepare("INSERT INTO bouts (external_id, event_id, red_id, blue_id, method) VALUES ('P-BOUT', ?, ?, ?, 'UD')").run(ev, id("P1"), id("P2"));
  const r = fm.applyFighterCorrections(db, [{ merge: "P2", into: "P1", reason: "looks like one person", decided: "owner, 2026-12-18" }, { merge: "P2", into: "NOPE", reason: "keep is not loaded here", decided: "owner, 2026-12-18" }], null);
  assert.equal(r.merged.length, 0);
  assert.match(r.refused[0], /fought each other/);
  assert.match(r.waiting[0], /NOPE/);
  assert.ok(row("P2"));
  assert.deepEqual(fm.fighterCorrectionProblems({ merge: "A", reason: "short", decided: "x" } as FighterCorrection), ["merge and into go together", "reason is required", "decided needs who and the date (yyyy-mm-dd)"]);
  assert.deepEqual(fm.fighterCorrectionProblems({ different: ["A", "A"], reason: "two people, one name", decided: "owner, 2026-12-18" }), ["different needs two fighter ids"]);
});

test("a pair marked different is listed as decided, not as open", () => {
  db.prepare("UPDATE boxers SET birth_date = '1990-01-01' WHERE external_id IN ('P1', 'P2')").run();
  const found = fm.findDuplicateFighters(db, [{ different: ["P2", "P1"], reason: "two people, one name", decided: "owner, 2026-12-18" }]);
  const p = found.find((c) => c.profiles.some((x) => x.ext === "P1"))!;
  assert.equal(p.decided, "different");
  assert.match(p.against.join(), /fought each other/);
});

test("unlink takes a wrong Wikidata link back (what it brought in goes, the entity returns to the fighter who holds it); clear empties a field; again does nothing", () => {
  const ins = db.prepare("INSERT INTO boxers (external_id, slug, name, birth_year, birth_date, birth_place, boxrec_id, wikidata_id, wikipedia_title, height_cm) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  ins.run("CH-1", "ch-1", "Champ Test", 1972, "1972-11-12", "Parral", "8789", "QCH2", "Champ Test", 165);
  ins.run("CH-2", "ch-2", "Champ Test", 1972, "1972-11-12", "Parral", "8789", "QCH2", "Champ Test", 165);
  ins.run("PW", "pw", "Parwani Test", 1992, "1992-01-16", "Kabul", "208432", null, null, 192);
  const c2 = row("CH-2")!.id;
  db.prepare("INSERT INTO wikidata_boxers (qid, name, birth_date, birth_year, birth_place, boxrec_id, enwiki, matched_boxer_id, match_method) VALUES ('QCH2', 'Champ Test', '1972-11-12', 1972, 'Parral', '8789', 'Champ Test', ?, 'name+birth_year')").run(c2);
  const list: FighterCorrection[] = [
    { unlink: "CH-2", wikidata: "QCH2", reason: "the champion's entity on a journeyman", decided: "owner, 2026-12-18" },
    { clear: "PW", fields: ["boxrec_id"], reason: "someone else's BoxRec number", decided: "owner, 2026-12-18" },
  ];
  const r = fm.applyFighterCorrections(db, list, null);
  assert.equal(r.unlinked.length, 1); assert.equal(r.cleared.length, 1);
  const f = (ext: string) => ({ ...(db.prepare("SELECT birth_date, birth_place, boxrec_id, wikidata_id, wikipedia_title, height_cm FROM boxers WHERE external_id = ?").get(ext) as Record<string, unknown>) });
  assert.deepEqual(f("CH-2"), { birth_date: null, birth_place: null, boxrec_id: null, wikidata_id: null, wikipedia_title: null, height_cm: 165 }, "what the link brought in goes; the supplier's height stays");
  assert.deepEqual(f("CH-1"), { birth_date: "1972-11-12", birth_place: "Parral", boxrec_id: "8789", wikidata_id: "QCH2", wikipedia_title: "Champ Test", height_cm: 165 });
  assert.equal((db.prepare("SELECT matched_boxer_id m FROM wikidata_boxers WHERE qid = 'QCH2'").get() as { m: number }).m, row("CH-1")!.id, "the entity goes back to the fighter who held it");
  assert.equal(f("PW").boxrec_id, null);
  const again = fm.applyFighterCorrections(db, list, null);
  assert.deepEqual([again.unlinked.length, again.cleared.length], [0, 0]);
  assert.deepEqual(fm.fighterCorrectionProblems({ clear: "PW", fields: ["name"], reason: "not a field to clear", decided: "owner, 2026-12-18" }).length, 1);
  assert.deepEqual(fm.fighterCorrectionProblems({ unlink: "PW", wikidata: "X1", reason: "not a Q-id at all", decided: "owner, 2026-12-18" }).length, 1);
  const shared = fm.sharedIdentifiers(db).filter((g) => g.value === "8789");
  assert.equal(shared.length, 0, "after the unlink only the champion holds the BoxRec number");
});

test("the nickname tier finds one person whose birth years differ by one; a copied height that fits no division fought at is listed", () => {
  const ev = (d: string) => { db.prepare("INSERT INTO events (external_id, name, date, city, country) VALUES (?, ?, ?, 'X', 'X')").run(`nk-${d}`, `Card ${d}`, d); return (db.prepare("SELECT id FROM events WHERE external_id = ?").get(`nk-${d}`) as { id: number }).id; };
  const bx = (ext: string, name: string, extra: Record<string, unknown>) => {
    const cols = ["external_id", "slug", "name", ...Object.keys(extra)];
    db.prepare(`INSERT INTO boxers (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(ext, ext, name, ...(Object.values(extra) as (string | number)[]));
    return row(ext)!.id;
  };
  const opp = bx("NK-OPP", "Nick Opponent", {});
  let n = 0;
  const fight = (id: number, date: string, wc: string) => db.prepare("INSERT INTO bouts (external_id, event_id, red_id, blue_id, weight_class, method, winner_id) VALUES (?, ?, ?, ?, ?, 'UD', ?)").run(`nk-b${n++}`, ev(date), id, opp, wc, id);
  const a = bx("NK-A", "Nino Test", { country: "Brazil", nickname: "Nino", birth_year: 1988 }), b = bx("NK-B", "Nino Test", { country: "Brazil", nickname: "Nino", birth_year: 1989 });
  fight(a, "2018-01-01", "Lightweight"); fight(b, "2022-01-01", "Super Featherweight");
  const c = bx("NK-C", "Far Apart Test", { country: "Brazil", nickname: "Far", birth_year: 1980 }), d = bx("NK-D", "Far Apart Test", { country: "Brazil", nickname: "Far", birth_year: 1990 });
  fight(c, "2018-02-01", "Lightweight"); fight(d, "2022-02-01", "Lightweight");
  const nick = fm.findDuplicateFighters(db, []).filter((x) => x.level === "same country and nickname");
  assert.deepEqual(nick.map((x) => x.profiles.map((p) => p.ext).sort().join("|")), ["NK-A|NK-B"], "birth years ten apart are not listed");
  // heights: a division's range comes from fighters with no namesake
  for (let i = 0; i < 5; i++) { fight(bx(`HL-${i}`, `Light Height ${i}`, { height_cm: 170 + i, weight_class: "Lightweight" }), `2019-0${i + 1}-01`, "Lightweight"); fight(bx(`HC-${i}`, `Cruiser Height ${i}`, { height_cm: 186 + i, weight_class: "Cruiserweight" }), `2019-0${i + 1}-02`, "Cruiserweight"); }
  const lw = bx("HT-LW", "Tall Copy Test", { height_cm: 188, weight_class: "Lightweight" }), cw = bx("HT-CW", "Tall Copy Test", { height_cm: 188, weight_class: "Cruiserweight" });
  fight(lw, "2020-01-01", "Lightweight"); fight(cw, "2020-01-02", "Cruiserweight");
  const h = fm.copiedHeights(db, 3).filter((x) => x.name === "Tall Copy Test");
  assert.deepEqual(h.map((x) => [x.ext, x.heightCm, x.from.ext]), [["HT-LW", 188, "HT-CW"]]);
});

test("a copied reach that does not suit the fighter's height is listed; a nickname goes back to the namesake linked to Wikidata", () => {
  const bx = (ext: string, name: string, extra: Record<string, unknown>) => {
    const cols = ["external_id", "slug", "name", ...Object.keys(extra)];
    db.prepare(`INSERT INTO boxers (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(ext, ext, name, ...(Object.values(extra) as (string | number)[]));
  };
  for (let i = 0; i < 60; i++) bx(`RH-${i}`, `Reach Height ${i}`, { height_cm: 160 + (i % 30), reach_cm: 160 + (i % 30) + (i % 7) - 2 });
  bx("RC-SHORT", "Reach Copy Test", { height_cm: 157, reach_cm: 183 });
  bx("RC-TALL", "Reach Copy Test", { height_cm: 180, reach_cm: 183 });
  assert.deepEqual(fm.copiedReaches(db).filter((r) => r.name === "Reach Copy Test").map((r) => [r.ext, r.reachCm, r.from.ext]), [["RC-SHORT", 183, "RC-TALL"]]);
  bx("NN-OWN", "Nick Owner Test", { nickname: "Baby Bull", wikidata_id: "Q999001" });
  bx("NN-COPY", "Nick Owner Test", { nickname: "baby bull" });
  bx("NN-X1", "Nick Nobody Test", { nickname: "Toro" });
  bx("NN-X2", "Nick Nobody Test", { nickname: "Toro" });
  const n = fm.borrowedNicknames(db).filter((x) => x.name.startsWith("Nick "));
  assert.deepEqual(n.map((x) => [x.owner.ext, x.others]), [["NN-OWN", ["NN-COPY"]]], "without a Wikidata link the owner cannot be told, so nothing is listed");
});

test("a correction can clear a namesake's country (to Unknown, as the importer stores it) and supplier record", () => {
  db.prepare("INSERT INTO boxers (external_id, slug, name, country, vendor_wins, vendor_losses, vendor_draws, vendor_ko_wins) VALUES ('CR-1', 'cr-1', 'Country Record Test', 'Argentina', 5, 16, 0, 0)").run();
  const list = [{ clear: "CR-1", fields: ["country", "vendor_wins", "vendor_losses", "vendor_draws", "vendor_ko_wins"], reason: "the namesake's", decided: "owner, 2026-12-18" }];
  assert.deepEqual(fm.fighterCorrectionProblems(list[0]), []);
  const r = fm.applyFighterCorrections(db, list);
  assert.equal(r.cleared.length, 1);
  assert.deepEqual({ ...(db.prepare("SELECT country, vendor_wins, vendor_losses, vendor_draws, vendor_ko_wins FROM boxers WHERE external_id = 'CR-1'").get() as object) },
    { country: "Unknown", vendor_wins: null, vendor_losses: null, vendor_draws: null, vendor_ko_wins: null });
  assert.equal(fm.applyFighterCorrections(db, list).cleared.length, 0, "nothing left to clear the second time");
});

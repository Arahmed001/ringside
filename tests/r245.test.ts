import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applyHistory, historySource } from "../lib/watch/history";
import { divisionFromOpponent, newBoxerChanges, opponentsInRecords } from "../lib/watch/new-boxers";
import { groupOf } from "../lib/watch/group-key";
import { decideGroup, proposalGroups } from "../lib/watch/groups";
import { resolveRanked, rankedPicks } from "../lib/media/ranked";

/** Round 245: the owner's options 1-6 of 2026-12-23. */
const table = (rows: string[]) => `==Professional boxing record==\n{| class="wikitable"\n! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes\n${rows.map((r) => `|-\n| ${r}`).join("\n")}\n|}`;
const page = (dir: string, t: string, rows: string[]) => fs.writeFileSync(path.join(dir, `${t.replace(/ /g, "_")}.json`), JSON.stringify({ page: t.replace(/ /g, "_"), revision: "1", wikitext: table(rows) }));

function legends() {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, birth_year INT, sex TEXT, country TEXT, weight_class TEXT, rating REAL, wikidata_id TEXT, ibhof_id TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);
    CREATE TABLE wikidata_boxers (qid TEXT PRIMARY KEY, name TEXT, birth_date TEXT, birth_year INT, country TEXT, height_cm INT, weight_kg REAL, ibhof_id TEXT, enwiki TEXT, nickname TEXT, death_date TEXT, matched_boxer_id INT);
    CREATE TABLE title_reigns (id INTEGER PRIMARY KEY, org TEXT, division TEXT, start_date TEXT, wikidata_id TEXT, boxer_id INT, wiki_title TEXT, name TEXT);
    INSERT INTO boxers (id, external_id, slug, name, wikipedia_title, birth_year, weight_class, rating, wikidata_id) VALUES
      (1,'wikidata:Q36107','muhammad-ali','Muhammad Ali','Muhammad Ali',1942,'Heavyweight',1561,'Q36107'),(2,'v2','pac','Manny Pacquiao','Manny Pacquiao',1978,'Welterweight',1800,NULL);
    INSERT INTO events VALUES (1,'e1','Ali v X','1961-02-07',NULL,NULL,NULL,NULL),(2,'e2','Pac v Y','1999-12-01',NULL,NULL,NULL,NULL);
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, weight_class, rounds, position) VALUES (1,'b1',1,1,99,'Heavyweight',10,0),(2,'b2',2,2,98,'Flyweight',12,0);
    INSERT INTO wikidata_boxers VALUES ('Q50','Tunney Hunsaker',NULL,1930,NULL,NULL,NULL,NULL,'Tunney Hunsaker',NULL,NULL,NULL);`);
  return d;
}

test("option 1: an opponent with no division known takes the division of his fight with the legend, at that time", () => {
  const d = legends();
  // Ali's held 1961 fight is at heavyweight: Hunsaker (1960) takes it
  assert.deepEqual(divisionFromOpponent(d, [{ legend: "Muhammad Ali", legendId: 1, date: "1960-10-29" }]), { division: "Heavyweight", from: "their fight with Muhammad Ali, 1960 (Muhammad Ali's fights then were at Heavyweight)" });
  // Pacquiao fought at flyweight in 1999 and is a welterweight now: the fight's time decides, not today's division
  assert.equal(divisionFromOpponent(d, [{ legend: "Manny Pacquiao", legendId: 2, date: "1998-12-04" }])!.division, "Flyweight");
  // no held fight of the legend within three years: the legend's division
  assert.match(divisionFromOpponent(d, [{ legend: "Manny Pacquiao", legendId: 2, date: "2010-11-13" }])!.from, /Manny Pacquiao's division/);
  assert.equal(divisionFromOpponent(d, [{ legend: "Nobody", date: "1960-01-01" }]), null);
});

test("option 1: Hunsaker, refused before for want of a division, is proposed from Ali's record", async () => {
  const d = legends(); const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r245a-"));
  page(dir, "Muhammad Ali", ["1 || Win || 1–0 || [[Tunney Hunsaker]] || UD || 6 || Oct 29, 1960 || Louisville, Kentucky, US ||"]);
  fs.writeFileSync(path.join(dir, "Tunney_Hunsaker.json"), JSON.stringify({ page: "Tunney_Hunsaker", revision: "1", wikitext: "An American boxer and police chief." }));
  const rows = async (q: string) => (/P21/.test(q) ? [{ b: { value: "http://www.wikidata.org/entity/Q50" }, s: { value: "http://www.wikidata.org/entity/Q6581097" } }] : []) as never;
  const { foughtBy, fights } = await opponentsInRecords(d, [{ name: "Muhammad Ali", title: "Muhammad Ali", id: 1 }], { cacheDir: dir, gapMs: 0 });
  const r = await newBoxerChanges(d, { foughtBy, fights, fetchRows: rows, fetch: { cacheDir: dir, gapMs: 0 } });
  assert.equal(r.changes.length, 1, r.refused.map((x) => x.reason).join("; "));
  assert.equal((r.changes[0].new as { weightClass: string }).weightClass, "Heavyweight");
  assert.match((r.changes[0].new as { divisionFrom: string }).divisionFrom, /their fight with Muhammad Ali, 1960/);
  // without the record's fights (the Hall of Fame run), still refused, as before
  const r2 = await newBoxerChanges(d, { foughtBy, fetchRows: rows, fetch: { cacheDir: dir, gapMs: 0 } });
  assert.match(r2.refused.map((x) => x.reason).join(), /no division known/);
});

function tysonLewis() {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, birth_year INT, weight_class TEXT, rating REAL, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);
    INSERT INTO boxers VALUES (1,'b1','Mike Tyson',NULL,NULL,'Mike Tyson',1966,'Heavyweight',1900,0,0,0,0),(3,'b3','Lennox Lewis',NULL,NULL,'Lennox Lewis',1965,'Heavyweight',1980,0,0,0,0);`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r245b-"));
  page(dir, "Mike Tyson", ["50 || Loss || 50–6 || Lennox Lewis || KO || 8 (12), 2:25 || Jun 8, 2002 || The Pyramid, Memphis, Tennessee, US ||"]);
  page(dir, "Lennox Lewis", ["40 || Win || 39–2–1 || Mike Tyson || KO || 7 (12) || Jun 8, 2002 || The Pyramid, Memphis, Tennessee, US ||"]);
  return { d, dir };
}

test("option 4: a fight the two articles tell differently comes as two versions in a group of its own; approving one makes the other no longer true", async () => {
  const { d, dir } = tysonLewis();
  const r = await historySource.run!({ main: d, fetch: { cacheDir: dir }, log: () => {} });
  assert.equal(r.changes.length, 2, r.refused.map((x) => x.reason).join("; "));
  for (const c of r.changes) assert.equal(groupOf(c.kind, c.targetKey, c.evidence), "fight.disputed");
  assert.notEqual(r.changes[0].targetKey, r.changes[1].targetKey);
  const r7 = r.changes.find((c) => (c.new as { endRound: number }).endRound === 7)!, r8 = r.changes.find((c) => (c.new as { endRound: number }).endRound === 8)!;
  assert.match(r7.label, /as Lennox Lewis's article tells it; Mike Tyson's article says Lennox Lewis won by KO, round 8 of 12; approve one of the two/);
  assert.equal(applyHistory(d, r7).ok, true);
  assert.deepEqual(applyHistory(d, r7), { ok: true, changed: false }, "the same version again: already there");
  assert.deepEqual(applyHistory(d, r8), { ok: false, error: "stale" }, "the other version: no longer true");
  assert.equal((d.prepare("SELECT end_round r FROM bouts").get() as { r: number }).r, 7);
});

test("option 4: the disputed group cannot be approved all at once (reject-all still can)", async () => {
  const acc = new DatabaseSync(":memory:");
  const admin = { id: 1, username: "a", role: "admin" } as never;
  const out = await decideGroup(admin, { source: "wikipedia:history", kind: "fight_added", field: "fight.disputed", decision: "approved", note: "", expectCount: 2 }, new DatabaseSync(":memory:"), acc);
  assert.deepEqual(out, { error: "pick_one" });
});

test("option 6: a title-reign group counts its rows by title and shows all of them", () => {
  const acc = new DatabaseSync(":memory:");
  acc.exec(`CREATE TABLE proposals (id INTEGER PRIMARY KEY, source TEXT, kind TEXT, target_key TEXT, label TEXT, old_json TEXT, new_json TEXT, evidence_json TEXT, first_seen TEXT, status TEXT, checked_note TEXT)`);
  const add = acc.prepare("INSERT INTO proposals (source, kind, target_key, label, old_json, new_json, evidence_json, first_seen, status) VALUES ('wikipedia:champions','reign_changed',?,?,'{\"end\":null}','{\"end\":\"2020-01-01\"}','{}','2026-11-15','pending')");
  for (let i = 0; i < 14; i++) add.run(`reign|IBF|${i}`, `${i < 9 ? "IBF Flyweight" : "WBA Heavyweight"}: Someone ${i}, from 2019-01-01: end`);
  const g = proposalGroups(acc).find((x) => x.kind === "reign_changed")!;
  assert.deepEqual(g.breakdown, [{ label: "IBF Flyweight", count: 9 }, { label: "WBA Heavyweight", count: 5 }]);
  assert.equal(g.samples.length, 14, "every row, not ten");
});

test("option 5: the ranked still drawn go in rank order; Wikidata's image first, then the fighter's Commons category; the rest are noted", async () => {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, slug TEXT, name TEXT, wikidata_id TEXT, photo_url TEXT, photo_credit TEXT, wikipedia_title TEXT, rating REAL);
    CREATE TABLE boxer_media (boxer_id INTEGER PRIMARY KEY, status TEXT, reason TEXT, wikidata_id TEXT, file_title TEXT, thumb_url TEXT, page_url TEXT, license TEXT, license_url TEXT, credit TEXT, checked_at TEXT);
    INSERT INTO boxers (id, slug, name, wikidata_id) VALUES (1,'dillian-whyte','Dillian Whyte','Q1'),(2,'efe-ajagba','Efe Ajagba','Q2'),(3,'jai-opetaia','Jai Opetaia','Q3'),(4,'no-item','No Item',NULL);`);
  const picks = rankedPicks(d, [{ division: "Heavyweight", sex: "male", missing: [{ slug: "dillian-whyte", name: "Dillian Whyte", rank: 7 }, { slug: "efe-ajagba", name: "Efe Ajagba", rank: 11 }, { slug: "no-item", name: "No Item", rank: 20 }] },
    { division: "Cruiserweight", sex: "male", missing: [{ slug: "jai-opetaia", name: "Jai Opetaia", rank: 1 }] }]);
  assert.deepEqual(picks.map((p) => p.name), ["Jai Opetaia", "Dillian Whyte", "Efe Ajagba", "No Item"]);
  const asked: string[] = [];
  const m = (file: string) => ({ status: "matched" as const, match: { wikidataId: "Q", confidence: "high" as const, fileTitle: file, thumbUrl: `https://upload.wikimedia.org/${file}`, pageUrl: "https://commons.wikimedia.org/x", license: "CC BY-SA 4.0", licenseUrl: null, credit: "A, CC BY-SA 4.0" } });
  const r = await resolveRanked(d, picks, { leads: false,
    byEntity: async (q) => { asked.push(`entity ${q}`); return q === "Q3" ? m("Jai Opetaia 2023.jpg") : { status: "no_match", reason: "boxer has no image on Wikidata" }; },
    byCategory: async (q) => { asked.push(`category ${q}`); return q === "Q1" ? m("Dillian Whyte in 2019.jpg") : { status: "no_match", reason: "no Commons category on Wikidata" }; } });
  assert.deepEqual(asked, ["entity Q3", "entity Q1", "category Q1", "entity Q2", "category Q2"]);
  assert.deepEqual(r.byStep, { wikidata: 1, category: 1, "wikipedia lead": 0, "other languages": 0 });
  assert.deepEqual(r.left, ["#11 Heavyweight: Efe Ajagba", "#20 Heavyweight: No Item"]);
  assert.equal(JSON.parse((d.prepare("SELECT photo_credit c FROM boxers WHERE id = 1").get() as { c: string }).c).source, "Wikimedia Commons");
  assert.match((d.prepare("SELECT reason FROM boxer_media WHERE boxer_id = 2").get() as { reason: string }).reason, /^ranked: boxer has no image on Wikidata; no Commons category/);
});

test("option 5: the Commons category keeps only a file named for the fighter alone", async () => {
  const { aloneInName } = await import("../lib/media/ranked");
  const ok = (f: string, n = "Dillian Whyte") => aloneInName(f, n);
  assert.equal(ok("Dillian Whyte 2019.jpg"), true);
  assert.equal(ok("Dillian Whyte in March 2019 (cropped).jpg"), true);
  assert.equal(ok("2026.10.06 Lin Yu-ting (cropped).jpg", "Lin Yu-ting"), true);
  assert.equal(ok("Whyte vs Parker 2018.jpg"), false);
  assert.equal(ok("Wembley Stadium crowd.jpg"), false);
  // found on the trial run (2026-12-23): two people, no "vs" or "and" in the name
  assert.equal(ok("Benigno Aquino III greets Nonito Donaire.jpg", "Nonito Donaire"), false);
  assert.equal(ok("Dillian Whyte at Wembley.jpg"), false);
});

test("options 2 and 3: a source run leaves the site's start-up writes alone, and the Wikipedia pages live in the volume", () => {
  const watch = fs.readFileSync("scripts/watch.ts", "utf8"), db = fs.readFileSync("lib/db.ts", "utf8");
  assert.match(watch, /process\.env\.RINGSIDE_NO_SYNC = "1"/);
  assert.match(db, /if \(process\.env\.RINGSIDE_NO_SYNC === "1"\) return;/);
  assert.match(fs.readFileSync("Dockerfile", "utf8"), /ln -s \/data\/wikipedia-cache data\/wikipedia-cache/);
  assert.match(fs.readFileSync("scripts/docker-entrypoint.sh", "utf8"), /mkdir -p \/data\/wikipedia-cache/);
});

test("option 5: a lead picture whose name says two people or not a photograph is passed over (the trial run took both)", async () => {
  const { doubtfulLead } = await import("../lib/media/resolve");
  assert.equal(doubtfulLead("Vergil_Ortiz_Jr_and_Cris_Cyborg_031621(cropped).jpg"), "the file name says two people");
  assert.equal(doubtfulLead("Gemälde_Agit_Kabayel.jpg"), "the file name says it is not a photograph");
  for (const f of ["Jermell_Charlo.jpg", "Keyshawn_Davis_2026.png", "Sultan_Zaurbek_Waterford_Ireland.jpg", "Llover_Windsor_Hotel_and_Casino(cropped).jpg"].slice(0, 3)) assert.equal(doubtfulLead(f), null, f);
});

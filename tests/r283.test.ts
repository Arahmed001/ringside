import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { historySource } from "../lib/watch/history";
import { eraGroups, wrongEraDrafts, wrongEraFights, wrongPerson } from "../lib/wrong-era";
import { reOffered } from "../lib/wrong-era-reoffer";
import { applyFighterCorrections, fighterCorrectionProblems, type FighterCorrection } from "../lib/fighter-merge";

/** Round 283: another person needs more than distance (option 1); era groups (2); Wikidata identities (3); the summary and --draft FILE (4); --re-offered (5). */

const table = (rows: string[]) => `==Professional boxing record==
{| class="wikitable"
! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes
${rows.map((r) => `|-\n${r}`).join("\n")}
|}`;

test("far in time is another person only with no room for an earlier career, no official total, or a career over 25 years", () => {
  // David Tua: held fights 2013 only, official 59: the 1997 fight with Oleg Maskaev is his
  assert.equal(wrongPerson("David Tua", ["2013-06-01"], "1997-04-05", { total: 59, held: 2 }), null);
  assert.equal(wrongPerson("Ablorh Sowah", ["2026-01-10"], "2003-06-24", { total: 2, held: 2 }), "the held Ablorh Sowah boxed 2026, not 2003, and 2 of their official 2 fights are held (23 unheld needed for a career 23 years earlier)");
  assert.equal(wrongPerson("John Lewis", ["2020-05-01"], "1939-01-25", { total: null, held: 2 }), "the held John Lewis boxed 2020, not 1939, with no official total");
  assert.equal(wrongPerson("Miguel Espinoza", ["2025-03-01", "2026-02-01"], "1992-07-11", { total: 18, held: 3 }), "the held Miguel Espinoza boxed 2025-2026, not 1992, and 3 of their official 18 fights are held (33 unheld needed for a career 33 years earlier)");
  assert.equal(wrongPerson("X", ["2026-01-01"], "2024-01-32", { total: null, held: 1 }), null, "a date that is no date is not judged");
  assert.equal(wrongPerson("X", ["2020-01-01"], "2010-01-01", { total: null, held: 1 }), null, "within 15 years");
});

test("the history reader proposes a far fight for a profile with room for an earlier career", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r283-h-"));
  fs.writeFileSync(path.join(dir, "Oleg_Maskaev.json"), JSON.stringify({ page: "Oleg_Maskaev", revision: "1", wikitext: table(["| 1 || Loss || 0–1 || align=left|David Tua || TKO || 11 (12) || 5 Apr 1997 || align=left|Atlantic City, US ||"]) }));
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, birth_year INT, weight_class TEXT, rating REAL DEFAULT 1500, vendor_wins INT, vendor_losses INT, vendor_draws INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);
    INSERT INTO boxers (id, external_id, slug, name, wikipedia_title, birth_year, weight_class, rating, vendor_wins, vendor_losses, vendor_draws) VALUES (1,'wikidata:Q1','oleg-maskaev','Oleg Maskaev','Oleg Maskaev',NULL,'Heavyweight',NULL,NULL,NULL,NULL),
      (2,'bda-f-1','david-tua','David Tua',NULL,NULL,'Heavyweight',1500,52,5,2),(3,'bda-f-2','someone','Someone',NULL,NULL,'Heavyweight',1500,10,10,0);
    INSERT INTO events VALUES (1,'e1','x','2013-08-17',NULL,NULL,NULL,NULL);
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, rounds, position, winner_id, method) VALUES (1,'b1',1,2,3,12,0,3,'UD');`);
  const r = await historySource.run!({ main: d, unrated: true, log: () => {}, fetch: { gapMs: 0, cacheDir: dir } } as never);
  assert.ok(!r.refused.some((x) => /another person of the name/.test(x.reason)), JSON.stringify(r.refused));
});

function world() {
  const main = new DatabaseSync(":memory:");
  main.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, sex TEXT, birth_year INT, wikipedia_title TEXT, country TEXT, wikidata_id TEXT, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, date TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, winner_id INT, method TEXT, end_round INT, rounds INT, status TEXT, weight_class TEXT);
    CREATE TABLE wikidata_boxers (qid TEXT PRIMARY KEY, name TEXT, birth_year INTEGER, enwiki TEXT, matched_boxer_id INTEGER, match_method TEXT);
    INSERT INTO boxers (id, external_id, slug, name, vendor_wins, vendor_losses, vendor_draws) VALUES
      (1,'bda-f-aj','anthony-jones','Anthony Jones',2,0,0),(2,'wikidata:Q2','holman-williams','Holman Williams',140,25,0),(3,'wikidata:Q3','edwin-rosario','Edwin Rosario',47,6,0),
      (4,'bda-f-x','x','X',5,5,0),(5,'bda-f-co','carlos-ortiz-2','Carlos Ortiz',3,0,0),(6,'wikidata:Q6','carlos-ortiz','Carlos Ortiz Rivera',61,7,1),(7,'wikidata:Q7','duilio-loi','Duilio Loi',115,3,8),
      (8,'bda-f-dt','david-tua','David Tua',52,5,2),(9,'wikidata:Q9','oleg-maskaev','Oleg Maskaev',38,7,0),(10,'bda-f-sg','santiago-gonzalez','Santiago Gonzalez',1,0,0),(11,'wikidata:Q11','willie-pep','Willie Pep',229,11,1);
    INSERT INTO wikidata_boxers VALUES ('Q100','Anthony Jones',1915,'Anthony Jones (boxer, born 1915)',NULL,NULL),('Q101','Anthony Jones',1965,NULL,NULL,NULL),('Q102','Anthony Jones',1967,NULL,NULL,NULL),
      ('Q103','Carlos Ortiz',1936,'Carlos Ortiz',6,'name'),('Q104','Santiago Gonzalez',1980,NULL,10,'name');
    INSERT INTO events VALUES (1,'e1','1943-03-26',NULL),(2,'e2','1944-07-21',NULL),(3,'e3','1989-07-09',NULL),(4,'e4','2026-01-01',NULL),(5,'e5','1960-06-15',NULL),(6,'e6','1997-04-05',NULL),(7,'e7','2013-08-17',NULL),(8,'e8','1952-04-29',NULL),(9,'e9','1991-02-23',NULL);
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, winner_id, method, end_round, rounds, status) VALUES (1,'wikipedia:a',1,1,2,2,'UD',10,10,NULL),(2,'wikipedia:b',2,1,2,2,'UD',10,10,NULL),(3,'wikipedia:c',3,1,3,3,'TKO',4,12,NULL),(4,'bda-b-1',4,1,4,1,'UD',6,6,NULL),
      (5,'wikipedia:d',5,5,7,5,'UD',15,15,NULL),(6,'bda-b-2',4,5,4,5,'UD',4,4,NULL),(7,'wikipedia:e',6,8,9,8,'TKO',11,12,NULL),(8,'bda-b-3',7,8,4,4,'UD',12,12,NULL),
      (9,'wikipedia:f',8,10,11,11,'UD',10,10,NULL),(10,'bda-b-4',4,10,4,10,'UD',4,4,NULL),(11,'wikipedia:g',9,1,3,3,'UD',12,12,NULL);`);
  return main;
}

test("era groups, Wikidata identities and the not-drafted case; David Tua is left alone", () => {
  const main = world();
  const list = wrongEraFights(main);
  assert.ok(!list.some((w) => w.namesake.name === "David Tua"), "52-5-2 official with 2 held: room for the 1997 fight");
  assert.deepEqual(eraGroups(list.filter((w) => w.namesake.name === "Anthony Jones")).map((g) => g.map((w) => w.bout.date)), [["1943-03-26", "1944-07-21"], ["1989-07-09", "1991-02-23"]]);
  const d = wrongEraDrafts(list, "owner, 2026-12-28", main);
  const by = (n: string) => d.groups.filter((g) => g.namesake.name === n);
  // 1943-44: the one Anthony Jones born 1915 fits; 1989-91: two fit (1965, 1967), so a name-only profile
  assert.deepEqual(by("Anthony Jones").map((g) => [g.draft?.newId, g.draft?.wikidata ?? null, g.draft?.birthYear ?? null, g.draft?.wikipediaTitle ?? null]),
    [["split:anthony-jones-1943", "Q100", 1915, "Anthony Jones (boxer, born 1915)"], ["split:anthony-jones-1989", null, null, null]]);
  assert.match(by("Anthony Jones")[1].to, /^a new profile, name only \(2 Wikidata boxers of the name fit \(Q101, Q102\): not chosen\)/);
  // Carlos Ortiz: Wikidata's one match is matched to the held Hall of Famer under another spelling: moved there
  assert.equal(by("Carlos Ortiz")[0].draft?.splitInto, "wikidata:Q6");
  // Santiago Gonzalez: Wikidata's match is matched to the namesake itself, and born 1980 does not fit 1952 anyway: name only
  assert.match(by("Santiago Gonzalez")[0].to, /^a new profile, name only/);
  for (const f of d.fighters) assert.deepEqual(fighterCorrectionProblems(f as FighterCorrection), [], JSON.stringify(f));
  main.exec("UPDATE wikidata_boxers SET birth_year = 1925 WHERE qid = 'Q104'");
  const again = wrongEraDrafts(wrongEraFights(main), "owner, 2026-12-28", main).groups.find((g) => g.namesake.name === "Santiago Gonzalez")!;
  assert.equal(again.draft, null);
  assert.match(again.to, /^not drafted: Wikidata Q104 \(born 1925\) is matched to this very profile, so it is likely the same person/);
});

test("a split's new profile takes the Wikidata identity and the Wikidata row is matched to it; those fields never go with splitInto", () => {
  const main = world();
  const c: FighterCorrection = { split: "bda-f-aj", bouts: ["wikipedia:a", "wikipedia:b"], name: "Anthony Jones", newId: "split:anthony-jones-1943", wikidata: "Q100", birthYear: 1915, wikipediaTitle: "Anthony Jones (boxer, born 1915)", reason: "1940s fights on a modern namesake.", decided: "owner, 2026-12-28" };
  assert.deepEqual(fighterCorrectionProblems(c), []);
  assert.deepEqual(fighterCorrectionProblems({ split: "bda-f-aj", bouts: ["wikipedia:a"], splitInto: "wikidata:Q6", wikidata: "Q100", reason: "1940s fights on a modern namesake.", decided: "owner, 2026-12-28" }), ["a split's wikidata (Q...), birthYear (1800-2020) and wikipediaTitle go only with a new profile (name and newId)"]);
  assert.equal(fighterCorrectionProblems({ ...c, birthYear: 1700 }).length, 1);
  applyFighterCorrections(main, [c], null);
  const p = main.prepare("SELECT id, name, wikidata_id w, birth_year y, wikipedia_title t FROM boxers WHERE external_id = 'split:anthony-jones-1943'").get() as { id: number; name: string; w: string; y: number; t: string };
  assert.deepEqual([p.name, p.w, p.y, p.t], ["Anthony Jones", "Q100", 1915, "Anthony Jones (boxer, born 1915)"]);
  assert.deepEqual({ ...(main.prepare("SELECT matched_boxer_id m, match_method mm FROM wikidata_boxers WHERE qid = 'Q100'").get() as object) }, { m: p.id, mm: "split correction" });
  assert.equal((main.prepare("SELECT COUNT(*) n FROM bouts WHERE red_id = ? OR blue_id = ?").get(p.id, p.id) as { n: number }).n, 2);
});

test("wiki:wrong-era prints the totals and one line per group, writes --draft FILE, and changes nothing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r283-s-"));
  const file = path.join(dir, "main.db");
  const src = world();
  src.exec(`VACUUM INTO '${file}'`);
  const before = fs.readFileSync(file);
  const out = execFileSync(process.execPath, ["--import", "tsx", "scripts/wiki-wrong-era.ts", "--database", file, "--draft", path.join(dir, "d.json")], { encoding: "utf8", env: { ...process.env, NODE_NO_WARNINGS: "1" } });
  assert.match(out, /^wiki:wrong-era {2}\(reads only: nothing is changed\)/);
  assert.match(out, /1 group to a new profile with its Wikidata identity/);
  assert.match(out, /Anthony Jones \(\/boxers\/anthony-jones\), held 2026, 5 held of 2: 2 fights 1943-1944 -> a new profile, Wikidata Q100 \(born 1915\)/);
  assert.match(out, /written to .*d\.json/);
  const json = JSON.parse(fs.readFileSync(path.join(dir, "d.json"), "utf8")) as { fights: unknown[]; fighters: { split: string }[] };
  assert.ok(json.fighters.length >= 3);
  assert.ok(fs.readFileSync(file).equals(before), "the database file is not changed");
});

test("--re-offered: a far fight round 282 refused that round 283 lets through, from the cached record; a 2-fight debutant stays refused", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r283-r-"));
  fs.writeFileSync(path.join(dir, "Oleg_Maskaev.json"), JSON.stringify({ page: "Oleg_Maskaev", revision: "1", wikitext: table([
    "| 2 || Loss || 0–2 || align=left|David Tua || TKO || 11 (12) || 5 Apr 1997 || align=left|Atlantic City, US ||",
    "| 1 || Win || 1–1 || align=left|Santiago Gonzalez || UD || 10 || 2 May 1996 || align=left|Atlantic City, US ||"]) }));
  const main = world();
  main.exec("DELETE FROM bouts WHERE external_id IN ('wikipedia:e', 'wikipedia:f'); UPDATE boxers SET wikipedia_title = 'Oleg Maskaev' WHERE id = 9");
  const r = reOffered(main, dir);
  assert.deepEqual(r.map((x) => [x.date, x.holder, x.opponent, x.official, x.held]), [["1997-04-05", "Oleg Maskaev", "David Tua", 59, 1]]);
});

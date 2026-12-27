import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { historySource } from "../lib/watch/history";
import { eraRefusal, wrongEraDrafts, wrongEraFights } from "../lib/wrong-era";
import { applyFighterCorrections, fighterCorrectionProblems, type FighterCorrection } from "../lib/fighter-merge";
import { correctionsStatus } from "../lib/corrections-status";
import { twiceReport } from "../lib/bouts-twice";
import { disputedTotals } from "../lib/watch/disputed-totals";

/** Round 282: wrong-era Wikipedia fights refused (option 1), listed (2) and corrected into the right person (3); stand-ins decide pairs (4); a wrong birth year is not two people (5). */

const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
const table = (rows: string[]) => `==Professional boxing record==
{| class="wikitable"
! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes
${rows.map((r) => `|-\n${r}`).join("\n")}
|}`;

test("the history reader refuses an opponent found by name whose own held fights are all 15 years or more away", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r282-h-"));
  fs.writeFileSync(path.join(dir, "Joe_Louis.json"), JSON.stringify({ page: "Joe_Louis", revision: "1", wikitext: table(["| 1 || Win || 1–0 || align=left|[[John Henry Lewis]] || TKO || 1 (15) || 25 Jan 1939 || align=left|Madison Square Garden, New York, US ||"]) }));
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, birth_year INT, weight_class TEXT, rating REAL DEFAULT 1500);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);
    INSERT INTO boxers (id, external_id, slug, name, wikipedia_title, birth_year, weight_class, rating) VALUES (1,'wikidata:Q1','joe-louis','Joe Louis','Joe Louis',1914,'Heavyweight',NULL),
      (2,'bda-f-1','john-lewis','John Lewis',NULL,NULL,'Light Heavyweight',1500),(3,'bda-f-2','someone','Someone',NULL,1990,'Light Heavyweight',1500);
    INSERT INTO events VALUES (1,'e1','x','2019-05-01',NULL,NULL,NULL,NULL),(2,'e2','y','2025-02-01',NULL,NULL,NULL,NULL);
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, rounds, position, winner_id, method) VALUES (1,'b1',1,2,3,6,0,2,'UD'),(2,'b2',2,2,3,6,0,3,'UD');`);
  const r = await historySource.run!({ main: d, unrated: true, log: () => {}, fetch: { gapMs: 0, cacheDir: dir } } as never);
  assert.equal(r.changes.length, 0);
  assert.ok(r.refused.some((x) => x.scope === "Joe Louis v John Henry Lewis, 1939-01-25" && x.reason === "the held John Lewis boxed 2019-2025, not 1939, with no official total: another person of the name; nothing proposed"), JSON.stringify(r.refused));
  assert.equal(eraRefusal("John Lewis", ["2019-05-01"], "2005-01-01"), null, "within 15 years");
  assert.equal(eraRefusal("John Lewis", [], "1939-01-25"), null, "no held fights of their own: nothing to judge by");
});

function world() {
  const main = new DatabaseSync(":memory:");
  main.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, sex TEXT, birth_year INT, wikipedia_title TEXT, country TEXT, wikidata_id TEXT, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, date TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, winner_id INT, method TEXT, end_round INT, rounds INT, status TEXT);
    INSERT INTO boxers (id, external_id, slug, name, birth_year, vendor_wins, vendor_losses, vendor_draws, record_disputed) VALUES
      (1,'bda-f-jl','john-lewis','John Lewis',NULL,10,0,0,1),(2,'wikidata:Q2','joe-louis','Joe Louis',1914,66,3,0,0),(3,'wikidata:Q3','john-henry-lewis','John Henry Lewis',1914,103,8,6,0),
      (4,'wikidata:Q4','maxie-rosenbloom','Maxie Rosenbloom',1907,210,35,23,0),(5,'bda-f-x','x','X',1990,5,5,0,0),(6,'bda-f-sg','santiago-gonzalez','Santiago Gonzalez',NULL,1,0,0,1),(7,'wikidata:Q7','willie-pep','Willie Pep',1922,229,11,1,0),
      (8,'bda-f-sby','seung-bin-yang','Seung Bin Yang',2010,0,1,0,1),(9,'bda-f-tg','tak-go','Tak Go',2000,3,3,0,0);
    INSERT INTO events VALUES (1,'e1','1939-01-25',NULL),(2,'e2','1932-11-16',NULL),(3,'e3','1936-03-01',NULL),(4,'e4','2020-05-01',NULL),(5,'e5','1952-04-29',NULL),(6,'e6','2024-01-01',NULL),(7,'e7','2025-11-22',NULL),(8,'e8','1939-01-24',NULL);
    INSERT INTO bouts VALUES (1,'wikipedia:a',1,1,2,2,'TKO',1,15,NULL),(2,'wikipedia:b',2,1,4,1,'UD',10,10,NULL),(3,'bda-b-jhl',3,3,4,3,'UD',10,10,NULL),(4,'bda-b-1',4,1,5,1,'UD',6,6,NULL),
      (5,'wikipedia:c',5,6,7,7,'UD',10,10,NULL),(6,'bda-b-2',6,6,5,6,'UD',4,4,NULL),(7,'bda-b-3',7,8,9,8,'KO',1,4,NULL),(8,'bda-b-jl39',8,3,2,2,'KO',1,15,NULL);`);
  return main;
}

test("wiki:wrong-era: each Wikipedia fight on a namesake of another era, with the right person where held, and a copy where they already hold it", () => {
  const main = world();
  const list = wrongEraFights(main);
  assert.deepEqual(list.map((w) => [w.namesake.name, w.bout.date, w.bout.other, w.right?.name ?? null, w.copyOf?.ext ?? null]), [
    ["John Lewis", "1932-11-16", "Maxie Rosenbloom", "John Henry Lewis", null],
    ["John Lewis", "1939-01-25", "Joe Louis", "John Henry Lewis", "bda-b-jl39"],
    ["Santiago Gonzalez", "1952-04-29", "Willie Pep", null, null]]);
  assert.equal(list[0].why, "the held John Lewis boxed 2020, not 1932, and 3 of their official 10 fights are held (82 unheld needed for a career 81 years earlier)");
  const d = wrongEraDrafts(list, "owner, 2026-12-28");
  assert.deepEqual(d.fights.map((x) => [x.drop, x.keep]), [["wikipedia:a", "bda-b-jl39"]]);
  assert.deepEqual(d.fighters.map((x) => [x.split, x.bouts, x.splitInto ?? null, x.newId ?? null]), [["bda-f-jl", ["wikipedia:b"], "wikidata:Q3", null], ["bda-f-sg", ["wikipedia:c"], null, "split:santiago-gonzalez-1952"]]);
  for (const f of d.fighters) assert.deepEqual(fighterCorrectionProblems(f as FighterCorrection), [], JSON.stringify(f));
  const pkg = JSON.parse(src("package.json")) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts["wiki:wrong-era"], "tsx scripts/wiki-wrong-era.ts");
  assert.match(src("scripts/wiki-wrong-era.ts"), /readOnly: true/);
});

test("split into an existing profile: the fights move to the right person; it waits while that profile is not held; the status says so", () => {
  const main = world();
  const c: FighterCorrection = { split: "bda-f-jl", bouts: ["wikipedia:b"], splitInto: "wikidata:Q3", reason: "John Henry Lewis's 1932 fight, added onto a modern John Lewis.", decided: "owner, 2026-12-28" };
  assert.deepEqual(fighterCorrectionProblems(c), []);
  assert.deepEqual(fighterCorrectionProblems({ ...c, name: "x" }), ["split needs a fighter id, bouts (bout ids), and either name and newId (split:...) or splitInto (an existing fighter id)"]);
  assert.equal(correctionsStatus(main, { fights: [], fighters: [c] })[0].state, "pending");
  assert.deepEqual(applyFighterCorrections(main, [c], null).split, ["John Lewis (bda-f-jl): 1 fight(s) moved to John Henry Lewis (wikidata:Q3)"]);
  assert.deepEqual({ ...(main.prepare("SELECT red_id, blue_id, winner_id FROM bouts WHERE id = 2").get() as object) }, { red_id: 3, blue_id: 4, winner_id: 3 });
  assert.equal((main.prepare("SELECT COUNT(*) n FROM boxers").get() as { n: number }).n, 9, "no profile is made");
  assert.equal(correctionsStatus(main, { fights: [], fighters: [c] })[0].state, "applied");
  const w = { ...c, splitInto: "wikidata:Q99" };
  assert.deepEqual(applyFighterCorrections(main, [w], null).waiting, ["split bda-f-jl (the profile to move to, wikidata:Q99, is not in this database)"]);
  assert.equal(correctionsStatus(main, { fights: [], fighters: [w] })[0].state, "waiting");
});

test("a named stand-in decides a pair: the copy against the stand-in is drafted for removal", () => {
  const main = new DatabaseSync(":memory:");
  main.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, birth_year INT, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, date TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, winner_id INT, method TEXT, end_round INT, rounds INT, status TEXT);
    INSERT INTO boxers VALUES (1,'FOR','jerry-forrest','Jerry Forrest',1987,30,6,2,0),(2,'ALE','scott-alexander','Scott Alexander',1990,10,10,0,0),(3,'LAC','skylar-michael-lacy','Skylar Michael Lacy',1995,8,1,0,0),(4,'HUN','michael-hunter','Michael Hunter',1988,1,2,0,0);
    INSERT INTO events VALUES (1,'e1','2023-06-02',NULL),(2,'e2','2023-06-10',NULL);
    INSERT INTO bouts VALUES (1,'bout-1',1,1,3,3,'UD',8,8,NULL),(2,'bout-2',1,1,4,4,'UD',8,8,NULL),(3,'bout-3',2,2,3,3,'UD',8,8,NULL),(4,'bout-4',2,2,4,4,'UD',8,8,NULL);`);
  const r = twiceReport(main, () => null, "owner, 2026-12-28");
  assert.equal(r.standIns[0].standIn, "Michael Hunter");
  assert.deepEqual(r.items.map((x) => [x.pair.fighter, x.draft?.drop, x.draft?.keep]), [["Scott Alexander", "bout-4", "bout-3"], ["Jerry Forrest", "bout-2", "bout-1"]]);
  assert.match(r.items[0].advice.why, /^the copy v Skylar Michael Lacy is kept: Michael Hunter stands in for Skylar Michael Lacy for 2 fighters/);
});

test("a first fight at 13 to 15 in one short career is a wrong birth year (or a young debut), not two people; at 6 it is still two people", () => {
  const main = world();
  const list = disputedTotals(main, null, { wikiDir: fs.mkdtempSync(path.join(os.tmpdir(), "r282-d-")) });
  const s = list.find((x) => x.name === "Seung Bin Yang")!;
  assert.equal(s.twoPeople, null);
  assert.equal(s.splitDraft, null);
  assert.equal(s.youngDebut, "the first held fight (2025) is at 15 by the birth year (2010), in one career of 1 year");
  assert.match(s.settle, /^the birth year looks wrong, or a very young debut/);
  main.exec("UPDATE boxers SET birth_year = 2018 WHERE id = 8");
  assert.match(disputedTotals(main, null, { wikiDir: fs.mkdtempSync(path.join(os.tmpdir(), "r282-e-")) }).find((x) => x.name === "Seung Bin Yang")!.settle, /^possibly two people on one profile/);
});

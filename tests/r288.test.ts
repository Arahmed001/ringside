import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { applyFighterCorrections, fighterCorrectionProblems, loadFighterCorrections } from "../lib/fighter-merge";
import { correctionsStatus } from "../lib/corrections-status";
import { isChecked, wrongEraFights } from "../lib/wrong-era";

const decided = "owner, 2026-12-27 (round 288)";
const reason = "A reason long enough for the check.";

function world() {
  const main = new DatabaseSync(":memory:");
  main.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, aliases TEXT, sex TEXT, birth_year INT, wikipedia_title TEXT, country TEXT, wikidata_id TEXT, vendor_wins INT, vendor_losses INT, vendor_draws INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, date TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, winner_id INT, method TEXT, end_round INT, rounds INT, status TEXT);
    INSERT INTO boxers (id, external_id, slug, name, vendor_wins, vendor_losses, vendor_draws) VALUES (1,'bda-f-om','oliver-mccall','Oliver McCall',61,14,1),(2,'wikidata:Q2','tony-tucker','Tony Tucker',57,7,0),(3,'bda-f-x','x','X',5,5,0);
    INSERT INTO events VALUES (1,'e1','1989-02-04',NULL),(2,'e2','2025-06-04',NULL),(3,'e3','1988-01-01',NULL);
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, winner_id, method, rounds, status) VALUES
      (1,'wikipedia:a',1,1,2,2,'UD',10,NULL),(2,'bda-b-1',2,1,3,1,'UD',8,NULL),(3,'wikipedia:b',3,1,2,1,'UD',10,NULL);`);
  return main;
}

test("round 288: a checked entry is a decision only: valid, applied as nothing, shown as a note", () => {
  const c = { checked: "bda-f-om", from: "1989", until: "2007", source: "https://www.wikidata.org/wiki/Q1342646", reason, decided };
  assert.deepEqual(fighterCorrectionProblems(c), []);
  assert.ok(fighterCorrectionProblems({ ...c, from: "2008" }).length, "from after until is refused");
  assert.ok(fighterCorrectionProblems({ ...c, until: "07" }).length, "years are four digits");
  assert.ok(fighterCorrectionProblems({ ...c, source: undefined }).length, "a source is needed");
  assert.ok(fighterCorrectionProblems({ ...c, country: "bda-f-om" }).length, "one change per entry");
  const main = world(), before = JSON.stringify(main.prepare("SELECT * FROM bouts").all());
  applyFighterCorrections(main, [c]);
  assert.equal(JSON.stringify(main.prepare("SELECT * FROM bouts").all()), before);
  const s = correctionsStatus(main, { fights: [], fighters: [c] });
  assert.deepEqual(s.map((x) => [x.kind, x.state]), [["checked", "note"]]);
});

test("round 288: wiki:wrong-era leaves out the checked years only, and counts them", () => {
  const main = world();
  assert.deepEqual(wrongEraFights(main).map((w) => w.bout.date), ["1988-01-01", "1989-02-04"]);
  const skipped = { fights: 0, fighters: new Set<string>() };
  const list = wrongEraFights(main, [{ checked: "bda-f-om", from: "1989", until: "2007" }], skipped);
  assert.deepEqual(list.map((w) => w.bout.date), ["1988-01-01"], "1988 is outside the checked years");
  assert.deepEqual([skipped.fights, [...skipped.fighters]], [1, ["bda-f-om"]]);
  assert.equal(isChecked([{ checked: "bda-f-om", from: "1989", until: "2007" }], "bda-f-x", "1990-01-01"), false, "another profile is not covered");
});

test("round 288: the committed checked entries load", () => {
  const list = loadFighterCorrections().filter((c) => c.checked);
  // round 288's four, round 293's three (Okine, Collado, Plotnikov), round 294's Rollin Williams, round 328's Baby Arizmendi
  assert.equal(list.length, 9);
  for (const c of list) assert.match(c.source ?? "", /^https:\/\//);
});

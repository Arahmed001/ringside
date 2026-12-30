import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { applyFighterCorrections, fighterCorrectionProblems, loadFighterCorrections, mixedFights } from "../lib/fighter-merge";

const why = { reason: "the supplier leaves the sex out (test)", decided: "owner, 2026-12-30" };

test("a female entry sets the sex once, again after a load, and the fights between a man and a woman are listed", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, slug TEXT, name TEXT, country TEXT, wikidata_id TEXT, sex TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, name TEXT, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, winner_id INTEGER);
    INSERT INTO boxers (id, external_id, slug, name, sex) VALUES (1, 'a', 'a', 'Ann', 'female'), (2, 'b', 'b', 'Bea', 'male'), (3, 'c', 'c', 'Cid', 'male'), (4, 'd', 'd', 'Dan', 'male');
    INSERT INTO events VALUES (1, 'Card', '2026-01-01'); INSERT INTO bouts (id, event_id, red_id, blue_id) VALUES (1, 1, 2, 1), (2, 1, 1, 3), (3, 1, 3, 4);`);
  const list = [{ female: ["b Bea", "zz Not Held"], ...why }];
  assert.deepEqual(mixedFights(db).map((f) => `${f.woman} v ${f.man}`), ["Ann v Bea", "Ann v Cid"]);
  assert.equal(applyFighterCorrections(db, list, null).women, 1);
  assert.deepEqual(mixedFights(db).map((f) => f.man), ["Cid"]);
  assert.equal(applyFighterCorrections(db, list, null).women, 0);
  db.exec("UPDATE boxers SET sex = 'male' WHERE id = 2"); // the next load
  assert.equal(applyFighterCorrections(db, list, null).women, 1);
});

test("a female entry needs ids with names, each once; no one is in two of the committed lists", () => {
  assert.deepEqual(fighterCorrectionProblems({ female: ["b Bea"], ...why }), []);
  for (const female of [[], ["b"], ["b Bea", "b Bea"]]) assert.equal(fighterCorrectionProblems({ female, ...why }).length, 1);
  const all = loadFighterCorrections().flatMap((c) => c.female ?? []);
  assert.equal(new Set(all.map((x) => x.split(" ")[0])).size, all.length);
});

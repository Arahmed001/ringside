import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { loadFighterCorrections, tooEarlyFights } from "../lib/fighter-merge";
import { notInProRecord } from "../lib/unconfirmed-fights";

test("an exhibition, an amateur tournament and another sport do not make a fight too early", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, birth_year INTEGER, turned_pro INTEGER);
    CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT, name TEXT); CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INTEGER, red_id INTEGER, blue_id INTEGER, status TEXT);
    INSERT INTO boxers VALUES (1, 'a', 'Floyd Mayweather', NULL, NULL), (2, 'b', 'Tenshin Nasukawa', 1998, 2023), (3, 'c', 'Late Pro', NULL, 2020);
    INSERT INTO events VALUES (1, '2018-12-31', 'RIZIN 14'), (2, '2011-04-15', 'World Series of Boxing: Paris United vs. Baku Fires'), (3, '2013-02-08', 'Bigger''s Better 19: Lisbon'), (4, '2015-01-01', NULL);
    INSERT INTO bouts VALUES (1, 1, 1, 2, NULL), (2, 2, 3, 1, NULL), (3, 3, 3, 1, NULL), (4, 4, 3, 1, NULL);`);
  assert.deepEqual(tooEarlyFights(db, []).map((x) => [x.ext, x.first, x.early]), [["c", "2015-01-01", 1]]);
});

test("the World Series of Boxing and the police cup are amateur cards; a boxing card is not", () => {
  assert.equal(notInProRecord("World Series of Boxing: Paris United vs. Baku Fires"), "amateur");
  assert.equal(notInProRecord("Ministry of Internal Affairs Cup 2013: Day 5"), "amateur");
  assert.equal(notInProRecord("Briedis vs. Perez: World Boxing Super Series"), null);
});

test("round 320's entries: five fighters' fights moved, two links taken back, 39 years cleared", () => {
  const mine = loadFighterCorrections().filter((c) => c.decided.includes("(round 320:"));
  assert.equal(mine.filter((c) => c.split).length, 5);
  assert.equal(mine.filter((c) => c.unlink).length, 2);
  const clear = mine.filter((c) => c.clear);
  assert.equal(clear.length, 39);
  assert.ok(clear.every((c) => c.fields!.join() === "turned_pro"));
  assert.equal(new Set(clear.map((c) => c.clear)).size, 39);
});

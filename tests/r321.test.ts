import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { applyFighterCorrections } from "../lib/fighter-merge";

test("a year turned professional from before 14 is emptied, once; 14, and a birth year put right first, stay", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, slug TEXT, name TEXT, country TEXT, birth_date TEXT, birth_year INTEGER, turned_pro INTEGER, wikidata_id TEXT, sex TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, winner_id INTEGER);
    INSERT INTO boxers (id, external_id, slug, name, birth_year, turned_pro) VALUES (1, 'a', 'a', 'Born Pro', 1991, 1991), (2, 'b', 'b', 'Thirteen', 2004, 2017), (3, 'c', 'c', 'Fourteen', 2004, 2018),
      (4, 'd', 'd', 'Wrong Birth', 2002, 1992), (5, 'e', 'e', 'No Birth', NULL, 2001);`);
  const born = [{ born: "d", to: "1971-01-23", source: "https://example.org/x", reason: "his page (test)", decided: "owner, 2026-12-30" }];
  assert.equal(applyFighterCorrections(db, born, null).cleared.length, 2);
  assert.deepEqual((db.prepare("SELECT turned_pro p FROM boxers ORDER BY id").all() as { p: number | null }[]).map((r) => r.p), [null, null, 2018, 1992, 2001]);
  assert.equal(applyFighterCorrections(db, born, null).cleared.length, 0);
});

import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { fighterCorrectionProblems, tooEarlyFights } from "../lib/fighter-merge";

const why = { reason: "a namesake's year (test)", decided: "owner, 2026-12-30" };

test("turned_pro can be cleared", () => {
  assert.deepEqual(fighterCorrectionProblems({ clear: "bda-f-1", fields: ["birth_year", "turned_pro"], ...why }), []);
});

test("fights before 15 or three years before turning professional are listed once per fighter; a cancelled fight and a checked one are not", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, birth_year INTEGER, turned_pro INTEGER);
    CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT, name TEXT); CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INTEGER, red_id INTEGER, blue_id INTEGER, status TEXT);
    INSERT INTO boxers VALUES (1, 'a', 'Too Young', 2000, NULL), (2, 'b', 'Late Pro', NULL, 2020), (3, 'c', 'Fine', 1990, 2005), (4, 'd', 'Unknown', NULL, NULL);
    INSERT INTO events (id, date) VALUES (1, '2014-08-01'), (2, '2017-01-01'), (3, '2018-01-01'), (4, '2005-10-29'), (5, '2003-01-01');
    INSERT INTO bouts VALUES (1, 1, 1, 4, NULL), (2, 2, 4, 2, NULL), (3, 3, 2, 1, NULL), (4, 4, 3, 4, NULL), (5, 5, 3, 4, 'cancelled'), (6, 1, 2, 4, NULL);`);
  assert.deepEqual(tooEarlyFights(db, []).map((x) => [x.ext, x.first, x.opponent, x.early]), [["a", "2014-08-01", "Unknown", 1], ["b", "2014-08-01", "Unknown", 3]]);
  const checked = { checked: "a", from: "2014", until: "2014", source: "https://example.org/x", ...why };
  assert.deepEqual(tooEarlyFights(db, [checked]).map((x) => x.ext), ["b"]);
});

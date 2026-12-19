import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { matchFacts } from "../lib/research/match";
import type { CheckedFact } from "../lib/research/types";

test("round 214: a fight rebooked a day apart matches the bout that happened, not the cancelled booking", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, date TEXT, name TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, status TEXT);
    INSERT INTO boxers VALUES (1, 'b1', 'Martin Bakole'), (2, 'b2', 'Efe Ajagba');
    INSERT INTO events VALUES (10, 'e-ny', '2025-05-02', 'Times Square'), (11, 'e-riyadh', '2025-05-03', 'Riyadh');
    INSERT INTO bouts VALUES (100, 'x-cancelled', 10, 1, 2, 'cancelled'), (101, 'x-fought', 11, 1, 2, NULL);`);
  const fact = (date: string): CheckedFact => ({ kind: "weigh_in", event: { name: "Martin Bakole vs Efe Ajagba", date, fighters: ["Martin Bakole", "Efe Ajagba"] }, fighter: "Efe Ajagba",
    values: { officialLb: 240 }, basis: "reported", source: "Fight Mag", sourceUrl: "https://www.fightmag.com/w", quote: "Ajagba weighed 240lbs.", accessedAt: "2026-12-19",
    id: date, host: "fightmag.com", status: "verified", reasons: [] });
  const m = matchFacts(db, [fact("2025-05-03")], { today: "2026-12-19" });
  assert.deepEqual(m.unmatched, []);
  assert.equal(m.rows.weighIns![0].boutExternalId, "x-fought");
  db.exec("UPDATE bouts SET status = NULL WHERE id = 100");
  const two = matchFacts(db, [fact("2025-05-03")], { today: "2026-12-19" });
  assert.equal(two.rows.weighIns![0].boutExternalId, "x-fought", "two real bouts a day apart: the one on the fact's date");
  db.exec("UPDATE events SET date = '2025-05-03' WHERE id = 10");
  assert.equal(matchFacts(db, [fact("2025-05-03")], { today: "2026-12-19" }).unmatched[0]?.reason, "more than one bout matches", "two real bouts on one date: not guessed");
});

test("round 214: a short first name is the same boxer, with the same surname only", async () => {
  const { sameBoxer } = await import("../lib/research/match");
  assert.ok(sameBoxer("Dave Allen", "David Allen"));
  assert.ok(sameBoxer("Mike Perry", "Michael Perry"));
  assert.ok(sameBoxer("Tony Bellew", "Anthony Bellew"));
  assert.ok(sameBoxer("Alex Arthur", "Alexander Arthur"), "the prefix rule as before");
  assert.ok(!sameBoxer("Dave Allen", "David Allan"), "the surname must still be the same");
  assert.ok(!sameBoxer("Dave Allen", "Daniel Allen"));
  assert.ok(!sameBoxer("Mike Allen", "David Allen"));
});

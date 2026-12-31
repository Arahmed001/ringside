import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { miniFeed, providerOf, tempDb } from "./helpers";

/** Round 328: a split can name a fight by its day, and the report lists fights 25 or more years apart on one profile. */

const cleanup = tempDb("r328");
const files = ["fighters", "fights"].map((k) => path.join(os.tmpdir(), `r328-${k}-${process.pid}.json`));
const committed = path.join(process.cwd(), "data", "corrections", "fighters.json");
[process.env.FIGHTER_CORRECTIONS, process.env.FIGHT_CORRECTIONS] = files;
for (const f of files) fs.writeFileSync(f, "[]");
after(() => { cleanup(); for (const f of files) fs.rmSync(f, { force: true }); });

let fm: typeof import("../lib/fighter-merge"), db: DatabaseSync;
const why = { reason: "a namesake's fight (test)", decided: "owner, 2026-12-31" };
const onA = () => (db.prepare("SELECT COUNT(*) n FROM bouts v JOIN boxers b ON b.id IN (v.red_id, v.blue_id) JOIN events e ON e.id = v.event_id WHERE b.external_id = 'A' AND e.date = '2025-01-10'").get() as { n: number }).n;

before(async () => {
  fm = await import("../lib/fighter-merge");
  db = await (await import("../lib/db")).getDb();
  await (await import("../lib/ingest")).ingest(db, providerOf(miniFeed()));
});

test("a day in a split must be a real date", () => {
  const entry = (b: string) => ({ split: "A", bouts: [b], name: "Older Man", newId: "split:older-man", ...why });
  assert.deepEqual(fm.fighterCorrectionProblems(entry("on:1986-02-16")), []);
  for (const b of ["on:1986-02-30", "on:1986", "on:"]) assert.ok(fm.fighterCorrectionProblems(entry(b)).length, b);
});

test("a split by day moves that day's fight, once, and the status follows", async () => {
  const list = [{ split: "A", bouts: ["on:2025-01-10", "on:1901-01-01"], name: "Older Man", newId: "split:older-man", ...why }];
  const { correctionsStatus } = await import("../lib/corrections-status");
  const state = () => correctionsStatus(db, { fights: [], fighters: list }).map((s) => s.state);
  assert.equal(onA(), 1);
  assert.deepEqual(state(), ["pending"]);
  assert.match(fm.applyFighterCorrections(db, list, null).split![0], /1 fight\(s\) moved to Older Man/);
  assert.equal(onA(), 0);
  assert.deepEqual(state(), ["applied"]);
  assert.equal(fm.applyFighterCorrections(db, list, null).split, undefined, "a second run has nothing to do");
});

test("fights 25 or more years apart are listed, exhibitions and checked careers are not", () => {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT, name TEXT); CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INTEGER, red_id INTEGER, blue_id INTEGER, status TEXT);
    INSERT INTO boxers VALUES (1, 'a', 'Pedro O'), (2, 'b', 'Baby A'), (3, 'c', 'Yori C'), (4, 'd', 'Long One');
    INSERT INTO events VALUES (1, '1945-06-23', NULL), (2, '1998-06-05', NULL), (3, '1980-01-01', NULL), (4, '2004-01-01', NULL), (5, '2024-01-01', 'Bigger''s Better 19: Lisbon');
    INSERT INTO bouts VALUES (1, 1, 1, 2, NULL), (2, 2, 3, 1, NULL), (3, 3, 4, 3, NULL), (4, 4, 4, 2, 'cancelled'), (5, 5, 4, 2, NULL);`);
  assert.deepEqual(fm.longGaps(d, []).map((x) => [x.ext, x.before, x.opponent, x.after]), [["a", "1945-06-23", "Baby A", "1998-06-05"]]);
  assert.deepEqual(fm.longGaps(d, [{ checked: "a", from: "1945", until: "1945", source: "https://example.org/x", ...why }]), []);
});

test("the round's entries: 11 splits of 16 fights by day, Arizmendi checked, the Hernandezes different", () => {
  const mine = fm.loadFighterCorrections(committed).filter((c) => /round 328/.test(c.decided));
  const splits = mine.filter((c) => c.split);
  assert.deepEqual([mine.length, splits.length, splits.flatMap((c) => c.bouts!).length], [13, 11, 16]);
  assert.ok(splits.every((c) => c.bouts!.every((b) => b.startsWith("on:"))));
  assert.equal(new Set(splits.map((c) => c.newId)).size, 11);
});

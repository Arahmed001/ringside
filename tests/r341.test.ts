import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { endingOf, resultDiffs } from "../lib/record-results";
import { loadFightCorrections } from "../lib/fight-corrections";

/** Round 341: held results the fighters' own Wikipedia records give differently (results:check). */

const table = (rows: string[]) => `==Professional boxing record==
{| class="wikitable"
! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes
${rows.map((r) => `|-\n${r}`).join("\n")}
|}`;
const row = (res: string, opp: string, type: string, round: string, date: string) => `| 1 || ${res} || 1–0 || align=left|[[${opp}]] || ${type} || ${round} || ${date} || align=left|Somewhere ||`;

function world(held: [method: string, round: number, winner: number | null][]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r341-"));
  const page = (name: string, rows: string[]) => fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ page: name, revision: "1", wikitext: table(rows) }));
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, wikipedia_title TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, name TEXT, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INT, red_id INT, blue_id INT, winner_id INT, method TEXT, end_round INT, status TEXT);
    INSERT INTO boxers VALUES (1,'A','Alan Able','Alan_Able'),(2,'B','Ben Baker','Ben_Baker'),(3,'C','Carl Cole',NULL);`);
  held.forEach(([m, r, w], i) => {
    db.prepare("INSERT INTO events VALUES (?, ?, ?)").run(i + 1, `Card ${i + 1}`, `202${i}-03-07`);
    db.prepare("INSERT INTO bouts VALUES (?, ?, ?, 1, 2, ?, ?, ?, NULL)").run(i + 1, `b${i + 1}`, i + 1, w, m, r);
  });
  return { dir, page, db };
}
const both = (w: ReturnType<typeof world>, says: [type: string, round: string, result?: string][]) => {
  const flip = (r = "Win") => r === "Win" ? "Loss" : r;
  w.page("Alan_Able", says.map(([t, r, res], i) => row(res ?? "Win", "Ben Baker", t, r, `7 Mar 202${i}`)));
  w.page("Ben_Baker", says.map(([t, r, res], i) => row(flip(res), "Alan Able", t, r, `7 Mar 202${i}`)));
};

test("round 341: a retirement, a disqualification and an early technical decision held as a full-length decision are listed, as is a later no contest", () => {
  const w = world([["UD", 12, 1], ["UD", 10, 1], ["UD", 12, 1], ["KO", 4, 1], ["UD", 12, 1]]);
  both(w, [["RTD", "7 (12), 3:00"], ["DQ", "4 (10), 0:33"], ["TD", "9 (12)"], ["NC", "4 (12)", "NC"], ["UD", "12"]]);
  const d = resultDiffs(w.db, w.dir, "2027-01-01");
  assert.deepEqual(d.map((x) => [x.boutId, x.kind, x.both, x.record.winner, x.record.method, x.record.round]), [
    [1, "ending", true, "Alan Able", "RTD", 7], [2, "ending", true, "Alan Able", "DQ", 4], [3, "ending", true, "Alan Able", "TD", 9], [4, "winner", true, null, "NC", 4],
  ]);
});

test("round 341: another round and another kind of decision are told apart; a KO the records call TKO is only counted", () => {
  const w = world([["TKO", 9, 1], ["UD", 12, 1], ["KO", 3, 1]]);
  both(w, [["TKO", "8 (12), 1:50"], ["SD", "12"], ["TKO", "3 (8), 1:00"]]);
  const n = { both: 0, one: 0, recordsDiffer: 0, stoppageName: 0 };
  assert.deepEqual(resultDiffs(w.db, w.dir, "2027-01-01", n).map((x) => x.kind), ["round", "cards"]);
  assert.deepEqual(n, { both: 3, one: 0, recordsDiffer: 0, stoppageName: 1 });
});

test("round 341: two records that tell the fight differently say nothing, and one record alone is marked so", () => {
  const w = world([["UD", 12, 1], ["UD", 12, 1]]);
  w.page("Alan_Able", [row("Win", "Ben Baker", "RTD", "7 (12)", "7 Mar 2020"), row("Win", "Ben Baker", "RTD", "5 (12)", "7 Mar 2021")]);
  w.page("Ben_Baker", [row("Loss", "Alan Able", "UD", "12", "7 Mar 2020")]);
  const n = { both: 0, one: 0, recordsDiffer: 0, stoppageName: 0 };
  assert.deepEqual(resultDiffs(w.db, w.dir, "2027-01-01", n).map((x) => [x.boutId, x.both]), [[2, false]]);
  assert.equal(n.recordsDiffer, 1);
});

test("round 341: how a method is read", () => {
  assert.deepEqual(["UD", "PTS", "TD", "RTD", "TKO", "DQ", "NC", "", "?"].map(endingOf), ["decision", "decision", "technical", "stoppage", "stoppage", "dq", "nc", null, null]);
});

test("round 341: the committed results", () => {
  const of = (id: string) => loadFightCorrections().filter((c) => c.result === id).map((c) => [c.method, c.endRound, c.rounds ?? null]);
  assert.deepEqual(of("bda-b-69a4747096070df80d8bcbce"), [["RTD", 6, null]], "Ennis v Stanionis");
  assert.deepEqual(of("bda-b-682a7bd271d21b5554e6ba05"), [["RTD", 7, null]], "Fundora v Tszyu II");
  assert.deepEqual(of("bda-b-696fbaf0112ecc42c354d3c0"), [["TD", 7, 12]], "Marquez v Gainer, over 12 rounds");
});

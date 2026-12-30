import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ringName, unconfirmedFights } from "../lib/unconfirmed-fights";
import { loadFightCorrections } from "../lib/fight-corrections";

/** Round 300: the unconfirmed report knows a fighter's ring name (the stars' records name their opponents by it), and the misdated Jennings vs.
 *  Dimitrenko card joins its 18 August 2018 card. */

const table = (rows: string[]) => `==Professional boxing record==
{| class="wikitable"
! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes
${rows.map((r) => `|-\n${r}`).join("\n")}
|}`;
const row = (opp: string, date: string) => `| 1 || Win || 1–0 || align=left|${opp} || UD || 10 || ${date} || align=left|Somewhere ||`;

test("round 300: a ring name is a nickname of two words or more", () => {
  assert.equal(ringName("Knockout CP Freshmart", "Thammanoon Niyomtrong"), "Knockout CP Freshmart");
  assert.equal(ringName("Charlie Ota", "Charles Bellamy"), "Charlie Ota");
  assert.equal(ringName("Jo Jo Dan", "Ionuț Dan Ion"), "Jo Jo Dan");
  assert.equal(ringName("Canelo", "Saul Alvarez"), null, "one word is a nickname, not a name");
  assert.equal(ringName("Saul Alvarez", "Saul Alvarez"), null, "the name itself");
  assert.equal(ringName("The 'Real Deal' 2", "Evander Holyfield"), null, "not a name");
  assert.equal(ringName(null, "Anyone"), null);
});

test("round 300: the report takes the ring name the record uses, and only the same name", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r300-"));
  fs.writeFileSync(path.join(dir, "Oscar_Star.json"), JSON.stringify({ page: "Oscar_Star", revision: "1", wikitext: table([
    row("Opening Bout", "1 January 2020"), row("Knockout CP Freshmart", "16 November 2024"), row("Mike Smith", "1 March 2025"), row("Closing Bout", "1 January 2026"),
  ]) }));
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, name TEXT, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INT, red_id INT, blue_id INT, winner_id INT, status TEXT);
    INSERT INTO boxers VALUES (1,'A','oscar-star','Oscar Star',NULL,NULL,'Oscar_Star'),(2,'B','thammanoon','Thammanoon Niyomtrong',NULL,'Knockout CP Freshmart',NULL),
      (3,'C','tom-jones','Tom Jones',NULL,'Iron Mike',NULL);
    INSERT INTO events VALUES (1,'Card 1','2024-11-16'),(2,'Card 2','2025-03-01');
    INSERT INTO bouts VALUES (1,'b1',1,1,2,1,NULL),(2,'b2',2,1,3,1,NULL);`);
  const u = unconfirmedFights(db, dir, "2026-12-29");
  assert.deepEqual(u.map((x) => x.boutId), [2], "the ring name clears bout 1; 'Iron Mike' sharing a word with 'Mike Smith' does not clear bout 2");
});

test("round 300: the misdated Jennings vs. Dimitrenko card moves to 18 August 2018", () => {
  const m = loadFightCorrections().filter((c) => c.moveCard && !c.decided.includes("round 314"));
  assert.equal(m.length, 2, "the moveCards before round 314 (its own are checked in r314.test.ts)");
  const j = m.find((c) => c.moveCard?.from === "bda-e-696e6074d0b623de594caa0e");
  assert.equal(j?.moveCard?.to, "bda-e-671ab48736de0e5f41678e97");
  assert.match(j?.reason ?? "", /18 August 2018/);
});

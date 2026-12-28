import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { unconfirmedFights } from "../lib/unconfirmed-fights";

/** Round 298: held fights a fighter's own Wikipedia record leaves out, inside the dates it covers (fights:unconfirmed). */

const table = (rows: string[]) => `==Professional boxing record==
{| class="wikitable"
! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes
${rows.map((r) => `|-\n${r}`).join("\n")}
|}`;
const row = (opp: string, date: string) => `| 1 || Win || 1–0 || align=left|[[${opp}]] || UD || 10 || ${date} || align=left|Somewhere ||`;

function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r298-"));
  const page = (name: string, rows: string[]) => fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ page: name, revision: "1", wikitext: table(rows) }));
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, name TEXT, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INT, red_id INT, blue_id INT, winner_id INT, status TEXT);
    INSERT INTO boxers VALUES (1,'A','alan-able','Alan Able',NULL,NULL,'Alan_Able'),(2,'B','ben-baker','Ben Baker',NULL,NULL,NULL),(3,'C','carl-cole','Carl Cole',NULL,NULL,'Carl_Cole'),
      (4,'D','dan-dart','Dan Dart',NULL,NULL,NULL),(5,'E','eli-east','Eli East',NULL,NULL,NULL),(6,'F','fred-fox','Fred Fox',NULL,NULL,NULL),(7,'G','gus-gray','Gus Gray',NULL,NULL,'Gus_Gray');
    INSERT INTO events VALUES (1,'Card 1','2020-01-01'),(2,'Card 2','2021-06-05'),(3,'Card 3','2022-03-01'),(4,'Card 4','2022-08-01'),(5,'BKFC 9','2022-09-01'),(6,'Card 6','2023-01-01'),(7,'Card 7','2019-01-01');
    INSERT INTO bouts VALUES (1,'b1',1,1,2,1,NULL),(2,'b2',2,1,4,1,NULL),(3,'b3',3,1,3,1,NULL),(4,'b4',4,1,5,1,NULL),(5,'b5',5,1,6,1,NULL),(6,'b6',6,1,2,1,NULL),
      (7,'b7',4,1,6,NULL,'cancelled'),(8,'b8',7,1,2,1,NULL),(9,'b9',2,7,5,7,NULL);`);
  return { dir, page, db };
}

test("round 298: a held fight inside the record's dates that the record leaves out is listed; a confirmed, cancelled, bare-knuckle or out-of-range one is not", () => {
  const { dir, page, db } = world();
  // Alan's record: 2020-01-01 (Ben Baker), 2021-06-01 (Dan Dart, four days from the held 2021-06-05), 2023-01-01 (Ben Baker)
  page("Alan_Able", [row("Ben Baker", "1 Jan 2020"), row("Dan Dart", "1 Jun 2021"), row("Ben Baker", "1 Jan 2023")]);
  // Carl's record has the 2022-03-01 fight with Alan: confirmed by the other side
  page("Carl_Cole", [row("Alan Able", "1 Mar 2022"), row("Someone", "1 Jan 2024")]);
  // Gus's record covers 2021-06-05 and leaves out Eli East
  page("Gus_Gray", [row("Someone", "1 Jan 2020"), row("Other", "1 Jan 2022")]);
  const u = unconfirmedFights(db, dir, "2026-12-28");
  assert.deepEqual(u.map((x) => [x.boutId, x.fighter.name, x.opponent.name, x.kind, x.recordDate]), [
    [2, "Alan Able", "Dan Dart", "one", "2021-06-01"],
    [9, "Gus Gray", "Eli East", "one", null],
    [4, "Alan Able", "Eli East", "one", null],
  ]);
  // bout 1 and 6: in the record; 3: Carl's record has it; 5: bare knuckle; 7: cancelled; 8: before the record's first row
});

test("round 298: a fight both records cover and leave out is 'neither', listed once; an untitled namesake's page is never read", () => {
  const { dir, page, db } = world();
  page("Alan_Able", [row("Ben Baker", "1 Jan 2020"), row("Ben Baker", "1 Jan 2023")]);
  page("Carl_Cole", [row("Someone", "1 Jan 2021"), row("Someone", "1 Jan 2024")]);
  page("Ben_Baker", [row("Nobody", "1 Jan 2010"), row("Nobody", "1 Jan 2030")]); // Ben has no stored title: this page is not his
  const u = unconfirmedFights(db, dir, "2026-12-28");
  const carl = u.filter((x) => x.boutId === 3);
  assert.equal(carl.length, 1);
  assert.equal(carl[0].kind, "neither");
  assert.ok(!u.some((x) => x.fighter.name === "Ben Baker"));
  assert.match(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8"), /"fights:unconfirmed": "tsx scripts\/fights-unconfirmed\.ts"/);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dayOffCards } from "../lib/day-off-cards";

/** Round 304: cards:day-off lists cards whose fighters' records put the fight a day off the held date, none on the held day. */

const row = (opp: string, date: string) => `| 1 || Win || 1–0 || align=left|${opp} || UD || 10 || ${date} || align=left|Somewhere ||`;
const page = (dir: string, title: string, rows: [string, string][]) => fs.writeFileSync(path.join(dir, `${title}.json`), JSON.stringify({ page: title, revision: "1", wikitext: `==Professional boxing record==
{| class="wikitable"
! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes
${rows.map(([o, d]) => `|-\n${row(o, d)}`).join("\n")}
|}` }));

function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r304-"));
  page(dir, "Ann_Able", [["Bea Bold", "1 May 2015"], ["Cat Cool", "3 October 2020"], ["Dee Dash", "6 March 2021"]]);
  page(dir, "Bea_Bold", [["Ann Able", "1 May 2015"]]);
  page(dir, "Cat_Cool", [["Ann Able", "5 October 2020"]]);
  page(dir, "Eve_Even", [["Fay Fine", "2 April 2022"]]);
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INT, red_id INT, blue_id INT, winner_id INT, status TEXT);
    INSERT INTO boxers VALUES (1,'A','ann-able','Ann Able',NULL,NULL,'Ann_Able'),(2,'B','bea-bold','Bea Bold',NULL,NULL,'Bea_Bold'),(3,'C','cat-cool','Cat Cool',NULL,NULL,'Cat_Cool'),
      (4,'D','dee-dash','Dee Dash',NULL,NULL,NULL),(5,'E','eve-even','Eve Even',NULL,NULL,NULL),(6,'F','fay-fine','Fay Fine',NULL,NULL,NULL);
    INSERT INTO events VALUES (1,'e-late','Able vs. Bold','2015-05-02','Arena','Las Vegas','United States'),
      (2,'e-split','Able vs. Cool','2020-10-04','Hall','Dallas','United States'),
      (3,'e-held','Able vs. Dash','2021-03-06','Hall','Paris','France'),
      (4,'e-one','Even vs. Fine','2022-04-03','Bubble','Austin','United States'),
      (5,'e-cancel','Able vs. Bold 2','2023-01-02','Arena','Reno','United States');
    INSERT INTO bouts VALUES (1,'b1',1,1,2,1,NULL),(2,'b2',2,1,3,1,NULL),(3,'b3',3,1,4,1,NULL),(4,'b4',4,5,6,5,NULL),(5,'b5',5,1,2,1,'cancelled');`);
  return { db, dir };
}

test("round 304: a card all the records put a day before is listed late, with each record counted once", () => {
  const { db, dir } = world();
  const out = dayOffCards(db, dir, "2026-12-29");
  const late = out.find((x) => x.ext === "e-late");
  assert.ok(late);
  assert.equal(late.way, "late");
  assert.equal(late.recordDate, "2015-05-01");
  assert.equal(late.votes, 2);
  assert.deepEqual([late.fights, late.cardFights], [1, 1]);
  assert.deepEqual(late.pages, ["Ann_Able", "Bea_Bold"]);
});

test("round 304: a card a record has on its held day is never listed, and records split either way say nothing", () => {
  const { db, dir } = world();
  const ids = dayOffCards(db, dir, "2026-12-29").map((x) => x.ext);
  assert.ok(!ids.includes("e-held"), "Ann's record has the held day");
  assert.ok(!ids.includes("e-split"), "one record says the day before, the other the day after");
  assert.ok(!ids.includes("e-cancel"), "a cancelled fight is not read");
});

test("round 304: a fighter without a stored article speaks by name, for the same opponent only, and a checked card is left out and counted", () => {
  const { db, dir } = world();
  const one = dayOffCards(db, dir, "2026-12-29").find((x) => x.ext === "e-one");
  assert.ok(one, "Eve's page by name has Fay a day before");
  assert.equal(one.votes, 1);
  const left = { checked: 0 };
  const ids = dayOffCards(db, dir, "2026-12-29", new Map([["e-late", "2015-05-02"]]), left).map((x) => x.ext);
  assert.ok(!ids.includes("e-late"));
  assert.equal(left.checked, 1);
  db.exec("UPDATE boxers SET name = 'Fay Finer' WHERE id = 6");
  assert.ok(!dayOffCards(db, dir, "2026-12-29").some((x) => x.ext === "e-one"), "another name: the page says nothing");
});

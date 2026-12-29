import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { checkedCardDates, correctionProblems, dateCheckedState, loadFightCorrections, type FightCorrection } from "../lib/fight-corrections";
import { correctionsStatus } from "../lib/corrections-status";
import { unconfirmedFights, type LeftOut } from "../lib/unconfirmed-fights";

/** Round 302: fights.json `dateChecked` records a card's held date a source confirms; the unconfirmed report leaves out the record's mismatch. */

const OK: FightCorrection = { dateChecked: "bda-e-card1", date: "2017-02-04", source: "https://de.wikipedia.org/wiki/Agit_Kabayel", reason: "the German record has 4 February", decided: "owner, 2026-12-29" };

test("round 302: a dateChecked entry needs the card, the date and the source, and is one change", () => {
  assert.deepEqual(correctionProblems(OK), []);
  assert.match(correctionProblems({ ...OK, date: "4 Feb 2017" }).join(), /dateChecked needs the date/);
  assert.match(correctionProblems({ ...OK, source: "http://x" }).join(), /dateChecked needs the source page/);
  assert.match(correctionProblems({ ...OK, dateChecked: "bad id!" }).join(), /dateChecked must be an id/);
  assert.match(correctionProblems({ ...OK, cardDate: "bda-e-card1", from: "2017-02-04", to: "2017-02-24" }).join(), /one change per entry/);
});

test("round 302: its status is a note while the card holds the date, waiting once redated, and it changes nothing", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, date TEXT); INSERT INTO events VALUES (1,'bda-e-card1','Kabayel vs. Hubeaux','2017-02-04');");
  assert.equal(dateCheckedState(db, OK), "same");
  const st = () => correctionsStatus(db, { fights: [OK], fighters: [] })[0];
  assert.equal(st().state, "note");
  db.exec("UPDATE events SET date = '2017-02-05'");
  assert.equal(st().state, "waiting");
  assert.equal(correctionsStatus(db, { fights: [{ ...OK, dateChecked: "bda-e-gone" }], fighters: [] })[0].state, "nothing to do");
  assert.deepEqual([...checkedCardDates([OK, { ...OK, dateChecked: undefined, drop: "a-b-c", keep: "d-e-f" }])], [["bda-e-card1", "2017-02-04"]]);
});

test("round 302: the report leaves out a record's mismatch on a checked card, while the card holds the checked date", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r302-"));
  const row = (opp: string, date: string) => `| 1 || Win || 1–0 || align=left|${opp} || UD || 10 || ${date} || align=left|Somewhere ||`;
  fs.writeFileSync(path.join(dir, "Agit_Star.json"), JSON.stringify({ page: "Agit_Star", revision: "1", wikitext: `==Professional boxing record==
{| class="wikitable"
! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes
${[row("Opening Bout", "1 January 2015"), row("Herve Hope", "24 February 2017"), row("Closing Bout", "1 January 2020")].map((r) => `|-\n${r}`).join("\n")}
|}` }));
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INT, red_id INT, blue_id INT, winner_id INT, status TEXT);
    INSERT INTO boxers VALUES (1,'A','agit-star','Agit Star',NULL,NULL,'Agit_Star'),(2,'B','herve-hope','Herve Hope',NULL,NULL,NULL);
    INSERT INTO events VALUES (1,'bda-e-card1','Star vs. Hope','2017-02-04');
    INSERT INTO bouts VALUES (1,'b1',1,1,2,1,NULL);`);
  const run = (checked: Map<string, string>) => { const left: LeftOut = { amateur: 0, "other sport": 0 }; return { u: unconfirmedFights(db, dir, "2026-12-29", left, checked), left }; };
  assert.equal(run(new Map()).u.length, 1, "without the entry the mismatch is listed");
  const r = run(checkedCardDates([OK]));
  assert.equal(r.u.length, 0);
  assert.equal(r.left.checked, 1);
  assert.equal(run(new Map([["bda-e-card1", "2017-02-05"]])).u.length, 1, "a checked date the card no longer holds says nothing");
});

test("round 302: the fourteen committed checked dates load", () => {
  const d = loadFightCorrections().filter((c) => c.dateChecked).slice(0, 14); // round 302's, the first fourteen
  assert.equal(d.length, 14);
  assert.ok(d.every((c) => c.source?.startsWith("https://") && c.decided === "owner, 2026-12-29"));
  assert.ok(d.some((c) => c.dateChecked === "bda-e-696e686c5b6771c8a18f25ac" && c.date === "2017-02-04"));
});

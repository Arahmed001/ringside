import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DISPUTED_MARKS_SCHEMA } from "../lib/db";
import { adviseTwice, draftEntry, heldTwice } from "../lib/bouts-twice";
import { cachedRecord, matchFor, recordReaches } from "../lib/wiki-record";
import { disputedTotals, printDisputedTotals } from "../lib/watch/disputed-totals";
import { nightlyReport } from "../lib/nightly-report";
import { correctionsStatus, printCorrectionsStatus } from "../lib/corrections-status";
import type { NightlyStatus } from "../lib/nightly-status";

/** Round 280: name matching (option 1), newly disputed fighters (2), date differences (3), a record that cannot tell (4), corrections:status (5). */

const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
const table = (rows: string[]) => `==Professional boxing record==
{| class="wikitable"
! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes
${rows.map((r) => `|-\n${r}`).join("\n")}
|}`;
const row = (res: string, opp: string, how: string, date: string) => `| 1 || ${res} || 1–0 || align=left|[[${opp}]] || ${how} || 10 || ${date} || align=left|Somewhere ||`;

function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r280-"));
  const page = (name: string, rows: string[]) => fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ page: name, revision: "1", wikitext: table(rows) }));
  const main = new DatabaseSync(":memory:");
  main.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, sex TEXT, birth_year INT, wikipedia_title TEXT, country TEXT, wikidata_id TEXT, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, date TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, winner_id INT, method TEXT, end_round INT, rounds INT, status TEXT);
    CREATE TABLE weigh_ins (bout_id INT, boxer_id INT, official_lb REAL, UNIQUE (bout_id, boxer_id));
    ${DISPUTED_MARKS_SCHEMA}
    INSERT INTO boxers (id, external_id, slug, name, vendor_wins, vendor_losses, vendor_draws, record_disputed) VALUES
      (1,'MAD','israil-madrimov','Israil Madrimov',11,2,1,0),(2,'LDS','luis-david-salazar','Luis David Salazar',20,5,0,0),(3,'AS','alexis-salazar','Alexis Salazar',10,9,0,0),
      (4,'NIC','skye-nicolson','Skye Nicolson',12,1,0,0),(5,'YL','yuliahn-luna','Yuliahn Luna',8,4,0,0),(6,'RL','rhonda-luna','Rhonda Luna',3,9,0,0),
      (7,'CON','charles-conwell','Charles Conwell',22,1,0,0),(8,'JG','jorge-garcia','Jorge Garcia',NULL,NULL,NULL,0),(9,'JGP','jorge-garcia-perez','Jorge Garcia Perez',33,4,0,0),
      (10,'FOR','jerry-forrest','Jerry Forrest',30,6,2,0),(11,'LAC','skylar-michael-lacy','Skylar Michael Lacy',9,1,0,0),(12,'HUN','michael-hunter','Michael Hunter',23,2,1,0);
    INSERT INTO events VALUES (1,'e1','2026-01-25',NULL),(2,'e2','2025-12-13',NULL),(3,'e3','2025-04-19',NULL),(4,'e4','2025-04-20',NULL),(5,'e5','2023-06-02',NULL);
    INSERT INTO bouts VALUES (1,'b1',1,1,2,1,'UD',10,10,NULL),(2,'b2',1,1,3,1,'UD',10,10,NULL),(3,'b3',2,4,5,4,'UD',10,10,NULL),(4,'b4',2,4,6,4,'UD',10,10,NULL),
      (5,'b5',3,7,8,8,'UD',10,10,NULL),(6,'b6',4,7,9,9,'SD',10,10,NULL),(7,'b7',5,10,11,11,'UD',10,10,NULL),(8,'b8',5,10,12,12,'UD',10,10,NULL);`);
  const pair = (name: string) => heldTwice(main).find((p) => p.fighter === name)!;
  return { dir, page, main, pair };
}

test("only the same name is a strong match: the full name beats the surname, and the nearer spelling wins between two weak ones", () => {
  const { dir, page, main, pair } = world();
  page("Israil_Madrimov", [row("Win", "Luis David Salazar", "UD", "24 Jan 2026")]);
  page("Skye_Nicolson", [row("Win", "Yulihan Luna", "UD", "13 Dec 2025")]);
  const mad = cachedRecord(main, 1, dir)!;
  assert.equal(matchFor(mad, "2026-01-25", "Alexis Salazar")!.strong, false, "a surname alone is weak now");
  assert.equal(matchFor(mad, "2026-01-25", "Luis David Salazar")!.strong, true);
  const m = adviseTwice(main, pair("Israil Madrimov"), mad);
  assert.equal(m.keep, "a");
  assert.match(m.why, /the copy v Luis David Salazar \(UD\) is the one Israil Madrimov's Wikipedia record tells best/);
  assert.match(m.dateNote!, /^Wikipedia dates it 2026-01-24, the kept copy 2026-01-25/);
  const n = adviseTwice(main, pair("Skye Nicolson"), cachedRecord(main, 4, dir));
  assert.equal(n.keep, "a");
  assert.equal(n.why, `the copy v Yuliahn Luna (UD) is spelled nearest to "Yulihan Luna" in Skye Nicolson's Wikipedia record`);
  assert.equal(n.dateNote, null, "the same date: no note");
  assert.equal(draftEntry(pair("Skye Nicolson"), n, "owner, 2026-12-28")!.drop, "b4");
});

test("a kept copy dated otherwise than Wikipedia says so, in the advice and in the drafted reason", () => {
  const { dir, page, main, pair } = world();
  page("Charles_Conwell", [row("Loss", "Jorge Garcia Perez", "SD", "19 Apr 2025")]);
  const adv = adviseTwice(main, pair("Charles Conwell"), cachedRecord(main, 7, dir));
  assert.equal(adv.keep, "b");
  assert.equal(adv.dateNote, "Wikipedia dates it 2025-04-19, the kept copy 2025-04-20: the date stays as held (a drop/keep correction does not change it)");
  assert.match(draftEntry(pair("Charles Conwell"), adv, "owner, 2026-12-28")!.reason, /\. Wikipedia dates it 2025-04-19, the kept copy 2025-04-20: the date stays as held/);
  assert.match(src("scripts/bouts-twice.ts"), /adv\.dateNote/);
});

test("a record that stops before the fights cannot tell; one that reaches them and has neither makes both doubtful", () => {
  const { dir, page, main, pair } = world();
  page("Jerry_Forrest", [row("Loss", "Gerald Washington", "TKO", "9 Aug 2013"), row("Loss", "Jermaine Franklin", "SD", "12 Jul 2019")]);
  let rec = cachedRecord(main, 10, dir)!;
  assert.equal(recordReaches(rec, "2023-06-02"), false);
  main.exec("INSERT INTO weigh_ins VALUES (7,10,240)");
  let adv = adviseTwice(main, pair("Jerry Forrest"), rec);
  assert.deepEqual(adv.wiki, { a: "not in the record, which runs 2013-2019", b: "not in the record, which runs 2013-2019" });
  assert.equal(adv.keep, "a", "the record cannot tell, so the held details decide");
  main.exec("DELETE FROM weigh_ins");
  assert.match(adviseTwice(main, pair("Jerry Forrest"), rec).why, /^Jerry Forrest's Wikipedia record runs 2013-2019, so it cannot tell, and neither copy holds more: decide from the fighter's record/);
  page("Jerry_Forrest", [row("Loss", "Gerald Washington", "TKO", "9 Aug 2013"), row("Loss", "Jared Anderson", "TKO", "10 Dec 2022"), row("Win", "Someone", "UD", "1 Mar 2024")]);
  rec = cachedRecord(main, 10, dir)!;
  main.exec("INSERT INTO weigh_ins VALUES (7,10,240)");
  adv = adviseTwice(main, pair("Jerry Forrest"), rec);
  assert.equal(adv.keep, null, "both doubtful: no copy is suggested, details or not");
  assert.match(adv.why, /^neither fight is in Jerry Forrest's Wikipedia record, which reaches that date: both are doubtful/);
  // the disputed report: a fight past the record's reach is not counted as missing
  main.exec("UPDATE boxers SET vendor_losses = 0, record_disputed = 1 WHERE id = 10");
  page("Jerry_Forrest", [row("Loss", "Gerald Washington", "TKO", "9 Aug 2013")]);
  const t = disputedTotals(main, null, { wikiDir: dir }).find((x) => x.name === "Jerry Forrest")!;
  assert.deepEqual(t.suspects[0].fights.map((f) => f.wiki), ["the record does not reach this date", "the record does not reach this date"]);
  assert.doesNotMatch(t.settle, /not in Jerry Forrest's Wikipedia record/);
});

test("newly disputed: the moment the mark goes on is noted, forgotten when it comes off, listed with --since and counted in the morning report", () => {
  const { main } = world();
  main.exec("UPDATE boxers SET record_disputed = 1 WHERE id IN (7, 10)");
  const at = (id: number) => (main.prepare("SELECT marked_at FROM disputed_marks WHERE boxer_id = ?").get(id) as { marked_at: string } | undefined)?.marked_at ?? null;
  assert.match(at(7)!, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  main.exec("UPDATE disputed_marks SET marked_at = '2026-12-01T00:00:00Z' WHERE boxer_id = 10");
  main.exec("UPDATE boxers SET record_disputed = 1 WHERE id = 10"); // already marked: the date stays
  assert.equal(at(10), "2026-12-01T00:00:00Z");
  const today = new Date().toISOString().slice(0, 10);
  const list = disputedTotals(main, null, { markedSince: today });
  assert.deepEqual(list.map((x) => x.name), ["Charles Conwell"]);
  assert.equal(list[0].markedAt, at(7));
  const lines: string[] = [];
  printDisputedTotals(list, (s) => lines.push(s), { markedSince: today });
  assert.match(lines.join("\n"), new RegExp(`^Marked disputed since ${today}`));
  assert.match(lines.join("\n"), /Charles Conwell {2}\/boxers\/charles-conwell {2}holds up 0 waiting fight\(s\) {2}\(marked \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\)/, "shown though it holds nothing up");
  const status = { version: 1, started: `${today}T00:00:00Z`, finished: `${today}T00:10:00Z`, result: "ok", exitCode: 0, exitMeaning: "", next: null, steps: [] } as unknown as NightlyStatus;
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "r280-r-")), "real.db");
  assert.match(nightlyReport({ main, acc: null, status, dbFile }).join("\n"), new RegExp(`1 fighter newly marked disputed since the night began: npm run updates:gap -- --disputed --since ${today}`));
  main.exec("UPDATE boxers SET record_disputed = 0 WHERE id = 7");
  assert.equal(at(7), null, "the mark came off: forgotten");
  main.exec("UPDATE boxers SET record_disputed = 1 WHERE id = 7; DELETE FROM boxers WHERE id = 7");
  assert.equal(at(7), null, "the profile went: forgotten");
  assert.match(nightlyReport({ main, acc: null, status, dbFile }).join("\n"), /No fighter newly marked disputed since the night began\./);
  assert.match(src("lib/db.ts"), /\$\{DISPUTED_MARKS_SCHEMA\}/);
  assert.match(src("scripts/updates-gap.ts"), /--since takes a date/);
});

test("corrections:status: applied, pending, waiting, nothing to do and notes, for both files", () => {
  const { main } = world();
  main.exec("INSERT INTO boxers (id, external_id, slug, name, country) VALUES (20,'P','p','Pat',NULL),(21,'Q','q','Quinn','Mexico'),(22,'split:pat-old','pat-2','Pat',NULL)");
  const d = "owner, 2026-12-28";
  const st = correctionsStatus(main, {
    fights: [{ drop: "gone", keep: "b6", reason: "r", decided: d }, { drop: "b5", keep: "b6", reason: "r", decided: d }, { drop: "b7", keep: "nowhere", reason: "r", decided: d }, { drop: "x", keep: "y", reason: "r", decided: d }],
    fighters: [{ merge: "OLD", into: "P", reason: "r", decided: d }, { different: ["P", "Q"], reason: "r", decided: d }, { country: "Q", to: "Mexico", source: "https://x", reason: "r", decided: d },
      { country: "P", to: "Peru", source: "https://x", reason: "r", decided: d }, { split: "CON", bouts: ["b5"], name: "Charles Conwell", newId: "split:c", reason: "r", decided: d },
      { split: "P", bouts: ["b1"], name: "Pat", newId: "split:pat-old", reason: "r", decided: d }] });
  assert.deepEqual(st.map((x) => [x.kind, x.state]), [["drop", "applied"], ["drop", "pending"], ["drop", "waiting"], ["drop", "nothing to do"], ["merge", "applied"], ["different", "note"],
    ["country", "applied"], ["country", "pending"], ["split", "pending"], ["split", "applied"]]);
  const lines: string[] = [];
  printCorrectionsStatus(st, (s) => lines.push(s));
  assert.equal(lines[0], "10 committed correction(s): 4 applied, 3 pending, 1 waiting, 1 with nothing to do, 1 note(s).");
  assert.match(lines.join("\n"), /pending {7}fights\.json {2}drop b5, keep b6: both copies are held \(\/bouts\/5 goes, \/bouts\/6 stays\)/);
  assert.match(lines.join("\n"), /npm run fight-corrections/);
  const pkg = JSON.parse(src("package.json")) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts["corrections:status"], "tsx scripts/corrections-status.ts");
  assert.match(src("scripts/corrections-status.ts"), /readOnly: true/);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applyFighterCorrections, fighterCorrectionProblems, type FighterCorrection } from "../lib/fighter-merge";
import { adviseTwice, draftEntry, heldTwice } from "../lib/bouts-twice";
import { cachedRecord, matchFor, wikiSays } from "../lib/wiki-record";
import { disputedTotals } from "../lib/watch/disputed-totals";
import { nightlyReport } from "../lib/nightly-report";
import type { NightlyStatus } from "../lib/nightly-status";

/** Round 279: drafted fight corrections (option 1), the split correction (2), Wikipedia's word in the disputed report (3) and in bouts:twice (4), the morning report's count (5). */

const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
const table = (rows: string[]) => `==Professional boxing record==
{| class="wikitable"
! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes
${rows.map((r) => `|-\n${r}`).join("\n")}
|}`;

function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r279-"));
  const page = (name: string, rows: string[]) => fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ page: name, revision: "1", wikitext: table(rows) }));
  const main = new DatabaseSync(":memory:");
  main.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, sex TEXT, birth_year INT, wikipedia_title TEXT, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, date TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, winner_id INT, method TEXT, end_round INT, rounds INT, status TEXT);
    CREATE TABLE weigh_ins (bout_id INT, boxer_id INT, official_lb REAL, UNIQUE (bout_id, boxer_id));
    INSERT INTO boxers VALUES (1,'CON','charles-conwell','Charles Conwell','M',1997,NULL,22,1,0,1),(2,'JG','jorge-garcia','Jorge Garcia','M',NULL,NULL,NULL,NULL,NULL,0),(3,'JGP','jorge-garcia-perez','Jorge Garcia Perez','M',1997,NULL,33,4,0,0),
      (4,'DON','larry-donald','Larry Donald','M',1988,NULL,8,0,0,1),(5,'BOW','riddick-bowe','Riddick Bowe','M',1967,NULL,43,1,0,0),(6,'TT','tammara-thibeault','Tammara Thibeault','F',1996,NULL,5,0,0,1),(7,'ZB','ziyi-bao','Ziyi Bao','F',NULL,NULL,4,1,0,0),
      (8,'LD2','larry-donald-2','Larry Donald','M',1999,NULL,1,0,0,0);
    INSERT INTO events VALUES (1,'e1','2025-04-19',NULL),(2,'e2','2025-04-20',NULL),(3,'e3','1994-12-03',NULL),(4,'e4','2026-06-21',NULL),(5,'e5','2015-01-01',NULL);
    INSERT INTO bouts VALUES (1,'bda-b-1',1,1,2,2,'UD',10,10,NULL),(2,'bda-b-2',2,1,3,3,'SD',10,10,NULL),(3,'bda-b-3',3,4,5,5,'UD',10,10,NULL),(4,'bda-b-4',4,6,7,7,'DQ',3,6,NULL),(5,'bda-b-5',5,4,7,4,'KO',1,4,NULL);
    INSERT INTO weigh_ins VALUES (3,4,240),(3,5,244);`);
  return { dir, page, main };
}

test("the split correction: the named fights move to a namesake's own profile, again after a load writes them back; checked entries", () => {
  const { main } = world();
  const c: FighterCorrection = { split: "DON", bouts: ["bda-b-3"], name: "Larry Donald", newId: "split:larry-donald-heavyweight", reason: "The 1994 Bowe fight belongs to the heavyweight Larry Donald, not this young fighter.", decided: "owner, 2026-12-27" };
  assert.deepEqual(fighterCorrectionProblems(c), []);
  assert.deepEqual(fighterCorrectionProblems({ ...c, newId: "larry" }), ["split needs a fighter id, bouts (bout ids), and either name and newId (split:...) or splitInto (an existing fighter id)"]);
  const r = applyFighterCorrections(main, [c], null);
  assert.deepEqual(r.split, ["Larry Donald (DON): 1 fight(s) moved to Larry Donald (split:larry-donald-heavyweight)"]);
  const to = main.prepare("SELECT id, slug, name, sex, birth_year FROM boxers WHERE external_id = 'split:larry-donald-heavyweight'").get() as { id: number; slug: string; name: string; sex: string; birth_year: number | null };
  assert.deepEqual({ ...to }, { id: to.id, slug: "larry-donald-3", name: "Larry Donald", sex: "M", birth_year: null }, "a free page address; nothing but the name is known of the namesake");
  assert.deepEqual({ ...(main.prepare("SELECT red_id, blue_id, winner_id FROM bouts WHERE id = 3").get() as object) }, { red_id: to.id, blue_id: 5, winner_id: 5 });
  assert.deepEqual(main.prepare("SELECT boxer_id FROM weigh_ins WHERE bout_id = 3 ORDER BY boxer_id").all().map((x) => (x as { boxer_id: number }).boxer_id), [5, to.id]);
  assert.equal((main.prepare("SELECT red_id FROM bouts WHERE id = 5").get() as { red_id: number }).red_id, 4, "a fight not named stays");
  assert.equal(applyFighterCorrections(main, [c], null).split, undefined, "nothing the second time");
  main.exec("UPDATE bouts SET red_id = 4 WHERE id = 3"); // the vendor writes it back
  assert.deepEqual(applyFighterCorrections(main, [c], null).split, ["Larry Donald (DON): 1 fight(s) moved to Larry Donald (split:larry-donald-heavyweight)"]);
  assert.equal((main.prepare("SELECT COUNT(*) n FROM boxers WHERE name = 'Larry Donald'").get() as { n: number }).n, 3, "the namesake's profile is made once");
  assert.match(src("lib/ingest.ts"), /\.\.\.\(r\.split \?\? \[\]\)/);
  assert.match(src("scripts/duplicate-fights.ts"), /split: \$\{x\}/);
});

test("bouts:twice: Wikipedia's word on each copy picks the one to keep, and the drafted entry drops the other", () => {
  const { dir, page, main } = world();
  page("Charles_Conwell", ["| 1 || Loss || 22–1 || align=left|[[Jorge Garcia Perez]] || SD || 10 || 20 Apr 2025 || align=left|Somewhere ||"]);
  const pair = heldTwice(main).find((p) => p.fighter === "Charles Conwell")!;
  const rec = cachedRecord(main, 1, dir)!;
  assert.equal(rec.page, "Charles_Conwell");
  assert.equal(matchFor(rec, "2025-04-19", "Jorge Garcia")!.strong, false, "a name that only shares a word is a weak match");
  assert.equal(wikiSays(rec, "2025-04-20", "Jorge Garcia Perez"), "Wikipedia (Charles_Conwell): loss v Jorge Garcia Perez, SD, 2025-04-20");
  const adv = adviseTwice(main, pair, rec);
  assert.equal(adv.keep, "b");
  assert.deepEqual(adv.wiki, { a: "loss v Jorge Garcia Perez, SD, 2025-04-20", b: "loss v Jorge Garcia Perez, SD, 2025-04-20" });
  const d = draftEntry(pair, adv, "owner, 2026-12-27")!;
  assert.deepEqual([d.drop, d.keep, d.decided], ["bda-b-1", "bda-b-2", "owner, 2026-12-27"]);
  assert.match(d.reason, /^Charles Conwell's loss is held twice: v Jorge Garcia UD 2025-04-19 and v Jorge Garcia Perez SD 2025-04-20 \(two opponent profiles\)\. Kept: the copy v Jorge Garcia Perez \(SD\)/);
  // without a cached page: the copy with more held around it, or nothing
  const none = adviseTwice(main, pair, null);
  assert.deepEqual([none.keep, draftEntry(pair, none, "x")], [null, null]);
  main.exec("INSERT INTO weigh_ins VALUES (1,1,160)");
  assert.equal(adviseTwice(main, pair, null).keep, "a");
  assert.match(src("scripts/bouts-twice.ts"), /--draft/);
  assert.match(src("scripts/bouts-twice.ts"), /readOnly: true/);
});

test("the disputed report: what the fighter's Wikipedia record says of each held fight of the result that is too many", () => {
  const { dir, page, main } = world();
  page("Tammara_Thibeault", ["| 1 || Loss || 5–1 || align=left|[[Ziyi Bao]] || DQ || 3 (6) || 21 Jun 2026 || align=left|Somewhere ||"]);
  let t = disputedTotals(main, null, { wikiDir: dir }).find((x) => x.name === "Tammara Thibeault")!;
  assert.equal(t.wikiPage, "Tammara_Thibeault");
  assert.equal(t.suspects[0].fights[0].wiki, "in the record: loss v Ziyi Bao, DQ");
  assert.match(t.settle, /^Tammara Thibeault's Wikipedia record has this fight too: the vendor's total is likely older than it/);
  // round 280: the record must reach the fight's date to say it is missing, so it holds a fight after June too
  page("Tammara_Thibeault", ["| 1 || Win || 5–0 || align=left|[[Someone Else]] || UD || 6 || 1 Jan 2026 || align=left|Somewhere ||", "| 2 || Win || 6–0 || align=left|[[Another One]] || UD || 6 || 1 Sep 2026 || align=left|Somewhere ||"]);
  t = disputedTotals(main, null, { wikiDir: dir }).find((x) => x.name === "Tammara Thibeault")!;
  assert.equal(t.suspects[0].fights[0].wiki, "not in the record");
  assert.match(t.settle, /^one of these fights is not in Tammara Thibeault's Wikipedia record/);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "r279-none-"));
  t = disputedTotals(main, null, { wikiDir: empty }).find((x) => x.name === "Tammara Thibeault")!;
  assert.equal(t.wikiPage, null);
  assert.equal(t.suspects[0].fights[0].wiki, undefined);
  assert.match(t.settle, /compare the fighter's page with their Wikipedia record/);
  assert.match(disputedTotals(main, null, { wikiDir: empty }).find((x) => x.name === "Larry Donald")!.settle, /a split correction moving them to a profile of their own/);
});

test("the morning report counts the fights that look held twice", () => {
  const { main } = world();
  const status = { version: 1, started: "2027-01-04T03:30:00Z", finished: "2027-01-04T03:55:00Z", result: "ok", exitCode: 0, exitMeaning: "", next: null,
    steps: [{ name: "backup", exitCode: 0, ok: true, seconds: 20, meaning: "", message: "backed up" }] } as unknown as NightlyStatus;
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "r279-r-")), "real.db");
  assert.match(nightlyReport({ main, acc: null, status, dbFile }).join("\n"), /1 pair of held fights look like the same fight twice: npm run bouts:twice lists them/);
  main.exec("DELETE FROM bouts WHERE id = 1");
  assert.match(nightlyReport({ main, acc: null, status, dbFile }).join("\n"), /No held fight looks like the same fight twice\./);
});

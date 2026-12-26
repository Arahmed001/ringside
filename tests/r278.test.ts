import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { twoPeopleCheck } from "../lib/watch/gap-fill";
import { gapReport, noTotalIds } from "../lib/watch/gap-report";
import { noTotalFighters } from "../lib/watch/no-total";
import { disputedTotals } from "../lib/watch/disputed-totals";
import { heldTwice, namesShareWord, twiceLine } from "../lib/bouts-twice";

/** Round 278: an unknown total is not short (option 1), the no-total line agrees with the report (2), the same fight under two profiles (3), two people behind a dispute (4), bouts:twice (5). */

const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

function world() {
  const main = new DatabaseSync(":memory:");
  main.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, birth_year INT, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, date TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INT, red_id INT, blue_id INT, winner_id INT, method TEXT, end_round INT, rounds INT, status TEXT);
    INSERT INTO boxers VALUES (1,'HOL','larry-holmes','Larry Holmes',1949,NULL,NULL,NULL,0),(2,'WEA','mike-weaver','Mike Weaver',1952,41,18,1,0),
      (3,'CON','charles-conwell','Charles Conwell',1997,22,1,0,1),(4,'JG','jorge-garcia','Jorge Garcia',NULL,NULL,NULL,NULL,0),(5,'JGP','jorge-garcia-perez','Jorge Garcia Perez',1997,33,4,0,0),
      (6,'OG','omar-gonzalez','Omar Gonzalez',NULL,1,0,0,1),(7,'OPP','opp','Opp',1980,30,30,0,0),(8,'DON','larry-donald','Larry Donald',1999,8,0,0,1),(9,'BOW','riddick-bowe','Riddick Bowe',1967,43,1,0,0),
      (10,'SHORT','shorty','Shorty',1950,3,0,0,0),(11,'X','x','Ann Able',1990,10,0,0,0),(12,'Y','y','Bea Best',1990,0,10,0,0),(13,'NT','nt','No Total',1990,NULL,NULL,NULL,0);
    INSERT INTO events VALUES (1,'bda-e-1','2025-04-19',NULL),(2,'bda-e-2','2025-04-20',NULL),(3,'bda-e-3','1991-07-31',NULL),(4,'bda-e-4','2025-06-01',NULL),(5,'bda-e-5','1994-12-03',NULL),(6,'bda-e-6','2020-01-01',NULL),(7,'bda-e-7','2020-01-03',NULL);
    INSERT INTO bouts VALUES (1,1,3,4,4,'UD',10,10,NULL),(2,2,3,5,5,'SD',10,10,NULL),(3,3,6,7,7,'TKO',3,10,NULL),(4,4,6,7,6,'UD',4,4,NULL),(5,5,8,9,9,'UD',10,10,NULL),
      (6,6,11,12,11,'UD',6,6,NULL),(7,7,11,12,11,'UD',6,6,NULL);`);
  const acc = new DatabaseSync(":memory:");
  acc.exec("CREATE TABLE proposals (id INTEGER PRIMARY KEY, source TEXT, kind TEXT, target_key TEXT, label TEXT, old_json TEXT, new_json TEXT, status TEXT, evidence_json TEXT, first_seen TEXT, last_seen TEXT, checked_note TEXT, checked_at TEXT)");
  const ins = acc.prepare("INSERT INTO proposals (id, source, kind, target_key, label, status, evidence_json, first_seen) VALUES (?, 'wikipedia:history', 'fight_added', ?, ?, 'pending', ?, '2026-12-20')");
  const fight = (id: number, red: string, blue: string, winner: string | null, date: string, extra: Record<string, unknown> = {}) =>
    ins.run(id, `fight|${red}|${blue}|${date}`, `${red} v ${blue} ${date}`, JSON.stringify({ corroboration: "one fighter's article", ...extra, apply: { newCard: { date }, redExternalId: red, blueExternalId: blue, winnerExternalId: winner, method: "UD" } }));
  return { main, acc, fight };
}
const ap = (red: string, blue: string, date: string) => ({ redExternalId: red, blueExternalId: blue, winnerExternalId: red, method: "UD", newCard: { date } });

test("an unknown official total is not a short record: Larry Holmes at 51 is not flagged; a known short one past 50 still is", () => {
  const { main, acc } = world();
  const two = twoPeopleCheck(main, acc);
  assert.equal(two(1, ap("HOL", "WEA", "2000-11-17")), null);
  assert.equal(two(2, ap("SHORT", "WEA", "2005-01-01")), "Shorty would be 55 by their birth year (1950)");
});

test("the no-total line counts the rows the report leaves out for a missing total, not the disputed groups", () => {
  const { main, acc, fight } = world();
  fight(1, "X", "NT", "X", "2019-01-01");
  fight(2, "Y", "NT", "NT", "2019-02-01", { corroboration: "the two fighters' articles disagree", disputed: { toldBy: "Y" } });
  const rep = gapReport(main, acc, { samples: 0 });
  assert.deepEqual(noTotalIds(rep), [1]);
  assert.deepEqual(noTotalFighters(main, acc, null, noTotalIds(rep)), { rows: 1, fighters: 1, askedByVendorNight: [], since: null });
  assert.equal(noTotalFighters(main, acc, null).rows, 2, "without the report's rows it counts every waiting fight, as before");
  assert.match(src("scripts/updates-gap.ts"), /noTotalIds\(rep\)/);
  assert.match(src("lib/nightly-report.ts"), /noTotalIds\(gapReport/);
});

test("the same fight twice: three days, the same outcome, opponents whose names share a word; not a different outcome or unrelated names", () => {
  assert.equal(namesShareWord("Jorge Garcia", "Jorge García Pérez"), true);
  assert.equal(namesShareWord("Ann Able", "Bea Best"), false);
  assert.equal(namesShareWord("Al Li", "Al Li Ng"), false, "words under four letters do not count");
  const { main } = world();
  const pairs = heldTwice(main);
  assert.deepEqual(pairs.map((p) => [p.fighter, p.outcome, p.a.bout, p.b.bout, p.sameOpponent]), [["Charles Conwell", "loss", 1, 2, false], ["Ann Able", "win", 6, 7, true]]);
  assert.match(twiceLine(pairs.find((p) => p.fighter === "Charles Conwell")!), /Charles Conwell: loss v Jorge Garcia UD 2025-04-19 \(\/bouts\/1\) and loss v Jorge Garcia Perez SD 2025-04-20 \(\/bouts\/2\) \(two opponent profiles\)/);
  main.exec("INSERT INTO events VALUES (8,'bda-e-8','2025-04-21',NULL); INSERT INTO bouts VALUES (8,8,3,5,3,'UD',10,10,NULL)");
  assert.ok(!heldTwice(main).some((p) => p.a.bout === 8 || p.b.bout === 8), "a win beside two losses is not a copy of them");
  const c = disputedTotals(main, null).find((x) => x.name === "Charles Conwell")!;
  assert.deepEqual(c.twice, [{ opponent: "Jorge Garcia / Jorge Garcia Perez", dates: ["2025-04-19", "2025-04-20"], bouts: [1, 2] }]);
  assert.match(c.settle, /one held fight looks like the same fight twice/);
});

test("two people behind a dispute: a short official career beside held fights ten years apart, or a held fight before 16", () => {
  const { main } = world();
  const list = disputedTotals(main, null);
  const omar = list.find((x) => x.name === "Omar Gonzalez")!, larry = list.find((x) => x.name === "Larry Donald")!;
  assert.equal(omar.twoPeople, "an official career of 1 fight, but held fights from 1991 to 2025");
  assert.match(omar.settle, /^possibly two people on one profile/);
  assert.equal(larry.twoPeople, "a held fight in 1994, when they would be -5 by their birth year (1999)");
  assert.equal(list.find((x) => x.name === "Charles Conwell")!.twoPeople, null);
  // a vendor total that looks out of date: more than two fights fewer than held, all recent, no birth year
  main.exec(`INSERT INTO boxers VALUES (20,'K','kip','Kip',NULL,0,1,0,1); INSERT INTO events VALUES (20,'bda-e-20','2025-08-01',NULL),(21,'bda-e-21','2025-10-01',NULL),(22,'bda-e-22','2026-02-01',NULL),(23,'bda-e-23','2026-05-01',NULL);
    INSERT INTO bouts VALUES (20,20,20,7,7,'UD',4,4,NULL),(21,21,20,7,7,'UD',4,4,NULL),(22,22,20,7,7,'UD',4,4,NULL),(23,23,20,7,7,'UD',4,4,NULL)`);
  const kip = disputedTotals(main, null).find((x) => x.name === "Kip")!;
  assert.equal(kip.twoPeople, null);
  assert.match(kip.settle, /^the site holds 3 more fights than the vendor's whole total: the vendor's total looks out of date/);
});

test("bouts:twice is a read-only command over the whole site", () => {
  const pkg = JSON.parse(src("package.json")) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts["bouts:twice"], "tsx scripts/bouts-twice.ts");
  assert.match(src("scripts/bouts-twice.ts"), /readOnly: true/);
});

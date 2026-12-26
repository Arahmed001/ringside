import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gapFill, twoPeopleCheck } from "../lib/watch/gap-fill";
import { disputedTotals, printDisputedTotals } from "../lib/watch/disputed-totals";
import { noTotalFighters, noTotalLine } from "../lib/watch/no-total";
import { fileFindings, type Probe } from "../lib/doctor";
import type { PublicNightly } from "../lib/nightly-status";

/** Round 277: veterans past 50 not flagged (option 1), two people shown first (2), an honest stale warning (3), disputed totals (4), the vendor night's reach (5). */

const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

function world() {
  const main = new DatabaseSync(":memory:");
  main.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, birth_year INT, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, date TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INT, red_id INT, blue_id INT, winner_id INT, method TEXT, end_round INT, rounds INT, status TEXT);
    INSERT INTO boxers VALUES (1,'A','arslan','Arslan',1970,47,8,0,0),(2,'B','opp','Opp',1990,10,20,0,0),(3,'S','smith','Sam Smith',1980,NULL,NULL,NULL,0),(4,'H','host','Host',NULL,50,8,2,0),
      (5,'P','pulev','Pulev',1981,32,1,0,1),(6,'Q','q','Quinn',1985,20,10,0,0),(7,'R','r','Roe',1985,20,10,0,0),(8,'N','nototal','No Total',1995,NULL,NULL,NULL,0),(9,'M','m','Mo',1995,NULL,NULL,NULL,0),(10,'K','k','Kip',1995,0,1,0,1);
    INSERT INTO events VALUES (1,'bda-e-1','2026-04-18',NULL),(2,'bda-e-2','2014-11-15',NULL),(3,'bda-e-3','2007-04-14',NULL),(4,'bda-e-4','2026-12-10',NULL),(5,'wikipedia:event:x','2026-12-11',NULL),(6,'bda-e-6','2007-04-16',NULL);
    INSERT INTO bouts VALUES (1,1,3,2,3,'UD',8,8,NULL),(2,2,5,6,6,'KO',5,12,NULL),(3,3,5,7,7,'UD',4,4,NULL),(4,6,5,7,7,'UD',4,4,NULL),(5,4,8,2,2,'UD',6,6,NULL),(6,5,9,2,2,'UD',6,6,NULL),
      (7,1,10,2,2,'UD',4,4,NULL),(8,2,10,6,6,'UD',4,4,NULL),(9,3,10,7,7,'UD',4,4,NULL),(10,4,10,6,6,'UD',4,4,NULL);`);
  const acc = new DatabaseSync(":memory:");
  acc.exec("CREATE TABLE proposals (id INTEGER PRIMARY KEY, source TEXT, kind TEXT, target_key TEXT, label TEXT, old_json TEXT, new_json TEXT, status TEXT, evidence_json TEXT, first_seen TEXT, last_seen TEXT, checked_note TEXT, checked_at TEXT)");
  const ins = acc.prepare("INSERT INTO proposals (id, source, kind, target_key, label, status, evidence_json, first_seen) VALUES (?, 'wikipedia:history', 'fight_added', ?, ?, 'pending', ?, '2026-12-20')");
  const fight = (id: number, red: string, blue: string, winner: string | null, date: string) =>
    ins.run(id, `fight|${red}|${blue}|${date}`, `${red} v ${blue} ${date}`, JSON.stringify({ corroboration: "one fighter's article", apply: { newCard: { date }, redExternalId: red, blueExternalId: blue, winnerExternalId: winner, method: "UD" } }));
  return { main, acc, fight };
}

test("a veteran past 50 is not flagged as two people; a short record past 50 still is, and under 16 always", () => {
  const { main, acc } = world();
  main.exec("INSERT INTO boxers VALUES (20,'Y','y','Young Short',1950,3,0,0,0)");
  const two = twoPeopleCheck(main, acc);
  const ap = (red: string, blue: string, date: string) => ({ redExternalId: red, blueExternalId: blue, winnerExternalId: red, method: "UD", newCard: { date } });
  assert.equal(two(1, ap("A", "B", "2024-10-12")), null, "Arslan, 54, with 55 official fights, really fought then");
  assert.equal(two(2, ap("Y", "B", "2005-01-01")), "Young Short would be 55 by their birth year (1950)");
  assert.equal(two(3, ap("A", "B", "1984-01-01")), "Arslan would be 14 by their birth year (1970)");
});

test("a profile two people may share says so before 'no official total'", () => {
  const { main, acc, fight } = world();
  fight(1, "H", "S", "H", "1987-03-07"); // Sam Smith: no total at all, held in 2026
  const why: [number, string, string | undefined][] = [];
  gapFill(main, acc, "wikipedia:history", "fight_added", "fight.one_article", (id, reason, who) => why.push([id, reason, who]));
  // round 278: without an official total the ten-year gap says nothing (unknown is not short), so Sam Smith is given a birth year that rules 1987 out
  assert.deepEqual(why, [[1, "possibly two different people on one profile", "Sam Smith would be 7 by their birth year (1980)"]]);
});

test("the doctor's stale-data warning names a used-up allowance instead of a stopped job", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r277-"));
  const night = (cause?: string): PublicNightly => ({ result: "ok", startedAt: "2026-12-26T03:34:27Z", finishedAt: "2026-12-26T03:42:37Z", exitCode: 0, steps: { backup: 0, update: null, offsite: null }, next: null, ...(cause ? { cause, allowanceResetsAt: "2027-01-03T13:03Z" } : {}) } as unknown as PublicNightly);
  const probe = (n: PublicNightly | null): Probe => ({ dir: () => ({ exists: true, writable: true }), file: () => true, freeBytes: () => null, newestBackup: () => new Date("2026-12-26T03:34:00Z"), nightly: () => n,
    db: (p: string) => (p.endsWith("accounts.db") ? { exists: false } : { exists: true, quickCheck: "ok", tables: ["boxers", "bouts", "events"], rows: { boxers: 10, bouts: 20 }, lastUpdate: { at: "2026-12-19T03:33:45Z", provider: "boxing-data-api" } }) as unknown as ReturnType<Probe["db"]> });
  const stale = (n: PublicNightly | null) => fileFindings({ DATABASE_PATH: path.join(dir, "real.db"), BOXING_API_KEY: "k", BOXING_PROVIDER: "licensed" }, probe(n), { production: true, now: new Date("2026-12-27T10:00:00Z") }).find((x) => x.id === "stale-data");
  const a = stale(night("vendor-allowance"));
  assert.equal(a?.level, "warn");
  assert.match(a!.message, /the nightly job runs, but the vendor's request allowance is used up until 2027-01-03 13:03 UTC/);
  assert.match(a!.fix ?? "", /Nothing to run/);
  assert.match(stale(night())!.message, /the daily update is probably not running/);
  assert.match(stale(null)!.message, /the daily update is probably not running/);
});

test("disputed totals: most waiting fights first, the excess, the held fights of that result, the same fight twice, a mark left from before", () => {
  const { main, acc, fight } = world();
  fight(1, "P", "B", "P", "2019-01-01"); fight(2, "P", "B", "P", "2018-01-01"); fight(3, "K", "B", "K", "2020-01-01");
  main.exec("INSERT INTO boxers VALUES (30,'T','t','Stale Mark',1980,10,1,0,1)");
  const list = disputedTotals(main, acc, { since: "2026-11-26" });
  assert.deepEqual(list.map((x) => [x.name, x.waiting]), [["Pulev", 2], ["Kip", 1], ["Stale Mark", 0]]);
  const p = list[0];
  assert.deepEqual([p.official, p.held, p.over], [{ w: 32, l: 1, d: 0 }, { w: 0, l: 3, d: 0 }, { w: 0, l: 2, d: 0 }]);
  assert.deepEqual(p.twice.map((t) => [t.opponent, t.dates]), [["Roe", ["2007-04-14", "2007-04-16"]]]);
  assert.deepEqual(p.suspects[0].fights.map((f) => f.date), ["2014-11-15", "2007-04-16", "2007-04-14"]);
  assert.match(p.settle, /one held fight looks like the same fight twice/);
  // round 278: Kip, born 1995, has a held fight from 2007, so two people on one profile is the likelier cause (the out-of-date case: tests/r278.test.ts)
  assert.match(list[1].settle, /^possibly two people on one profile \(a held fight in 2007, when they would be 12/);
  assert.equal(list[2].stale, true);
  assert.match(list[2].settle, /no longer come to more than the official total/);
  const lines: string[] = [];
  printDisputedTotals(list, (s) => lines.push(s));
  const text = lines.join("\n");
  assert.match(text, /3 fighter\(s\) with a disputed official total; 2 of them hold up 3 waiting fight\(s\)/);
  assert.match(text, /official 32-1-0, held fights add up to 0-3-0 \(2 losses too many\)/);
  assert.match(text, /same fight twice\? v Roe, 2007-04-14 and 2007-04-16/);
  assert.doesNotMatch(text, /Stale Mark/, "without --all only those holding fights up");
  assert.match(src("scripts/updates-gap.ts"), /--disputed/);
});

test("the fighters without a total, and which the vendor night asks about (on a vendor card since its start date)", () => {
  const { main, acc, fight } = world();
  fight(1, "N", "B", "N", "2019-01-01"); // No Total: on a vendor card on 2026-12-10
  fight(2, "M", "B", "M", "2019-02-01"); // Mo: only on a Wikipedia card in the window
  fight(3, "M", "B", "M", "2019-03-01");
  const n = noTotalFighters(main, acc, "2026-11-26");
  assert.deepEqual(n, { rows: 3, fighters: 2, askedByVendorNight: ["No Total"], since: "2026-11-26" });
  assert.equal(noTotalLine(n), "3 waiting fight(s) wait for a total for 2 fighter(s); 1 of them is on a vendor card since 2026-11-26, so the vendor night asks for that total (No Total); the other 1 need a total from somewhere else.");
  assert.match(noTotalLine(noTotalFighters(main, acc, "2026-12-20")), /none of them is on a vendor card since 2026-12-20/);
  assert.match(src("lib/nightly-report.ts"), /noTotalLine\(/);
});

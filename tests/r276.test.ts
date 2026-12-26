import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gapFill, recordRoom, twoPeopleCheck } from "../lib/watch/gap-fill";
import { gapReport, printGapReport } from "../lib/watch/gap-report";
import { refusedPart, shortProposals } from "../lib/nightly";
import { nightlyReport } from "../lib/nightly-report";
import { fileFindings, offsiteState, type Probe } from "../lib/doctor";
import type { NightlyStatus } from "../lib/nightly-status";

/** Round 276: technical draws counted (option 1), two people on one profile (2), the fighters named (3), the morning report tidied (4), backups off the disk (5). */

function queue() {
  const main = new DatabaseSync(":memory:");
  main.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, birth_year INT, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INT, red_id INT, blue_id INT, winner_id INT, method TEXT, end_round INT, rounds INT, status TEXT);
    INSERT INTO boxers VALUES (1,'A','Ann',1990,10,0,2,0),(2,'B','Bea',1991,0,10,2,0),(3,'C','Cy',NULL,NULL,NULL,NULL,0),(4,'S','Sam Smith',NULL,3,0,0,0),(5,'V','Vet',1972,40,15,3,0),(6,'Y','Young',2005,2,0,0,0),(7,'Z','Zed',NULL,1,3,0,0),(8,'H','Host',NULL,50,8,2,0);
    INSERT INTO events VALUES (1,'e1','2026-04-18'),(2,'e2','2013-11-17');
    INSERT INTO bouts VALUES (1,1,4,7,4,'UD',8,8,NULL),(2,2,5,7,5,'UD',10,10,NULL),(3,2,1,2,NULL,'TDRAW',3,10,NULL);`);
  const acc = new DatabaseSync(":memory:");
  acc.exec("CREATE TABLE proposals (id INTEGER PRIMARY KEY, source TEXT, kind TEXT, target_key TEXT, label TEXT, old_json TEXT, new_json TEXT, status TEXT, evidence_json TEXT, first_seen TEXT, last_seen TEXT, checked_note TEXT, checked_at TEXT)");
  const ins = acc.prepare("INSERT INTO proposals (id, source, kind, target_key, label, status, evidence_json, first_seen) VALUES (?, 'wikipedia:history', 'fight_added', ?, ?, 'pending', ?, '2026-12-20')");
  const fight = (id: number, red: string, blue: string, winner: string | null, method: string, date: string) =>
    ins.run(id, `fight|${red}|${blue}|${date}`, `${red} v ${blue} ${date}`, JSON.stringify({ corroboration: "one fighter's article", apply: { newCard: { date }, redExternalId: red, blueExternalId: blue, winnerExternalId: winner, method } }));
  return { main, acc, fight };
}

test("a technical draw counts as a draw: held ones are counted, proposed ones fill a draw gap; a majority or split draw is left with honest words", () => {
  const { main, acc, fight } = queue();
  // Ann and Bea have 2 official draws each; one technical draw is held, so one place is left
  const r = recordRoom(main)("A");
  assert.ok(!("why" in r) && r.d === 1, "the held technical draw is counted");
  fight(1, "A", "B", null, "TDRAW", "2020-05-01");
  fight(2, "A", "B", null, "TDRAW", "2020-06-01");
  fight(3, "A", "B", null, "MD", "2020-07-01");
  const why: [number, string][] = [];
  const rows = gapFill(main, acc, "wikipedia:history", "fight_added", "fight.one_article", (id, reason) => why.push([id, reason]));
  assert.deepEqual(rows.map((x) => [x.id, x.sides.map((s) => s.result)]), [[1, ["d", "d"]]]);
  assert.deepEqual(why, [[2, "a fighter's official draws are all held already"], [3, "a majority or split draw (it would be written with a decision's method)"]]);
});

test("two people on one profile: a short record without a birth year ten years from its other fights, or an age outside 16-50; veterans are not flagged", () => {
  const { main, acc, fight } = queue();
  fight(1, "H", "S", "H", "UD", "1987-03-07");   // Sam Smith: 3 official fights, held in 2026, no birth year -> flagged
  fight(2, "H", "V", "H", "UD", "2000-11-11");   // Vet: 58 official fights, birth year 1972 (28 then), held 2013: patchy holdings, not flagged
  fight(3, "H", "Y", "H", "UD", "1988-01-01");   // Young: born 2005 -> flagged
  fight(4, "A", "B", "A", "UD", "2019-01-01");   // ordinary
  const two = twoPeopleCheck(main, acc);
  const ap = (red: string, blue: string, date: string) => ({ redExternalId: red, blueExternalId: blue, winnerExternalId: red, method: "UD", newCard: { date } });
  assert.equal(two(1, ap("H", "S", "1987-03-07")), "Sam Smith: 39 years from their nearest other fight");
  assert.equal(two(2, ap("H", "V", "2000-11-11")), null);
  assert.equal(two(3, ap("H", "Y", "1988-01-01")), "Young would be -17 by their birth year (2005)");
  assert.equal(two(4, ap("A", "B", "2019-01-01")), null);
  const rep = gapReport(main, acc, { samples: 5, random: () => 0.5 });
  const left = rep[0].left.find((l) => l.reason === "possibly two different people on one profile")!;
  assert.equal(left.count, 2);
  assert.deepEqual(left.samples.map((s) => s.fighter), ["Sam Smith: 39 years from their nearest other fight", "Young would be -17 by their birth year (2005)"]);
  assert.ok(!rep[0].samples.some((s) => s.id === 1 || s.id === 3), "flagged rows stay off the gap button");
});

test("updates:gap names the fighter behind a no-total row and counts the fighters behind most rows", () => {
  const { main, acc, fight } = queue();
  fight(1, "A", "C", "A", "UD", "2019-01-01");
  fight(2, "B", "C", "C", "UD", "2019-02-01");
  fight(3, "A", "C", "A", "UD", "2019-03-01");
  const rep = gapReport(main, acc, { samples: 5, random: () => 0.5 });
  const l = rep[0].left.find((x) => x.reason === "a fighter has no official total")!;
  assert.deepEqual(l.fighters, { distinct: 1, repeated: [{ name: "Cy", rows: 3 }] });
  assert.ok(l.samples.every((s) => s.fighter === "Cy"));
  const lines: string[] = [];
  printGapReport(rep, (s) => lines.push(s), { whyNot: true });
  assert.match(lines.join("\n"), /3 {2}a fighter has no official total \(1 different fighter; more than one row: Cy 3\)/);
});

test("the nightly line: single-fight refusals are normal, a source's proposals in a few words; the morning report drops 'done' and shows the allowance", () => {
  assert.equal(shortProposals("proposals: 542 new, 0 updated, 0 already pending, 0 rejected before and unchanged, 0 no longer true"), "542 new, 0 no longer true");
  const seen = ["not proposed from Ann: the row gives no rounds", "not proposed from Bea: two cards that night", "proposals: 12 new, 1 updated, 3 already pending, 0 rejected before and unchanged, 2 no longer true"];
  assert.equal(refusedPart("history", seen), "12 new, 1 updated, 2 no longer true; 2 single fights not proposed (normal; the reasons are in the log)");
  assert.match(refusedPart("champions", seen), /^a list was refused \(12 new/);
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "r276-")), "real.db");
  const { main, acc } = queue();
  const status = { version: 1, started: "2026-12-26T03:34:27Z", finished: "2026-12-26T03:42:37Z", result: "ok", exitCode: 0, exitMeaning: "done", next: null,
    steps: [{ name: "backup", exitCode: 0, ok: true, seconds: 3, meaning: "", message: "2026-12-26T03-34-27Z verified (ringside, accounts)" },
      { name: "update", exitCode: null, ok: true, skipped: true, seconds: 0, meaning: "", message: "not asked", allowance: { remaining: 0, limit: 10000, resetsAt: "2027-01-03T13:03Z", at: "2026-12-19T03:40:00Z" } },
      { name: "offsite", exitCode: null, ok: true, skipped: true, seconds: 0, meaning: "", message: "NIGHTLY_OFFSITE_CMD is not set: the backup stays on this volume only" }] } as unknown as NightlyStatus;
  const text = nightlyReport({ main, acc, status, dbFile }).join("\n");
  assert.match(text, /^The night of 2026-12-26 03:34 UTC: ok, finished 2026-12-26 03:42 UTC\.$/m);
  assert.doesNotMatch(text, /UTC\. done/);
  assert.match(text, /Allowance last seen 2026-12-19 03:40 UTC: 0 of 10000 requests left; it resets 2027-01-03 13:03 UTC/);
  assert.match(text, /Made and verified: 2026-12-26T03-34-27Z verified/);
  assert.match(text, /It stays on this disk only: if the volume is lost, the backups go with it/);
});

test("the doctor says plainly when the nightly backups stay on this disk only, and points at the off-host copy already built", () => {
  assert.equal(offsiteState({}), "off");
  assert.equal(offsiteState({ OFFSITE_S3_BUCKET: "b" }), "settings-only");
  assert.equal(offsiteState({ NIGHTLY_OFFSITE_CMD: "cd /app && node --import tsx scripts/offsite-backup.ts upload" }), "on");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r276-"));
  const probe: Probe = { dir: () => ({ exists: true, writable: true }), db: () => ({ exists: false }) as unknown as ReturnType<Probe["db"]>, file: () => false,
    newestBackup: () => new Date("2026-12-26T03:34:00Z"), freeBytes: () => null, nightly: () => null };
  const find = (env: Record<string, string>) => {
    return fileFindings({ DATABASE_PATH: path.join(dir, "real.db"), ...env }, probe, { production: true, now: new Date("2026-12-27T10:00:00Z") }).filter((x) => x.id === "offsite");
  };
  const off = find({ NIGHTLY_SCHEDULE: "03:30" });
  assert.equal(off[0]?.level, "warn");
  assert.match(off[0].message, /kept on this disk only/);
  assert.match(off[0].fix ?? "", /docs\/offsite-backups\.md/);
  assert.match(find({ NIGHTLY_SCHEDULE: "03:30", OFFSITE_S3_BUCKET: "b" })[0].message, /NIGHTLY_OFFSITE_CMD is not set/);
  assert.equal(find({ NIGHTLY_SCHEDULE: "03:30", NIGHTLY_OFFSITE_CMD: "x" })[0].level, "ok");
});

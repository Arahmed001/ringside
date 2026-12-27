import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { standIns, twiceReport, heldTwice } from "../lib/bouts-twice";
import { cachedRecord, fetchRecord } from "../lib/wiki-record";
import { disputedTotals } from "../lib/watch/disputed-totals";
import { nightlyReport } from "../lib/nightly-report";
import type { NightlyStatus } from "../lib/nightly-status";

/** Round 281: split drafts (option 1), /review/twice (2), --fetch (3), stand-in profiles (4), corrections in the morning report (5). */

const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
const table = (rows: string[]) => `==Professional boxing record==
{| class="wikitable"
! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes
${rows.map((r) => `|-\n${r}`).join("\n")}
|}`;

function world() {
  const main = new DatabaseSync(":memory:");
  main.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, sex TEXT, birth_year INT, wikipedia_title TEXT, country TEXT, wikidata_id TEXT, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, date TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, winner_id INT, method TEXT, end_round INT, rounds INT, status TEXT);
    INSERT INTO boxers (id, external_id, slug, name, birth_year, vendor_wins, vendor_losses, vendor_draws, record_disputed) VALUES
      (1,'FOR','jerry-forrest','Jerry Forrest',1987,30,6,2,0),(2,'ALE','scott-alexander','Scott Alexander',1990,10,10,0,0),(3,'LAC','skylar-michael-lacy','Skylar Michael Lacy',1995,8,1,0,0),(4,'HUN','michael-hunter','Michael Hunter',1988,1,2,0,0),
      (5,'DON','larry-donald','Larry Donald',1988,8,0,0,1),(6,'BOW','riddick-bowe','Riddick Bowe',1967,43,1,0,0),(7,'OG','omar-gonzalez','Omar Gonzalez',NULL,1,0,0,1),(8,'OPP','opp','Opp',1970,40,40,0,0);
    INSERT INTO events VALUES (1,'e1','2023-06-02',NULL),(2,'e2','2023-06-10',NULL),(3,'e3','1994-12-03',NULL),(4,'e4','1991-07-31',NULL),(5,'e5','2005-06-18',NULL),(6,'e6','2026-01-10',NULL);
    INSERT INTO bouts VALUES (1,'b1',1,1,3,3,'UD',8,8,NULL),(2,'b2',1,1,4,4,'UD',8,8,NULL),(3,'b3',2,2,3,3,'UD',8,8,NULL),(4,'b4',2,2,4,4,'UD',8,8,NULL),
      (5,'b5',3,5,6,6,'UD',10,10,NULL),(6,'b6',4,7,8,8,'TKO',3,10,NULL),(7,'b7',5,7,8,8,'UD',12,12,NULL),(8,'b8',6,7,8,7,'UD',4,4,NULL);`);
  return main;
}

test("split drafts: before 16 by the birth year, or before the widest gap of ten years; nothing for a fighter whose fights are not two careers", () => {
  const main = world();
  const list = disputedTotals(main, null, { wikiDir: fs.mkdtempSync(path.join(os.tmpdir(), "r281-")) });
  const don = list.find((x) => x.name === "Larry Donald")!, og = list.find((x) => x.name === "Omar Gonzalez")!;
  assert.deepEqual({ ...don.splitDraft, decided: "x" }, { split: "DON", bouts: ["b5"], name: "Larry Donald", newId: "split:larry-donald-1994",
    reason: "Larry Donald under one profile with a namesake: a held fight in 1994, when they would be 6 by their birth year (1988). The 1 fight(s) of 1994 (v Riddick Bowe 1994-12-03) move to a profile of their own.", decided: "x" });
  assert.deepEqual(og.splitDraft!.bouts, ["b6", "b7"], "the fights before the 2005-2026 gap; the 2026 win stays");
  assert.equal(og.splitDraft!.newId, "split:omar-gonzalez-1991");
  assert.match(og.splitDraft!.reason, /The 2 fight\(s\) of 1991-2005 \(v Opp 1991-07-31; v Opp 2005-06-18\)/);
  assert.match(src("scripts/updates-gap.ts"), /draft split entr/);
});

test("stand-in profiles: two opponents together on one day for two fighters; the one past its official total is named", () => {
  const main = world();
  const s = standIns(main, heldTwice(main));
  assert.deepEqual(s.map((x) => [x.a, x.b, x.fighters, x.standIn]), [["Michael Hunter", "Skylar Michael Lacy", ["Jerry Forrest", "Scott Alexander"], "Michael Hunter"]]);
  assert.match(s[0].why, /^Michael Hunter holds 2 wins against an official 1; the other's are within their total/);
  main.exec("UPDATE boxers SET vendor_wins = 20 WHERE id = 4");
  assert.equal(standIns(main, heldTwice(main))[0].standIn, null, "neither past its total: not told");
  main.exec("DELETE FROM bouts WHERE id IN (3, 4)");
  assert.deepEqual(standIns(main, heldTwice(main)), [], "one fighter only: not a pattern");
});

test("--fetch: a fighter with no cached page has it read once, politely, past a namesake's page without a record table", async () => {
  const main = world();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r281-f-"));
  const asked: string[] = [];
  const server = http.createServer((req, res) => {
    const page = (new URL(req.url!, "http://x").searchParams.get("page") ?? "").replace(/_/g, " ");
    asked.push(page);
    res.setHeader("content-type", "application/json");
    if (page === "Scott Alexander") res.end(JSON.stringify({ parse: { title: "Scott Alexander", revid: 1, wikitext: "A writer." } }));
    else if (page === "Scott Alexander (boxer)") res.end(JSON.stringify({ parse: { title: "Scott Alexander (boxer)", revid: 2, wikitext: table(["| 1 || Loss || 0–1 || align=left|[[Skylar Michael Lacy]] || UD || 8 || 10 Jun 2023 || align=left|X ||"]) } }));
    else res.end(JSON.stringify({ error: { code: "missingtitle" } }));
  });
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as { port: number }).port;
  const before = process.env.WIKIPEDIA_API_URL, contact = process.env.WIKIMEDIA_CONTACT;
  process.env.WIKIMEDIA_CONTACT = "https://example.test";
  try {
    const fetchImpl: typeof fetch = (u, i) => fetch(String(u).replace(/^https:\/\/en\.wikipedia\.org\/w\/api\.php/, `http://127.0.0.1:${port}/`), i);
    const logs: string[] = [];
    const rec = await fetchRecord(main, 2, { dir, gapMs: 0, fetchImpl, log: (m) => logs.push(m) });
    assert.deepEqual(logs, []);
    assert.equal(rec?.page, "Scott_Alexander_(boxer)");
    assert.deepEqual(asked, ["Scott Alexander", "Scott Alexander (boxer)"]);
    assert.equal(cachedRecord(main, 2, dir)?.page, "Scott_Alexander_(boxer)", "kept in the cache");
    await fetchRecord(main, 2, { dir, gapMs: 0, fetchImpl });
    assert.equal(asked.length, 2, "never asked twice");
  } finally {
    server.close();
    if (before === undefined) delete process.env.WIKIPEDIA_API_URL; else process.env.WIKIPEDIA_API_URL = before;
    if (contact === undefined) delete process.env.WIKIMEDIA_CONTACT; else process.env.WIKIMEDIA_CONTACT = contact;
  }
  assert.match(src("scripts/bouts-twice.ts"), /--fetch/);
  assert.match(src("scripts/updates-gap.ts"), /slice\(0, 50\)/);
});

test("/review/twice: an admin and editor page over the same report, read-only, linked from the review page", () => {
  const main = world();
  const r = twiceReport(main, () => null, "owner, 2026-12-28");
  assert.equal(r.items.length, 2);
  assert.equal(r.standIns.length, 1);
  const route = src("app/api/review/twice/route.ts");
  assert.match(route, /isRole\(user, "admin", "editor"\)/);
  assert.doesNotMatch(route, /export async function (POST|PUT|DELETE|PATCH)/);
  assert.match(src("components/TwiceList.tsx"), /^"use client";/);
  assert.match(src("app/[locale]/review/twice/page.tsx"), /noindex: true/);
  assert.match(src("app/[locale]/review/page.tsx"), /href="\/review\/twice"/);
  // the page's route reads the cache folder: its path is hidden from the bundler, or the build tries to pack the folder (a symlink to the volume)
  assert.match(src("lib/wiki-record.ts"), /path\.join\(\/\* turbopackIgnore: true \*\/ process\.cwd\(\), "data", "wikipedia-cache"\)/);
});

test("the morning report says whether the committed corrections are in effect", () => {
  const main = world();
  const status = { version: 1, started: "2027-01-04T03:30:00Z", finished: "2027-01-04T03:55:00Z", result: "ok", exitCode: 0, exitMeaning: "", next: null, steps: [] } as unknown as NightlyStatus;
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "r281-r-")), "real.db");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r281-c-"));
  const fights = path.join(dir, "fights.json"), fighters = path.join(dir, "fighters.json");
  main.exec("UPDATE bouts SET external_id = 'bout-' || id");
  fs.writeFileSync(fights, JSON.stringify([{ drop: "bout-2", keep: "bout-1", reason: "the copy of Lacy's win", decided: "owner, 2026-12-28" }]));
  fs.writeFileSync(fighters, "[]");
  const keep = [process.env.FIGHT_CORRECTIONS, process.env.FIGHTER_CORRECTIONS];
  process.env.FIGHT_CORRECTIONS = fights; process.env.FIGHTER_CORRECTIONS = fighters;
  try {
    assert.match(nightlyReport({ main, acc: null, status, dbFile }).join("\n"), /Corrections not in effect: 1 pending \(they run after the next load, or with npm run fight-corrections\): npm run corrections:status/);
    main.exec("DELETE FROM bouts WHERE id = 2");
    assert.match(nightlyReport({ main, acc: null, status, dbFile }).join("\n"), /All 1 correction that change something are in effect\./);
  } finally {
    if (keep[0] === undefined) delete process.env.FIGHT_CORRECTIONS; else process.env.FIGHT_CORRECTIONS = keep[0];
    if (keep[1] === undefined) delete process.env.FIGHTER_CORRECTIONS; else process.env.FIGHTER_CORRECTIONS = keep[1];
  }
});

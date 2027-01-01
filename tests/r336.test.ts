import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { makeBoxer, miniFeed, providerOf, tempDb } from "./helpers";
import type { World } from "../lib/world";
import { historySource, otherDate } from "../lib/watch/history";
import { correctionProblems, type FightCorrection } from "../lib/fight-corrections";
import type { RecordRow } from "../lib/watch/results";

/** Round 336: a champion the fights held do not reach is named from Wikipedia's list; one fight under two dates is proposed once. */
const cleanupDb = tempDb("r336");
after(() => cleanupDb());
let w: World, L: typeof import("../lib/lineage");
const ids: Record<string, number> = {};
const FIGHTS: [string, string, string, string, string][] = [
  ["2020-01-01", "A", "B", "IBF World Cruiserweight Champion", "Cruiserweight"],
  ["2026-06-01", "A", "B", "WBO World Lightweight Champion", "Lightweight"],
  ["2020-01-01", "A", "B", "WBA Super World Bantamweight Champion", "Bantamweight"],
  ["2020-01-01", "B", "A", "WBA World Bantamweight Champion", "Bantamweight"],
  ["2020-01-01", "A", "B", "WBC World Welterweight Champion", "Welterweight"],
];
const ROWS: [string, string, string, string | null, string, string | null][] = [ // org, division, name, linked, start, status
  ["IBF", "Cruiserweight", "C", "C", "2026-01-01", null],
  ["WBO", "Lightweight", "C", "C", "2026-01-01", null], // the list is behind our fight
  ["WBA", "Bantamweight", "C", "C", "2026-02-01", "Super champion"],
  ["WBA", "Bantamweight", "C", "C", "2026-01-01", null],
  ["WBC", "Welterweight", "A", "A", "2020-01-01", null], // the same reign: a dormant belt, not a new champion
];
before(async () => {
  const feed = miniFeed();
  feed.boxers = ["A", "B", "C"].map((x) => makeBoxer(x)); feed.events = []; feed.bouts = [];
  feed.orgs.push(...([["IBF", "International Boxing Federation"], ["WBC", "World Boxing Council"], ["WBA", "World Boxing Association"], ["WBO", "World Boxing Organization"]] as const).map(([externalId, name]) => ({ externalId, name, kind: "sanctioning_body" as const })));
  FIGHTS.forEach(([date, win, lose, title, weightClass], i) => {
    feed.events.push({ externalId: `e${i}`, name: `Card ${i}`, date, venue: "Arena", city: "Reno", country: "United States" });
    feed.bouts.push({ externalId: `b${i}`, eventExternalId: `e${i}`, redExternalId: win, blueExternalId: lose, weightClass, rounds: 12, winnerExternalId: win, method: "UD", endRound: 12, title, titleOrgExternalId: title.slice(0, 3), position: 0 });
  });
  const db = await (await import("../lib/db")).getDb();
  await (await import("../lib/ingest")).ingest(db, providerOf(feed));
  const id = (x: string) => db.prepare("SELECT id, name FROM boxers WHERE external_id = ?").get(x) as { id: number; name: string };
  for (const x of ["A", "B", "C"]) ids[x] = id(x).id;
  const ins = db.prepare("INSERT INTO title_reigns (org, division, category, seq, name, status, boxer_id, start_date, end_date, current, end_note, source) VALUES (?,?,'',?,?,?,?,?,NULL,1,NULL,?)");
  ROWS.forEach(([o, d, name, linked, start, status], i) => ins.run(o, d, i, id(name).name, status, linked && ids[linked], start, `List_of_${o}_world_champions`));
  w = await (await import("../lib/world")).getWorld();
  L = await import("../lib/lineage");
});
const listed = (title: string) => { const b = L.belts(w).find((x) => x.title === title)!; return b.listed && [b.listed.boxerId, b.listed.start]; };

test("a belt whose fights stop short names the champion of the list", () => {
  assert.deepEqual(listed("IBF World Cruiserweight Champion"), [ids.C, "2026-01-01"]);
});
test("a live champion of ours stands, and the same reign is not a new champion", () => {
  assert.equal(listed("WBO World Lightweight Champion"), null);
  assert.equal(listed("WBC World Welterweight Champion"), null);
});
test("one fighter is not put on both of the WBA's lines", () => {
  assert.deepEqual(listed("WBA Super World Bantamweight Champion"), [ids.C, "2026-02-01"]);
  assert.equal(listed("WBA World Bantamweight Champion"), null);
});

const row = (date: string, result: RecordRow["result"]): RecordRow => ({ date, result, opponent: "X", method: "KO", round: 4, scheduled: 15, quote: "" });
test("the same fight under another date is found; a real second meeting, another outcome and a far date are not", () => {
  const mine = [row("1987-05-08", "win")];
  assert.equal(otherDate(mine[0], mine, [row("1987-06-08", "loss")]), "1987-06-08");
  assert.equal(otherDate(mine[0], [...mine, row("1987-06-08", "win")], [row("1987-06-08", "loss")]), null, "both articles have it: a rematch");
  assert.equal(otherDate(mine[0], mine, [row("1987-06-08", "win")]), null, "the other one won");
  assert.equal(otherDate(mine[0], mine, [row("1987-12-08", "loss")]), null, "seven months apart");
  assert.equal(otherDate(mine[0], mine, [row("1987-06-08", "loss"), row("1987-07-08", "loss")]), null, "two could be it");
  assert.equal(otherDate(row("1987-05-08", "draw"), [], [row("1987-06-08", "draw")]), "1987-06-08");
});

test("a fight two articles date differently is proposed once, and says so", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r336-"));
  const page = (r: string) => `==Professional boxing record==\n{| class="wikitable"\n! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes\n|-\n${r}\n|}`;
  for (const [p, t] of [["Jeff_Fenech", page("| 1 || Win || 1–0 || align=left|[[Samart Payakaroon]] || KO || 4 (12) || 8 May 1987 || align=left|Sydney, Australia ||")],
    ["Samart_Payakaroon", page("| 1 || Loss || 0–1 || align=left|[[Jeff Fenech]] || KO || 4 (12) || 8 Jun 1987 || align=left|Sydney, Australia ||")]]) fs.writeFileSync(path.join(dir, `${p}.json`), JSON.stringify({ page: p, revision: "1", wikitext: t }));
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, birth_year INT, weight_class TEXT, rating REAL DEFAULT 1500);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);
    INSERT INTO boxers (id, external_id, slug, name, wikipedia_title, birth_year, weight_class, rating) VALUES (1,'f1','jeff-fenech','Jeff Fenech','Jeff Fenech',1964,'Super Bantamweight',NULL),(2,'f2','samart-payakaroon','Samart Payakaroon','Samart Payakaroon',1962,'Super Bantamweight',NULL);`);
  const r = await historySource.run!({ main: d, unrated: true, log: () => {}, fetch: { gapMs: 0, cacheDir: dir } } as never);
  assert.equal(r.changes.length, 1, r.changes.map((c) => c.label).join("; "));
  assert.match(String((r.changes[0].evidence as { note?: string }).note), /article dates this fight 1987-0[56]-08$/);
});

test("a copy from Wikipedia can be dropped by a correction", () => {
  const id = (d: string) => `wikipedia:wikipedia:event:${d}:f1:f2:f1:f2`;
  const c: FightCorrection = { drop: id("1987-06-08"), keep: id("1987-05-08"), reason: "one fight under two dates", decided: "owner, 2027-01-01" };
  assert.deepEqual(correctionProblems(c), []);
  assert.ok(correctionProblems({ ...c, keep: c.drop }).length);
  assert.ok(correctionProblems({ ...c, drop: "a:b" }).length, "other ids keep the strict form");
});

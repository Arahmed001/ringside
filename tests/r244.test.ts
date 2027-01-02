import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseRecordTable } from "../lib/watch/results";
import { historySource } from "../lib/watch/history";
import { groupOf } from "../lib/watch/group-key";

const table = (rows: string[]) => `==Professional boxing record==
{| class="wikitable"
! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes
${rows.map((r) => `|-\n${r}`).join("\n")}
|}`;
const ALI = table([
  "| 1 || Win || 1–0 || align=left|[[Ken Norton|Kenny Norton]] || UD || 15 || 28 Sep 1976 || align=left|[[Yankee Stadium]], New York, US ||",
  "| 2 || Win || 2–0 || align=left|[[Joe Frazier]] || RTD || 14 (15) || 1 Oct 1975 || align=left|Araneta Coliseum, Quezon City, Philippines ||",
  "| 3 || Win || 3–0 || align=left|Unlinked Man || UD || 10 || 1 Jan 1960 || align=left|Louisville, US ||",
]);
const NORTON = table(["| 1 || Win || 1–0 || align=left|[[Muhammad Ali]] || SD || 12 || 31 Mar 1973 || align=left|San Diego, US ||"]);
const FRAZIER = table(["| 1 || Loss || 0–1 || align=left|[[Muhammad Ali]] || RTD || 14 (15) || 1 Oct 1975 || align=left|Quezon City, Philippines ||"]);

function world(dir: string) {
  for (const [page, wikitext] of [["Muhammad_Ali", ALI], ["Ken_Norton", NORTON], ["Joe_Frazier", FRAZIER]]) fs.writeFileSync(path.join(dir, `${page}.json`), JSON.stringify({ page, revision: "1", wikitext }));
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, birth_year INT, sex TEXT, country TEXT, weight_class TEXT, rating REAL DEFAULT 1500);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);
    INSERT INTO boxers (id, external_id, slug, name, wikipedia_title, birth_year, weight_class, rating) VALUES
      (1,'wikidata:Q36107','muhammad-ali','Muhammad Ali','Muhammad Ali',1942,'Heavyweight',NULL),(2,'wikidata:Q707814','ken-norton','Ken Norton','Ken Norton',1943,'Heavyweight',NULL),
      (3,'wikidata:Q102301','joe-frazier','Joe Frazier','Joe Frazier',1944,'Heavyweight',1700),(4,'v4','someone','Someone Rated','Someone Rated',1990,'Heavyweight',1900);
    INSERT INTO events VALUES (1,'e1','x','2020-01-01',NULL,NULL,NULL,NULL); INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, rounds, position) VALUES (1,'b1',1,3,4,10,0);`);
  return d;
}

test("the record table keeps the article each opponent cell links to", () => {
  const rows = parseRecordTable(ALI);
  assert.deepEqual(rows.map((r) => [r.opponent, r.opponentLink ?? null]), [["Kenny Norton", "Ken Norton"], ["Joe Frazier", "Joe Frazier"], ["Unlinked Man", null]]);
});

test("--unrated reads only fighters with an article and no fight held; a fight the opponent's article leaves out is proposed on one article, saying so", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r244-"));
  const d = world(dir);
  const r = await historySource.run!({ main: d, unrated: true, log: () => {}, fetch: { gapMs: 0, cacheDir: dir } } as never);
  // Frazier holds a fight (with Someone Rated): not read for himself, but his article is read as Ali's opponent and agrees
  const byDate = (d: string) => r.changes.find((c) => c.label.includes(d))!;
  assert.equal(r.changes.length, 3, r.refused.map((x) => x.reason).join("; "));
  assert.equal(groupOf("fight_added", byDate("1975-10-01").targetKey, byDate("1975-10-01").evidence), "fight.both_articles", "Thrilla in Manila: both articles");
  // Norton III from Ali's record (Norton's lacks it), Norton I from Norton's record (Ali's lacks it): Norton has no fight held either, so he is read too
  for (const [date, lacking] of [["1976-09-28", "Ken Norton's"], ["1973-03-31", "Muhammad Ali's"]]) {
    const c = byDate(date);
    assert.equal(groupOf("fight_added", c.targetKey, c.evidence), "fight.one_article");
    assert.equal((c.evidence as { note?: string }).note, `${lacking} article does not have this fight`);
    assert.match(c.label, new RegExp(`one article only: ${lacking} article does not have this fight`));
  }
  assert.ok(!r.changes.some((c) => c.label.includes("Someone Rated")), "a fighter with fights held is not read for himself");
});

test("a fighter proposed only as a legend's opponent has a group of his own; a champion stays with the champions", () => {
  assert.equal(groupOf("boxer_added", "boxer|Q1", { corroboration: "Wikidata item; named as an opponent in a held fighter's Wikipedia record" }), "boxer_added.opponent");
  assert.equal(groupOf("boxer_added", "boxer|Q2", { corroboration: "Wikidata item (the Hall of Fame id or the bodies' champions lists name it)" }), "boxer_added");
});

test("the boxers source with --boxer proposes the staged fighters that fighter's record links to, and only them", async () => {
  const { newBoxersSource } = await import("../lib/watch/new-boxers");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r244b-"));
  const d = world(dir);
  d.exec(`ALTER TABLE boxers ADD COLUMN wikidata_id TEXT;
    CREATE TABLE wikidata_boxers (qid TEXT PRIMARY KEY, name TEXT, birth_date TEXT, birth_year INT, country TEXT, height_cm INT, weight_kg REAL, ibhof_id TEXT, enwiki TEXT, nickname TEXT, death_date TEXT, matched_boxer_id INT);
    INSERT INTO wikidata_boxers VALUES ('Q9','Kenny Norton Jr',NULL,1970,NULL,NULL,95,NULL,'Ken Norton Jr.',NULL,NULL,NULL),('Q8','Henry Cooper',NULL,1934,NULL,NULL,85,NULL,'Henry Cooper',NULL,NULL,NULL);`);
  fs.writeFileSync(path.join(dir, "Muhammad_Ali.json"), JSON.stringify({ page: "Muhammad_Ali", revision: "1", wikitext: table(["| 1 || Win || 1–0 || align=left|[[Henry Cooper]] || TKO || 5 (10) || 18 Jun 1963 || align=left|London, UK ||"]) }));
  const rows = async (q: string) => (/P21/.test(q) ? [{ item: { value: "http://www.wikidata.org/entity/Q8" }, sex: { value: "http://www.wikidata.org/entity/Q6581097" } }] : []) as never;
  const { opponentsInRecords, newBoxerChanges } = await import("../lib/watch/new-boxers");
  const { foughtBy } = await opponentsInRecords(d, [{ name: "Muhammad Ali", title: "Muhammad Ali" }], { cacheDir: dir, gapMs: 0 });
  assert.deepEqual([...foughtBy], [["Henry Cooper", ["Muhammad Ali"]]]);
  const r = await newBoxerChanges(d, { foughtBy, fetchRows: rows, fetch: { cacheDir: dir, gapMs: 0 } });
  assert.equal(r.compared, 1, "Kenny Norton Jr is not in the record: not looked at");
  assert.ok(typeof newBoxersSource.run === "function");
});

test("each big queue group says what approving it does, and a picture's source is read from its credit", async () => {
  const { approveNote } = await import("../components/UpdateGroups");
  const { sourceOf } = await import("../lib/photo-coverage");
  const t = ((s: string) => s) as never;
  for (const [kind, field, source] of [["reign_changed", "reign_changed", "wikipedia:champions"], ["reign_added", "reign_added", "wikipedia:champions"], ["boxer_added", "boxer_added.opponent", "wikidata:boxers"], ["fight_added", "fight.one_article", "wikipedia:history"], ["fight_scheduled", "scheduled.one", "online:fixtures"]])
    assert.ok(approveNote(t, kind, field, source), kind);
  assert.match(approveNote(t, "fight_added", "fight.one_article", "wikipedia:history")!, /one article's word/);
  assert.equal(sourceOf({ photoUrl: null, photoCredit: null }), "none");
  assert.equal(sourceOf({ photoUrl: "https://upload.wikimedia.org/x.jpg", photoCredit: { source: "Wikimedia Commons" } }), "commons");
  assert.equal(sourceOf({ photoUrl: "/api/fighter-photo/1.jpg", photoCredit: { source: "Promoter's website (not licensed)" } }), "promoter");
  assert.equal(sourceOf({ photoUrl: "/api/fighter-photo/2.jpg", photoCredit: { source: "News story (not licensed)" } }), "news");
  assert.equal(sourceOf({ photoUrl: "https://x/y.jpg", photoCredit: { source: "By permission" } }), "recorded");
});

test("the vendor's long quota message keeps its reset time through the cut, so the next night waits instead of asking again", async () => {
  const { runNightly } = await import("../lib/nightly");
  const { readStatus, statusPath } = await import("../lib/nightly-status");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r244n-"));
  const dbPath = path.join(dir, "ringside.db");
  const db = new DatabaseSync(dbPath); db.exec("CREATE TABLE boxers (id INT); CREATE TABLE bouts (id INT); CREATE TABLE events (id INT); CREATE TABLE prediction_snapshots (id INT);"); db.close();
  const said = "Boxing Data API quota used up on /v2/fights/: You have exceeded the MONTHLY quota for Requests on your current plan, BASIC. Upgrade your plan at https://rapidapi.com/x/api/boxing-data-api. Waiting will not help: check the plan and the key's app in the RapidAPI dashboard. The allowance resets at 2027-01-03T13:02:00.000Z (the gateway's count).";
  const marker = path.join(dir, "asked.txt");
  const run = (iso: string, code: string) => runNightly({ env: { DATABASE_PATH: dbPath, ACCOUNTS_DB_PATH: path.join(dir, "accounts.db"), RINGSIDE_LOCK_DIR: dir, BOXING_API_KEY: "k".repeat(40), PATH: process.env.PATH }, settings: {}, log: () => {},
    updateCommand: { file: process.execPath, args: ["-e", code] }, now: () => new Date(iso), root: process.cwd() });
  await run("2026-12-23T03:30:00Z", `console.error(${JSON.stringify(said)}); process.exit(2)`);
  const st = readStatus(statusPath({ DATABASE_PATH: dbPath }))!;
  const upd = st.steps.find((x) => x.name === "update")!;
  assert.ok(upd.message.length <= 200);
  assert.match(upd.message, /^\(the allowance resets at 2027-01-03T13:02:00\.000Z\) Boxing Data API quota used up/);
  await run("2026-12-24T03:30:00Z", `require("fs").writeFileSync(${JSON.stringify(marker)}, "x")`);
  assert.ok(!fs.existsSync(marker), "the second night does not ask");
  assert.equal(readStatus(statusPath({ DATABASE_PATH: dbPath }))!.steps.find((x) => x.name === "update")!.skipped, true);
});

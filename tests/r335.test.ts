import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { makeBoxer, miniFeed, providerOf, tempDb } from "./helpers";
import type { World } from "../lib/world";

/** Round 335: a reign that ended outside the ring ends on the day, and for the reason, that Wikipedia's lists of champions give. */
const cleanupDb = tempDb("r335");
after(() => cleanupDb());
let db: DatabaseSync, w: World, L: typeof import("../lib/lineage");
const ext = new Map<number, string>();
const IDS = ["A", "B", "C", "D", "E"];
/** date, winner, loser, title, weight */
const FIGHTS: [string, string, string, string, string][] = [
  ["2020-01-01", "A", "B", "IBF World Cruiserweight Champion", "Cruiserweight"],
  ["2021-01-01", "A", "C", "IBF World Cruiserweight Champion", "Cruiserweight"], // after A gave it up: won again, no defence
  ["2022-01-01", "D", "A", "IBF World Cruiserweight Champion", "Cruiserweight"], // the list says the 2nd (another time zone): a loss all the same
  ["2020-02-01", "A", "D", "WBC World Heavyweight Champion", "Heavyweight"],
  ["2020-03-01", "B", "C", "WBC Interim World Heavyweight Champion", "Heavyweight"],
  ["2020-04-01", "C", "D", "WBA World Welterweight Champion", "Welterweight"],
  ["2020-05-01", "E", "D", "The Ring Middleweight Champion", "Middleweight"],
  ["2020-05-01", "E", "C", "WBO World Middleweight Champion", "Middleweight"],
];
const ROWS: [string, string, string, string, string | null, string, string | null, string | null, string | null][] = [
  // org, division, category, boxer, linked, start, end, status, note
  ["IBF", "Cruiserweight", "", "A", "A", "2020-01-01", "2020-06-01", null, "A vacated the title after the IBF denied his request."],
  ["IBF", "Cruiserweight", "", "A", "A", "2021-01-01", "2022-01-02", null, null],
  ["WBC", "Heavyweight", "", "A", null, "2020-02-01", "2020-09-01", null, "A was stripped of the title for failing to pay. Interim champion B was later promoted."], // linked to nobody: by name
  ["WBC", "Heavyweight", "", "B", "B", "2020-10-01", null, null, null],
  ["WBA", "Welterweight", "secondary champion lineage", "C", "C", "2020-04-01", "2020-05-01", null, "Moved to primary champion due to its vacancy."],
  ["WBA", "Welterweight", "primary champion lineage", "C", "C", "2020-05-01", "2020-12-01", null, "C is declared champion in recess due to injury."],
  ["WBO", "Middleweight", "", "E", "E", "2020-05-01", "2020-11-01", null, "E announces his retirement. Interim champion D was later promoted."],
];
before(async () => {
  const feed = miniFeed();
  feed.boxers = IDS.map((x) => makeBoxer(x)); feed.events = []; feed.bouts = [];
  feed.orgs.push(...([["IBF", "International Boxing Federation"], ["WBC", "World Boxing Council"], ["WBA", "World Boxing Association"], ["WBO", "World Boxing Organization"], ["RING", "The Ring"]] as const).map(([externalId, name]) => ({ externalId, name, kind: "sanctioning_body" as const })));
  const org = (t: string) => (t.startsWith("The Ring") ? "RING" : t.slice(0, 3));
  FIGHTS.forEach(([date, win, lose, title, weightClass], i) => {
    feed.events.push({ externalId: `e${i}`, name: `Card ${i}`, date, venue: "Arena", city: "Reno", country: "United States" });
    feed.bouts.push({ externalId: `b${i}`, eventExternalId: `e${i}`, redExternalId: win, blueExternalId: lose, weightClass, rounds: 12, winnerExternalId: win, method: "UD", endRound: 12, title, titleOrgExternalId: org(title), position: 0 });
  });
  db = await (await import("../lib/db")).getDb();
  await (await import("../lib/ingest")).ingest(db, providerOf(feed));
  const id = (x: string) => (db.prepare("SELECT id, name FROM boxers WHERE external_id = ?").get(x) as { id: number; name: string });
  for (const x of IDS) ext.set(id(x).id, x);
  const ins = db.prepare("INSERT INTO title_reigns (org, division, category, seq, name, status, boxer_id, start_date, end_date, current, end_note, source) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)");
  ROWS.forEach(([o, d, c, who, linked, start, end, status, note], i) => ins.run(o, d, c, i, id(who).name, status, linked && id(linked).id, start, end, end ? 0 : 1, note, `List_of_${o}_world_champions`));
  w = await (await import("../lib/world")).getWorld();
  L = await import("../lib/lineage");
});
const line = (title: string) => L.belts(w).find((b) => b.title === title)!.reigns.map((r) => [ext.get(r.boxerId), r.start, r.how, r.end, r.endedBy, r.defenses.length]);

test("a title given up ends that day, and winning it again is a new reign; a loss in the ring stays a loss", () => {
  assert.deepEqual(line("IBF World Cruiserweight Champion"), [
    ["A", "2020-01-01", "first", "2020-06-01", "gaveup", 0],
    ["A", "2021-01-01", "vacant", "2022-01-01", "lost", 0],
    ["D", "2022-01-01", "won", null, null, 0],
  ]);
});

test("a row linked to nobody counts under the same name; the interim champion made champion takes the belt with no fight", () => {
  assert.deepEqual(line("WBC World Heavyweight Champion"), [["A", "2020-02-01", "first", "2020-09-01", "stripped", 0], ["B", "2020-10-01", "raised", null, null, 0]]);
  assert.deepEqual(line("WBC Interim World Heavyweight Champion"), [["B", "2020-03-01", "first", "2020-10-01", "raised", 0]]);
});

test("a WBA champion moved from the second line to the first is still champion, until the last row ends", () => {
  assert.deepEqual(line("WBA World Welterweight Champion"), [["C", "2020-04-01", "first", "2020-12-01", "recess", 0]]);
});

test("a row under another spelling counts only for the same title on the same day", () => {
  const w2 = { ...w, listedReigns: new Map([["IBF|Lightweight", [{ boxerId: null, name: `Zed ${w.byId.get([...ext.keys()][0])!.name.split(" ").sort((a, b) => b.length - a.length)[0]}`, org: "IBF", division: "Lightweight", category: "", status: null, start: "2019-04-09", end: "2019-09-09", current: false, defences: null, endNote: null, source: "x" }]]]) } as unknown as World;
  const end = (start: string) => L.listedEnd(w2, [...ext.keys()][0], "IBF World Lightweight Champion", "Lightweight", start)?.date ?? null;
  assert.deepEqual([end("2019-04-10"), end("2019-05-09")], ["2019-09-09", null]);
});

test("a retired champion: the body's belt is empty, and The Ring's, which has no list, is dormant", () => {
  const of = (t: string) => L.belts(w).find((b) => b.title === t)!;
  assert.deepEqual([of("WBO World Middleweight Champion").current, of("WBO World Middleweight Champion").reigns[0].endedBy], [null, "retired"]);
  assert.deepEqual([of("The Ring Middleweight Champion").current?.start, of("The Ring Middleweight Champion").stale], ["2020-05-01", true]);
});

test("the reason a note gives", () => {
  for (const [note, want] of [
    [null, "elsewhere"], ["Povetkin lost against Super champion Wladimir Klitschko.", "elsewhere"], ["Khan fought for Super title against Zab Judah.", "elsewhere"],
    ["Peterson was stripped of the title after he lost a non-title fight.", "stripped"],
    ["Crawford announces his retirement. Interim champion Armando Reséndiz was later promoted to world champion.", "retired"], ["Yuh vacated the title and retired from professional boxing.", "retired"],
    ["Kameda relinquished his title.", "gaveup"], ["Haney is declared champion in recess.", "recess"], ["Broner is promoted to Super champion.", "raised"], ["Inoue becomes Unified champion after beating IBF champion Emmanuel Rodríguez.", "raised"],
  ] as [string | null, string][]) assert.equal(L.endFromNote(note), want, note ?? "no note");
});

test("a fight whose note is not plain gets the title the list starts for its winner that day, and no other fight does", async () => {
  const { setRecordTitles } = await import("../lib/record-titles");
  const of = (x: string) => (db.prepare("SELECT title t FROM bouts WHERE external_id = ?").get(x) as { t: string | null }).t;
  db.exec("UPDATE bouts SET title = NULL, title_org_id = NULL WHERE external_id IN ('b0', 'b6')");
  const note = (s: string) => `1 | Win | X | UD | 12 | ${s}`;
  assert.equal(setRecordTitles(db, "b0", note("IBF cruiserweight title at stake; B was later stripped")), true);
  assert.equal(of("b0"), "IBF World Cruiserweight Champion");
  assert.equal(setRecordTitles(db, "b6", note("IBF middleweight title eliminator")), true, "the list's title, whatever the note says");
  assert.equal(of("b6"), "WBO World Middleweight Champion");
  db.exec("UPDATE bouts SET title = NULL, title_org_id = NULL WHERE external_id = 'b3'; UPDATE title_reigns SET start_date = '2020-02-10' WHERE org = 'WBC' AND start_date = '2020-02-01'");
  assert.equal(setRecordTitles(db, "b3", note("WBC heavyweight title eliminator")), "unclear");
  assert.equal(of("b3"), null);
});

test("a capital letter is no difference between the titles held and the ones an entry names", async () => {
  const { titlesState } = await import("../lib/fight-corrections");
  db.exec("UPDATE bouts SET title = 'WBC World Light heavyweight Champion' WHERE external_id = 'b7'");
  const c = { titles: "b7", held: ["WBC Interim World Light Heavyweight Champion"], is: ["WBC World Light Heavyweight Champion"], reason: "", source: "", decidedBy: "", decidedAt: "" } as unknown as Parameters<typeof titlesState>[1];
  assert.equal(titlesState(db, c), "same");
});

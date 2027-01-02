import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { makeBoxer, miniFeed, providerOf, tempDb } from "./helpers";
import type { World } from "../lib/world";

/** Round 351: a belt's line when the champion we have is not in the next fight for it. */
const cleanupDb = tempDb("r351");
after(() => cleanupDb());
let db: DatabaseSync, w: World, L: typeof import("../lib/lineage");
const ext = new Map<number, string>();
const IDS = ["A", "B", "C", "D", "E", "F"];
const SUPER = "WBA Super World Cruiserweight Champion", PLAIN = "WBA World Cruiserweight Champion", INTERIM = "WBA Interim World Lightweight Champion", WBC = "WBC World Middleweight Champion";
/** date, winner, loser, title, weight */
const FIGHTS: [string, string, string, string, string][] = [
  ["2018-03-23", "A", "B", INTERIM, "Lightweight"],
  ["2018-09-23", "A", "C", INTERIM, "Lightweight"],
  ["2025-06-14", "D", "B", INTERIM, "Lightweight"],
  ["2005-04-02", "A", "C", SUPER, "Cruiserweight"],
  ["2007-11-10", "B", "A", SUPER, "Cruiserweight"],
  ["2007-06-10", "E", "C", PLAIN, "Cruiserweight"],
  ["2018-09-15", "F", "E", WBC, "Middleweight"],
  ["2019-06-29", "C", "D", WBC, "Middleweight"],
];
const P = "primary champion lineage", Q = "secondary champion lineage";
const ROWS: [string, string, string, string, string, string | null, string | null, string | null, string | null][] = [
  // org, division, category, boxer, start, end, status, won note, end note
  ["WBA", "Cruiserweight", P, "A", "2005-04-02", "2006-01-07", "Unified champion", null, null],
  ["WBA", "Cruiserweight", P, "D", "2006-01-07", "2007-03-17", null, null, null],
  ["WBA", "Cruiserweight", Q, "E", "2006-01-27", "2007-09-24", null, null, null],
  ["WBA", "Cruiserweight", P, "A", "2007-03-17", "2007-11-10", null, null, null], // not called Super, but E is the second champion beside him
  ["WBA", "Cruiserweight", Q, "E", "2007-09-24", "2008-06-19", "Unified champion", null, "E vacated the title."],
  ["WBC", "Middleweight", "", "F", "2018-09-15", "2019-06-26", null, null, "F is designated by the WBC as Franchise champion."],
  ["WBC", "Middleweight", "", "C", "2019-06-26", "2024-05-07", null, "interim champion promoted", "C is stripped of the title."],
];
before(async () => {
  const feed = miniFeed();
  feed.boxers = IDS.map((x) => makeBoxer(x)); feed.events = []; feed.bouts = [];
  feed.orgs.push({ externalId: "WBC", name: "World Boxing Council", kind: "sanctioning_body" }, { externalId: "WBA", name: "World Boxing Association", kind: "sanctioning_body" });
  FIGHTS.forEach(([date, win, lose, title, weightClass], i) => {
    feed.events.push({ externalId: `e${i}`, name: `Card ${i}`, date, venue: "Arena", city: "Reno", country: "United States" });
    feed.bouts.push({ externalId: `b${i}`, eventExternalId: `e${i}`, redExternalId: win, blueExternalId: lose, weightClass, rounds: 12, winnerExternalId: win, method: "UD", endRound: 12, title, titleOrgExternalId: title.slice(0, 3), position: 0 });
  });
  db = await (await import("../lib/db")).getDb();
  await (await import("../lib/ingest")).ingest(db, providerOf(feed));
  const id = (x: string) => (db.prepare("SELECT id, name FROM boxers WHERE external_id = ?").get(x) as { id: number; name: string });
  for (const x of IDS) ext.set(id(x).id, x);
  const ins = db.prepare("INSERT INTO title_reigns (org, division, category, seq, name, status, boxer_id, start_date, end_date, current, won_note, end_note, source) VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?)");
  ROWS.forEach(([o, d, c, who, start, end, status, won, note], i) => ins.run(o, d, c, i, id(who).name, status, id(who).id, start, end, won, note, `List_of_${o}_world_champions`));
  w = await (await import("../lib/world")).getWorld();
  L = await import("../lib/lineage");
});
const belt = (title: string) => L.belts(w).find((b) => b.title === title)!;
const line = (title: string) => belt(title).reigns.map((r) => [ext.get(r.boxerId), r.start, r.how, r.end, r.endedBy]);

test("a champion gone before the next fight for the title is counted to their last fight for it", () => {
  const [a, d] = belt(INTERIM).reigns;
  assert.deepEqual([a.end, a.endedBy, a.endBy, a.days], ["2025-06-14", "passed", true, 184], "over by June 2025, not champion for seven years");
  assert.deepEqual([d.how, d.endBy, d.end], ["inherited", undefined, null]);
  assert.equal(ext.get(L.beltStats(w, belt(INTERIM)).longest!.boxerId), "D");
});

test("the WBA's first champion is the Super one while it has a second beside him", () => {
  assert.deepEqual(line(SUPER), [
    ["A", "2005-04-02", "first", "2006-01-07", "elsewhere"],
    ["D", "2006-01-07", "listed", "2007-03-17", "elsewhere"],
    ["A", "2007-03-17", "listed", "2007-11-10", "lost"],
    ["B", "2007-11-10", "won", null, null],
  ].filter((r) => r[0] !== "D")); // the day D began, the WBA had no second champion yet
});

test("the WBA's second champion, called Unified, still holds the plain title", () => {
  assert.deepEqual(line(PLAIN).at(-1)!.slice(0, 1).concat(line(PLAIN).at(-1)!.slice(3)), ["E", "2008-06-19", "gaveup"]);
});

test("a champion promoted days before a defence was not made champion in it", () => {
  assert.deepEqual(line(WBC), [["F", "2018-09-15", "first", "2019-06-26", "elsewhere"], ["C", "2019-06-26", "listed", "2024-05-07", "stripped"]]);
  assert.equal(belt(WBC).reigns[1].defenses.length, 1);
});

test("a champion put in recess had his own way out, whatever else the note says", () => {
  assert.equal(L.endFromNote("The WBA changed his status to champion in recess. He had lost a fight for another title."), "recess");
  assert.equal(L.endFromNote("He lost the title in his next fight."), "elsewhere");
});

test("an entry put right later also finds what its first version had set", async () => {
  const fc = await import("../lib/fight-corrections"), ext = "b3", set = (x: string) => db.prepare("UPDATE bouts SET title = ?, more_titles = NULL WHERE external_id = ?").run(x, ext);
  const c = { titles: ext, held: [INTERIM], wasTitles: [SUPER], is: [PLAIN], source: "https://en.wikipedia.org/wiki/X", reason: "r", decided: "owner, 2027-01-02" };
  const at = (x: string) => { set(x); return fc.titlesState(db, c); };
  assert.deepEqual([at(INTERIM), at(SUPER), at(PLAIN), at(WBC)], ["differs", "differs", "same", "other"]);
  assert.equal(fc.titlesState(db, { ...c, wasTitles: undefined }), "other");
  assert.match(fc.correctionProblems({ ...c, titles: "bda-b-1", wasTitles: [PLAIN] }).join(), /wasTitles must be/);
  set(SUPER);
});

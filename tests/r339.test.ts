import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { makeBoxer, miniFeed, providerOf, tempDb } from "./helpers";
import type { World } from "../lib/world";

/** Round 339: The Ring's list counts, and a champion whom only a list has is put in the line of champions from it. */
const cleanupDb = tempDb("r339");
after(() => cleanupDb());
let db: DatabaseSync, w: World, L: typeof import("../lib/lineage");
const ext = new Map<number, string>();
const IDS = ["A", "B", "C", "D", "E", "F", "SON"];
const NAME: Record<string, string> = { F: "Hasan Rahim", SON: "Hasan Rahim Jr" }, BORN: Record<string, string> = { SON: "2004-01-01", F: "1985-01-01" };
/** date, winner, loser, title, weight */
const FIGHTS: [string, string, string, string, string][] = [
  ["2010-01-01", "A", "B", "The Ring Heavyweight Champion", "Heavyweight"],
  ["2012-01-01", "D", "C", "The Ring Heavyweight Champion", "Heavyweight"], // the list has C as champion going in, from a fight we lack
  ["2016-06-01", "E", "B", "The Ring Heavyweight Champion", "Heavyweight"], // D was stripped, the year alone is given
  ["2010-02-01", "A", "B", "WBC World Cruiserweight Champion", "Cruiserweight"],
  ["2015-02-01", "D", "B", "WBC World Cruiserweight Champion", "Cruiserweight"],
  ["2010-03-01", "A", "B", "WBA World Welterweight Champion", "Welterweight"],
  ["2010-09-01", "C", "D", "WBA World Welterweight Champion", "Welterweight"], // the second line's champion, while A is the first's
  ["2011-06-01", "F", "B", "WBA World Flyweight Champion", "Flyweight"],
  ["2024-06-01", "SON", "B", "WBA World Flyweight Champion", "Flyweight"],
  ["2010-03-17", "B", "A", "IBF World Lightweight Champion", "Lightweight"],
  ["2011-12-07", "C", "D", "IBF World Lightweight Champion", "Lightweight"],
];
const ROWS: [string, string, string, string, string | null, string, string | null, string | null, string | null][] = [
  // org, division, category, boxer, linked, start, end, status, note
  ["The Ring", "Heavyweight", "", "A", "A", "2010-01-01", "2010", null, "The Ring ended the list in 2010 and then resumed in 2011."],
  ["The Ring", "Heavyweight", "", "C", "C", "2011-03-01", "2012-01-01", null, null],
  ["The Ring", "Heavyweight", "", "D", "D", "2012-01-01", "2016", null, "D was stripped of the title."],
  ["The Ring", "Heavyweight", "", "E", "E", "2016-06-01", null, null, null],
  ["WBC", "Cruiserweight", "", "A", "A", "2010-02-01", "2011-02-01", null, "A died while champion."],
  ["WBC", "Cruiserweight", "", "B", "B", "2011-05-01", "2012-05-01", null, null],
  ["WBC", "Cruiserweight", "", "D", "D", "2015-02-01", null, null, null],
  ["WBA", "Welterweight", "primary champion lineage", "A", "A", "2010-03-01", "2013-03-01", null, "A vacated the title."],
  ["WBA", "Welterweight", "secondary champion lineage", "C", "C", "2010-09-01", "2012-03-01", null, "C vacated the title."],
  ["WBA", "Flyweight", "primary champion lineage", "B", "B", "1950-01-01", "1951-01-01", null, null], // the NBA's champion, before there was a WBA
  ["WBA", "Flyweight", "primary champion lineage", "F", null, "2012-01-01", "2013-01-01", null, "F vacated the title."], // linked to nobody: by name, and by age
  ["IBF", "Lightweight", "", "B", "B", "2010-05-17", "2011-04-22", null, "B vacated the title."], // the month is wrong
  ["IBF", "Lightweight", "", "C", "C", "2011-12-07", null, null, null],
];
before(async () => {
  const feed = miniFeed();
  feed.boxers = IDS.map((x) => ({ ...makeBoxer(x), name: NAME[x] ?? makeBoxer(x).name, ...(BORN[x] ? { birthDate: BORN[x] } : {}) })); feed.events = []; feed.bouts = [];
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

const line = (title: string) => L.belts(w).find((b) => b.title === title)!.reigns.map((r) => [ext.get(r.boxerId), r.start, r.how, r.end, r.endedBy]);

test("The Ring's list ends its reigns, and a champion only the list has is put between our fights", () => {
  assert.deepEqual(line("The Ring Heavyweight Champion"), [
    ["A", "2010-01-01", "first", "2010-12-31", "discontinued"],
    ["C", "2011-03-01", "listed", "2012-01-01", "lost"],
    ["D", "2012-01-01", "won", "2016-05-28", "stripped"], // over by the fight for the vacant title
    ["E", "2016-06-01", "vacant", null, null],
  ]);
  const d = L.belts(w).find((b) => b.title === "The Ring Heavyweight Champion")!.reigns;
  assert.deepEqual(d.map((r) => !!r.endYearOnly), [true, false, true, false]);
  assert.equal(d[1].boutId, null);
});

test("a champion between two of our fights, and a champion who died", () => {
  assert.deepEqual(line("WBC World Cruiserweight Champion"), [
    ["A", "2010-02-01", "first", "2011-02-01", "died"], ["B", "2011-05-01", "listed", "2012-05-01", "elsewhere"], ["D", "2015-02-01", "vacant", null, null],
  ]);
});

test("the WBA's two champions at once are said to be two", () => {
  assert.deepEqual(line("WBA World Welterweight Champion"), [["A", "2010-03-01", "first", "2010-09-01", "second"], ["C", "2010-09-01", "second", "2012-03-01", "gaveup"]]);
});

test("no champion from before there was a WBA; a name alone is matched to the fighter whose age fits", () => {
  const l = line("WBA World Flyweight Champion");
  assert.ok(l.every((r) => (r[1] as string) > "1962"), JSON.stringify(l));
  assert.ok(!l.some((r) => r[0] === "SON" && (r[1] as string) < "2024"), JSON.stringify(l));
});

test("a list with the month of the winning fight wrong still ends the reign", () => {
  assert.deepEqual(line("IBF World Lightweight Champion"), [["B", "2010-03-17", "first", "2011-04-22", "gaveup"], ["C", "2011-12-07", "vacant", null, null]]);
});

test("the corrections of round 339: a source or a kept copy, and no fight named twice", async () => {
  const fs = await import("node:fs");
  const all = JSON.parse(fs.readFileSync("data/corrections/fights.json", "utf8")) as Record<string, unknown>[];
  const mine = all.filter((x) => String(x.decided).includes("round 339"));
  assert.equal(mine.length, 20);
  for (const x of mine) assert.ok(x.keep || x.source, JSON.stringify(x));
  const names = mine.map((x) => String(x.drop ?? x.titles ?? x.cardDate));
  assert.equal(new Set(names).size, names.length);
});

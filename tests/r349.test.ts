import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { makeBoxer, miniFeed, providerOf, tempDb } from "./helpers";
import type { World } from "../lib/world";
import { BRIDGERWEIGHT, TITLE_DIVISIONS_HEAVIEST_FIRST, normalizeDivision, rankedIn, titleDivision } from "../lib/divisions";

/** Round 349: a bridgerweight title is its own line, though its fights are filed under Heavyweight. */
const cleanupDb = tempDb("r349");
after(() => cleanupDb());
let db: DatabaseSync, w: World, L: typeof import("../lib/lineage");
const ext = new Map<number, string>();
const IDS = ["A", "B", "C", "D", "E"];
/** date, winner, loser, title, weight */
const FIGHTS: [string, string, string, string, string][] = [
  ["2023-11-25", "A", "B", "WBC Interim World Bridgerweight Champion", "Heavyweight"],
  ["2024-05-24", "C", "D", "WBC World Bridgerweight Champion", "Heavyweight"],
  ["2024-06-01", "D", "E", "WBC World Heavyweight Champion", "Heavyweight"],
  ["2025-05-01", "A", "E", "WBC World Bridgerweight Champion", "Heavyweight"],
  ["2026-02-14", "B", "E", "WBA Interim World Bridgerweight Champion", "Heavyweight"],
];
const ROWS: [string, string, string, string, string | null, string, string | null, string | null, string | null][] = [
  // org, division, category, boxer, linked, start, end, status, note
  ["WBC", "Bridgerweight", "", "D", "D", "2023-04-22", "2024-05-24", null, null],
  ["WBC", "Bridgerweight", "", "C", "C", "2024-05-24", "2024-10-08", null, "C vacated the title to move up to heavyweight."],
  ["WBC", "Bridgerweight", "", "A", "A", "2024-10-08", null, null, null],
  ["WBA", "Bridgerweight", "", "E", "E", "2024-07-12", "2026-06-30", null, "WBA announced it would be discontinuing the division. It was formally discontinued on 30 June."],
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


test("the bridgerweight line is apart from the heavyweight one, and its champions follow the list", () => {
  assert.deepEqual(line("WBC World Bridgerweight Champion"), [
    ["D", "2023-04-22", "listed", "2024-05-24", "lost", 0],
    ["C", "2024-05-24", "won", "2024-10-08", "gaveup", 0],
    ["A", "2024-10-08", "raised", null, null, 1],
  ]);
  assert.deepEqual(line("WBC Interim World Bridgerweight Champion"), [["A", "2023-11-25", "first", "2024-10-08", "raised", 0]]);
  assert.deepEqual(line("WBC World Heavyweight Champion"), [["D", "2024-06-01", "first", null, null, 0]]);
  for (const b of L.belts(w)) assert.equal(b.division === BRIDGERWEIGHT, /Bridger/.test(b.title), b.title);
});

test("when the body does away with the division its interim champion goes too", () => {
  assert.deepEqual(line("WBA Interim World Bridgerweight Champion"), [["B", "2026-02-14", "first", "2026-06-30", "dropped", 0]]);
  assert.equal(L.endFromNote("The Ring discontinued awarding championships."), "discontinued", "The Ring's own stop is still said to be that");
});

test("bridgerweight is a division for titles only", async () => {
  assert.equal(normalizeDivision("Bridgerweight"), null);
  assert.equal(titleDivision("Bridgerweight"), BRIDGERWEIGHT);
  assert.equal(titleDivision("Junior Welterweight"), "Super Lightweight");
  assert.equal(titleDivision("Catchweight"), null);
  assert.equal(rankedIn(BRIDGERWEIGHT), "Heavyweight");
  assert.deepEqual(TITLE_DIVISIONS_HEAVIEST_FIRST.slice(0, 3), ["Heavyweight", "Bridgerweight", "Cruiserweight"]);
  const { beltNameAr } = await import("../lib/i18n/belts"), { tFor } = await import("../lib/i18n/dicts"); // after tempDb: a module may open the database it finds
  assert.equal(beltNameAr("WBC World Bridgerweight Champion", tFor("ar")), "لقب WBC العالمي في وزن البريدجر");
});

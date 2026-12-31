import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { miniFeed, providerOf, tempDb } from "./helpers";
import type { DatabaseSync } from "node:sqlite";
import type { FeedData } from "../lib/feed";
import { isAmateur, isBareKnuckle, isOwnRules, outOfRecords } from "../lib/bare-knuckle";
import { isExhibition } from "../lib/exhibitions";

/** Round 325: bouts on other sports' cards count unless the bout or its series is known to be in no boxing record; a single exhibition is in no count. */

const cleanup = tempDb("r325");
after(() => cleanup());
let ing: typeof import("../lib/ingest"), rec: typeof import("../lib/in-records"), res: typeof import("../lib/watch/results"), gap: typeof import("../lib/watch/gap-fill");
let db: DatabaseSync;

function feed(): FeedData {
  const f = miniFeed();
  f.events = [
    { externalId: "PRO", name: "Cotto vs. Mayorga", date: "2020-03-12", venue: "MGM Grand", city: "Las Vegas", country: "United States" },
    { externalId: "EX", name: "Holyfield vs Belfort", date: "2021-09-11", venue: "Hard Rock Live", city: "Hollywood", country: "United States" },
    { externalId: "BB", name: "Bigger's Better 1: Nicosia", date: "2010-05-07", venue: "Arena", city: "Nicosia", country: "Cyprus" },
  ];
  f.boxers = f.boxers.map((x) => x.externalId === "A" ? { ...x, name: "David Haye" } : x.externalId === "B" ? { ...x, name: "Joe Fournier" } : x);
  const bout = (id: string, ev: string, red: string, blue: string, winner: string) => ({ ...f.bouts[0], externalId: id, eventExternalId: ev, redExternalId: red, blueExternalId: blue, winnerExternalId: winner, method: "UD" as const });
  f.bouts = [bout("P1", "PRO", "A", "B", "A"), bout("X1", "EX", "A", "B", "A"), bout("S1", "BB", "B", "A", "B")];
  f.weighIns = []; f.officials = []; f.scorecards = []; f.corners = []; f.punches = [];
  return f;
}
const idOf = (ext: string) => (db.prepare("SELECT id FROM boxers WHERE external_id = ?").get(ext) as { id: number }).id;
const total = (ext: string, w: number, l: number, disputed: number) => db.prepare("UPDATE boxers SET vendor_wins = ?, vendor_losses = ?, vendor_draws = 0, record_disputed = ? WHERE external_id = ?").run(w, l, disputed, ext);

before(async () => {
  ing = await import("../lib/ingest"); rec = await import("../lib/in-records"); res = await import("../lib/watch/results"); gap = await import("../lib/watch/gap-fill");
  db = await (await import("../lib/db")).getDb();
  await ing.ingest(db, providerOf(feed()));
});

test("the name of another sport takes no bout out; two series and the newly known amateur and bare-knuckle cards do", () => {
  for (const n of ["KOK 121: Berlin", "K-1 WORLD MAX 2026 in Melbourne", "CLIP Boxing and Kickboxing", "MMAX FC: Stand & Strike 2", "Prime Show MMA 16: KON-SE-KWEN-CJE", "Art Of Kickboxing: Ultimate Boxing & Kickboxing 1",
    "WFC 191", "GeeBee Boxing Night 3", "KSI vs. Paul 2", "KSI vs Joe Weller 2", "Fury vs KSI", "Krasnodar Fight Night 2015", "Bigger Is Better", "Topdog Promotions 3"]) assert.equal(outOfRecords(n), false, n);
  assert.ok(isOwnRules("Bigger's Better 18: Riga") && isOwnRules("Bazara 0 Fight Club 3"));
  assert.ok(isBareKnuckle("Top Dog FC 7: Musaev vs. Ziyaev") && isBareKnuckle("Top Dog 24"));
  for (const n of ["Gee Bee Tournament 2007: Day 1", "Krasnodar Fight Night 2013", "KSI vs Paul"]) assert.ok(isAmateur(n), n);
});

test("the round's exhibitions are known whatever the spelling of the Polish l; the professional bouts of the same men are not", () => {
  assert.ok(isExhibition("2024-09-14", "Krzysztof Wlodarczyk", "Adrian Bleszynski") && isExhibition("2024-09-14", "Krzysztof Włodarczyk", "Adrian Błeszyński"));
  assert.ok(isExhibition("2024-12-27", "Mariusz Wach", "Lukas Fajk") && isExhibition("2021-09-11", "Vitor Belfort", "Evander Holyfield"));
  assert.equal(isExhibition("2025-09-27", "Mariusz Wach", "Piotr Cwik"), false);
});

test("a single exhibition and a bout under a series' own rules are in no record, rating or count against a total", async () => {
  const rated = (ext: string) => (db.prepare("SELECT count(*) n FROM rating_history h JOIN bouts b ON b.id = h.bout_id WHERE b.external_id = ?").get(ext) as { n: number }).n;
  assert.deepEqual([rated("P1"), rated("X1"), rated("S1")], [2, 0, 0]);
  const w = await (await import("../lib/world")).getWorld(), a = w.byId.get(idOf("A"))!, b = w.byId.get(idOf("B"))!;
  assert.deepEqual([a.wins, a.losses, b.wins, b.losses], [1, 0, 0, 1]);
  assert.equal(w.bouts.filter((x) => x.exhibition && x.method === "NC" && x.winnerId === null).length, 2);
  total("A", 1, 0, 1); total("B", 0, 1, 1);
  assert.equal(res.markExcess(db, [idOf("A")]), 0);
  assert.deepEqual(rec.clearSettledMarks(db).sort(), ["David Haye", "Joe Fournier"]);
  total("A", 3, 0, 0);
  const r = gap.recordRoom(db)("A"); assert.deepEqual("why" in r ? r.why : [r.w, r.l, r.d], [2, 0, 0]);
});

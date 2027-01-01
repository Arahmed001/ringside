import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { miniFeed, providerOf, tempDb } from "./helpers";
import type { DatabaseSync } from "node:sqlite";
import type { FeedData } from "../lib/feed";
import type { FightCorrection } from "../lib/fight-corrections";

const cleanup = tempDb("fight-corrections");
const file = path.join(os.tmpdir(), `fight-corrections-${process.pid}.json`);
process.env.FIGHT_CORRECTIONS = file;
after(() => { cleanup(); fs.rmSync(file, { force: true }); });
let fc: typeof import("../lib/fight-corrections");
let lib: { ingest: typeof import("../lib/ingest").ingest; recompute: typeof import("../lib/ingest").recomputeRatings; getDb: typeof import("../lib/db").getDb };
let db: DatabaseSync;

/** Pacquiao v Hatton as the supplier has it: the main event alone on 2 May (with a weigh-in on it) and again on 9 May with an undercard fight; a rematch a year on. */
function feed(): FeedData {
  const f = miniFeed();
  f.events = [
    { externalId: "PH-MAY2", name: "Pacquiao vs Hatton", date: "2009-05-02", venue: "MGM Grand", city: "Las Vegas", country: "United States" },
    { externalId: "PH-MAY9", name: "Pacquiao vs. Hatton", date: "2009-05-09", venue: "MGM Grand", city: "Las Vegas", country: "United States" },
    { externalId: "LATER", name: "Rematch", date: "2010-05-01", venue: "Arena", city: "Las Vegas", country: "United States" },
  ];
  const bout = (id: string, ev: string, red: string, blue: string) => ({ externalId: id, eventExternalId: ev, redExternalId: red, blueExternalId: blue, weightClass: "Lightweight", rounds: 12, winnerExternalId: red, method: "KO" as const, endRound: 2, title: null, position: 0 });
  f.boxers = [...f.boxers, { ...f.boxers[0], externalId: "C", name: "Fighter C" }, { ...f.boxers[0], externalId: "D", name: "Fighter D" }];
  f.bouts = [bout("PH-2", "PH-MAY2", "A", "B"), bout("PH-9", "PH-MAY9", "A", "B"), bout("UNDER", "PH-MAY9", "C", "D"), bout("REMATCH", "LATER", "A", "B")];
  f.weighIns = [{ boutExternalId: "PH-9", boxerExternalId: "A", officialLb: 140, limitLb: 140, madeWeight: true }, { boutExternalId: "PH-2", boxerExternalId: "B", officialLb: 138, limitLb: 140, madeWeight: true }];
  f.officials = []; f.scorecards = []; f.corners = []; f.punches = [];
  return f;
}
const PH: FightCorrection[] = [
  { drop: "PH-9", keep: "PH-2", reason: "the 9 May copy of Pacquiao v Hatton", decided: "owner, 2026-12-18" },
  { moveCard: { from: "PH-MAY9", to: "PH-MAY2" }, reason: "the rest of the misdated card moves to 2 May", decided: "owner, 2026-12-18" },
];
const fightsOf = (ext: string) => (db.prepare("SELECT count(*) n FROM bouts b JOIN boxers x ON x.id IN (b.red_id, b.blue_id) WHERE x.external_id = ?").get(ext) as { n: number }).n;
const ratingsOf = (ext: string) => (db.prepare("SELECT count(*) n FROM rating_history h JOIN boxers x ON x.id = h.boxer_id WHERE x.external_id = ?").get(ext) as { n: number }).n;

before(async () => {
  fc = await import("../lib/fight-corrections");
  const ing = await import("../lib/ingest");
  lib = { ingest: ing.ingest, recompute: ing.recomputeRatings, getDb: (await import("../lib/db")).getDb };
  db = await lib.getDb();
});

test("a copy goes, what hangs on it moves to the copy kept, a misdated card is folded in; again changes nothing", async () => {
  fs.writeFileSync(file, "[]");
  // the load itself merges the two copies (a week apart, the same result): the lower id is kept, the 9 May copy's weigh-in moves to it
  await lib.ingest(db, providerOf(feed()));
  assert.equal(fightsOf("A"), 2); assert.equal(ratingsOf("A"), 2, "the copy is not counted twice");
  assert.equal(db.prepare("SELECT 1 x FROM bouts WHERE external_id = 'PH-9'").get(), undefined);
  // the misdated card is a person's decision
  const r = fc.applyFightCorrections(db, PH);
  lib.recompute(db);
  assert.deepEqual({ ...r }, { dropped: 0, cardsMoved: 1, fightsMoved: 1, resultsSet: 0, cardsRedated: 0, cardsPlaced: 0, notHeld: 0, touched: [], waiting: [] }, "the copy is already gone; the card moves");
  assert.equal(fightsOf("A"), 2); assert.equal(ratingsOf("A"), 2);
  const card = (db.prepare("SELECT e.external_id ext, e.date FROM bouts b JOIN events e ON e.id = b.event_id WHERE b.external_id = 'UNDER'").get() as { ext: string; date: string });
  assert.deepEqual({ ...card }, { ext: "PH-MAY2", date: "2009-05-02" });
  assert.equal(db.prepare("SELECT 1 x FROM events WHERE external_id = 'PH-MAY9'").get(), undefined);
  const weights = db.prepare("SELECT x.external_id who, w.official_lb lb FROM weigh_ins w JOIN bouts b ON b.id = w.bout_id JOIN boxers x ON x.id = w.boxer_id WHERE b.external_id = 'PH-2' ORDER BY who").all() as { who: string; lb: number }[];
  assert.deepEqual(weights.map((w) => [w.who, w.lb]), [["A", 140], ["B", 138]], "the dropped copy's weigh-in moved to the kept one");
  assert.deepEqual({ ...fc.applyFightCorrections(db, PH) }, { dropped: 0, cardsMoved: 0, fightsMoved: 0, resultsSet: 0, cardsRedated: 0, cardsPlaced: 0, notHeld: 0, touched: [], waiting: [] }, "applied twice: nothing more");
  assert.equal(fc.findDuplicateFights(db, 7).length, 0);
});

test("every load and update applies the file: the supplier sending the copy again does not bring it back", async () => {
  fs.writeFileSync(file, JSON.stringify(PH));
  await lib.ingest(db, providerOf(feed()));
  assert.equal(db.prepare("SELECT 1 x FROM bouts WHERE external_id = 'PH-9'").get(), undefined);
  assert.equal(db.prepare("SELECT 1 x FROM events WHERE external_id = 'PH-MAY9'").get(), undefined);
  assert.equal(fightsOf("A"), 2); assert.equal(ratingsOf("A"), 2);
});

test("the only copy is never removed; the report lists the pair until it is fixed and says when the file covers it", async () => {
  const lone = fc.applyFightCorrections(db, [{ drop: "REMATCH", keep: "NOT-HERE", reason: "a copy whose partner is missing", decided: "owner, 2026-12-18" }]);
  assert.equal(lone.dropped, 0); assert.match(lone.waiting[0], /REMATCH.*NOT-HERE.*not in this database/);
  assert.ok(db.prepare("SELECT 1 x FROM bouts WHERE external_id = 'REMATCH'").get());
  fs.writeFileSync(file, "[]");
  // copies no result tells apart come back (a week apart, neither settled): the load leaves them, the report lists them
  const f = feed();
  f.bouts = f.bouts.map((b) => (b.externalId.startsWith("PH-") ? { ...b, winnerExternalId: null, method: null, endRound: null } : b));
  await lib.ingest(db, providerOf(f));
  const pairs = fc.findDuplicateFights(db, 7);
  assert.equal(pairs.length, 1, "the 2010 rematch is a year away: not listed");
  assert.deepEqual(pairs[0].copies.map((c) => c.date).sort(), ["2009-05-02", "2009-05-09"]);
  assert.deepEqual(pairs[0].copies.map((c) => c.result), ["no result", "no result"]);
  assert.equal(pairs[0].corrected, false);
  assert.equal(fc.findDuplicateFights(db, 7, PH)[0].corrected, true);
  assert.ok(pairs[0].copies.some((c) => c.attached.weigh_ins === 1));
});

test("entries are checked before anything is applied; the committed file is valid", () => {
  const ok = { reason: "a reason long enough", decided: "owner, 2026-12-18" };
  assert.match(fc.correctionProblems({ ...ok, drop: "x1" }).join(), /drop and keep go together/);
  assert.match(fc.correctionProblems({ ...ok, drop: "x1", keep: "x1" }).join(), /same fight/);
  assert.match(fc.correctionProblems({ ...ok }).join(), /needs drop\/keep, moveCard, result, cardDate, dateChecked, cardPlace, notHeld, titles, scores, referee or remove/);
  assert.match(fc.correctionProblems({ drop: "x1", keep: "x2", reason: "short", decided: "" }).join(), /reason is required.*decided/);
  fs.writeFileSync(file, JSON.stringify([{ drop: "x1", reason: "a reason long enough", decided: "owner, 2026-12-18" }]));
  assert.throws(() => fc.loadFightCorrections(), /entry 1: drop and keep go together/);
  const committed = fc.loadFightCorrections(path.join(process.cwd(), "data", "corrections", "fights.json"));
  assert.ok(committed.length >= 3);
});

test("copies that come in on different nights are merged by the importer's rule; copies it cannot settle are left", async () => {
  fs.writeFileSync(file, "[]");
  const night = (bouts: FeedData["bouts"], events: FeedData["events"]) => { const f = feed(); f.bouts = bouts; f.events = events; f.weighIns = []; return f; };
  const ev = (id: string, date: string) => ({ externalId: id, name: id, date, venue: "Arena", city: "Amsterdam", country: "Netherlands" });
  const b = (id: string, e: string, red: string, blue: string, result: boolean, winner?: string) => ({ externalId: id, eventExternalId: e, redExternalId: red, blueExternalId: blue, weightClass: "Lightweight", rounds: 8, winnerExternalId: result ? winner ?? red : null, method: result ? "TKO" as const : null, endRound: result ? 3 : null, title: null, position: 0 });
  // night 1: Morejon v Kyakonye with the result, and three pairs' first copies
  await lib.ingest(db, providerOf(night([b("MK-1", "AMS", "A", "B", true), b("NR-1", "N1", "C", "D", false), b("WK-1", "W1", "A", "C", false), b("DIS-1", "W1", "B", "D", true)],
    [ev("AMS", "2026-10-12"), ev("N1", "2026-03-14"), ev("W1", "2026-07-24"), ev("W3", "2026-07-27"), ev("N2", "2026-03-21")])));
  // night 2: the same card again with no result; a no-result copy a week on; a copy three days on that has the result; a copy whose winner differs
  await lib.ingest(db, providerOf(night([b("MK-2", "AMS", "A", "B", false), b("NR-2", "N2", "C", "D", false), b("WK-2", "W3", "A", "C", true), b("DIS-2", "W3", "B", "D", true, "D")],
    [ev("AMS", "2026-10-12"), ev("N1", "2026-03-14"), ev("W1", "2026-07-24"), ev("W3", "2026-07-27"), ev("N2", "2026-03-21")])));
  const has = (ext: string) => !!db.prepare("SELECT 1 x FROM bouts WHERE external_id = ?").get(ext);
  assert.deepEqual(["MK-1", "MK-2"].map(has), [true, false], "same card, one with the result: that one is kept");
  assert.deepEqual(["WK-1", "WK-2"].map(has), [false, true], "three days apart, one with a result: the copy with the result is kept");
  assert.deepEqual(["NR-1", "NR-2"].map(has), [true, true], "a week apart, no result on either: which date is right is not known");
  assert.deepEqual(["DIS-1", "DIS-2"].map(has), [true, true], "different winners: nothing believed, both left for a person");
  assert.equal(fc.mergeStoredDuplicates(db).length, 0, "a second pass finds nothing more");
});

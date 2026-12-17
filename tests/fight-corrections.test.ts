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
  await lib.ingest(db, providerOf(feed()));
  assert.equal(fightsOf("A"), 3); assert.equal(ratingsOf("A"), 3, "the copy counts twice before");
  const r = fc.applyFightCorrections(db, PH);
  lib.recompute(db);
  assert.deepEqual({ ...r }, { dropped: 1, cardsMoved: 1, fightsMoved: 1, waiting: [] });
  assert.equal(fightsOf("A"), 2); assert.equal(ratingsOf("A"), 2);
  const card = (db.prepare("SELECT e.external_id ext, e.date FROM bouts b JOIN events e ON e.id = b.event_id WHERE b.external_id = 'UNDER'").get() as { ext: string; date: string });
  assert.deepEqual({ ...card }, { ext: "PH-MAY2", date: "2009-05-02" });
  assert.equal(db.prepare("SELECT 1 x FROM events WHERE external_id = 'PH-MAY9'").get(), undefined);
  const weights = db.prepare("SELECT x.external_id who, w.official_lb lb FROM weigh_ins w JOIN bouts b ON b.id = w.bout_id JOIN boxers x ON x.id = w.boxer_id WHERE b.external_id = 'PH-2' ORDER BY who").all() as { who: string; lb: number }[];
  assert.deepEqual(weights.map((w) => [w.who, w.lb]), [["A", 140], ["B", 138]], "the dropped copy's weigh-in moved to the kept one");
  assert.deepEqual({ ...fc.applyFightCorrections(db, PH) }, { dropped: 0, cardsMoved: 0, fightsMoved: 0, waiting: [] }, "applied twice: nothing more");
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
  await lib.ingest(db, providerOf(feed())); // the copies come back with no corrections
  const pairs = fc.findDuplicateFights(db, 7);
  assert.equal(pairs.length, 1, "the 2010 rematch is a year away: not listed");
  assert.deepEqual(pairs[0].copies.map((c) => c.date).sort(), ["2009-05-02", "2009-05-09"]);
  assert.equal(pairs[0].corrected, false);
  assert.equal(fc.findDuplicateFights(db, 7, PH)[0].corrected, true);
  assert.ok(pairs[0].copies.some((c) => c.attached.weigh_ins === 1));
});

test("entries are checked before anything is applied; the committed file is valid", () => {
  const ok = { reason: "a reason long enough", decided: "owner, 2026-12-18" };
  assert.match(fc.correctionProblems({ ...ok, drop: "x1" }).join(), /drop and keep go together/);
  assert.match(fc.correctionProblems({ ...ok, drop: "x1", keep: "x1" }).join(), /same fight/);
  assert.match(fc.correctionProblems({ ...ok }).join(), /needs drop\/keep or moveCard/);
  assert.match(fc.correctionProblems({ drop: "x1", keep: "x2", reason: "short", decided: "" }).join(), /reason is required.*decided/);
  fs.writeFileSync(file, JSON.stringify([{ drop: "x1", reason: "a reason long enough", decided: "owner, 2026-12-18" }]));
  assert.throws(() => fc.loadFightCorrections(), /entry 1: drop and keep go together/);
  const committed = fc.loadFightCorrections(path.join(process.cwd(), "data", "corrections", "fights.json"));
  assert.ok(committed.length >= 3);
});

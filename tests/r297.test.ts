import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { miniFeed, providerOf, tempDb } from "./helpers";
import type { DatabaseSync } from "node:sqlite";
import type { FeedData } from "../lib/feed";
import { isBareKnuckle } from "../lib/bare-knuckle";
import { correctionProblems, type FightCorrection } from "../lib/fight-corrections";

const cleanup = tempDb("r297");
after(() => cleanup());
let fc: typeof import("../lib/fight-corrections");
let st: typeof import("../lib/corrections-status");
let ing: typeof import("../lib/ingest");
let db: DatabaseSync;

/** A boxing win for A over B, then a bare-knuckle loss of A to C on a BKFC card. */
function feed(): FeedData {
  const f = miniFeed();
  f.events = [
    { externalId: "BOX", name: "Rios vs. Chaves", date: "2014-08-02", venue: "Cosmopolitan", city: "Las Vegas", country: "United States" },
    { externalId: "BKFC", name: "BKFC 6: Malignaggi vs. Lobov", date: "2019-06-22", venue: "Arena", city: "Tampa", country: "United States" },
  ];
  f.boxers = [...f.boxers, { ...f.boxers[0], externalId: "C", name: "Fighter C" }];
  const bout = (id: string, ev: string, red: string, blue: string, winner: string, method: "UD" | "KO") =>
    ({ externalId: id, eventExternalId: ev, redExternalId: red, blueExternalId: blue, weightClass: "Welterweight", rounds: 12, winnerExternalId: winner, method, endRound: 12, title: null, position: 0 });
  f.bouts = [bout("RCX", "BOX", "B", "A", "B", "UD"), bout("BK", "BKFC", "C", "A", "C", "UD")];
  f.weighIns = []; f.officials = []; f.scorecards = []; f.corners = []; f.punches = [];
  return f;
}

before(async () => {
  fc = await import("../lib/fight-corrections");
  st = await import("../lib/corrections-status");
  ing = await import("../lib/ingest");
  db = await (await import("../lib/db")).getDb();
  await ing.ingest(db, providerOf(feed()));
});

test("round 297: bare-knuckle cards are known by their name; a gloved card is boxing", () => {
  assert.equal(isBareKnuckle("BKFC 6: Malignaggi vs. Lobov"), true);
  assert.equal(isBareKnuckle("BKFC: Knuckle Mania 4"), true);
  assert.equal(isBareKnuckle("BYB 30: Cardiff Brawl"), true);
  assert.equal(isBareKnuckle("Bare Knuckle Boxing: Night One"), true);
  assert.equal(isBareKnuckle("The Road to BKFC: Gloved Edition"), false);
  assert.equal(isBareKnuckle("Rios vs. Chaves"), false);
  assert.equal(isBareKnuckle("Bybee vs. Smith"), false);
  assert.equal(isBareKnuckle(null), false);
});

test("round 297: a bare-knuckle bout is in no rating", () => {
  ing.recomputeRatings(db);
  const rated = (ext: string) => (db.prepare("SELECT count(*) n FROM rating_history h JOIN bouts b ON b.id = h.bout_id WHERE b.external_id = ?").get(ext) as { n: number }).n;
  assert.equal(rated("RCX"), 2);
  assert.equal(rated("BK"), 0);
});

const RIOS: FightCorrection = { result: "RCX", winner: "A", method: "DQ", endRound: 9, roundTime: "1:26", source: "https://en.wikipedia.org/wiki/Brandon_R%C3%ADos",
  reason: "Chaves was disqualified in round 9", decided: "owner, 2026-12-28" };

test("round 297: a result entry is checked", () => {
  assert.deepEqual(correctionProblems(RIOS), []);
  assert.match(correctionProblems({ ...RIOS, method: "WIN" }).join(), /result needs a method/);
  assert.match(correctionProblems({ ...RIOS, winner: "draw" }).join(), /a draw or no contest/);
  assert.match(correctionProblems({ ...RIOS, method: "DRAW" }).join(), /a draw or no contest/);
  assert.deepEqual(correctionProblems({ ...RIOS, winner: "draw", method: "DRAW" }), []);
  assert.match(correctionProblems({ ...RIOS, source: "http://x" }).join(), /source page/);
  assert.match(correctionProblems({ ...RIOS, endRound: 0 }).join(), /endRound/);
  assert.match(correctionProblems({ ...RIOS, roundTime: "86s" }).join(), /roundTime/);
  assert.match(correctionProblems({ ...RIOS, drop: "X", keep: "Y" }).join(), /one change per entry/);
});

test("round 297: a result entry sets the winner, method, round and time once; the status follows", () => {
  const row = () => ({ ...(db.prepare("SELECT x.external_id w, b.method, b.end_round r, b.round_time t, b.rounds n FROM bouts b LEFT JOIN boxers x ON x.id = b.winner_id WHERE b.external_id = 'RCX'").get() as object) });
  assert.equal(st.correctionsStatus(db, { fights: [RIOS], fighters: [] })[0].state, "pending");
  const r = fc.applyFightCorrections(db, [RIOS]);
  assert.equal(r.resultsSet, 1);
  assert.deepEqual(row(), { w: "A", method: "DQ", r: 9, t: "1:26", n: 12 }, "the scheduled rounds stay");
  assert.equal(fc.applyFightCorrections(db, [RIOS]).resultsSet, 0, "again: nothing more");
  assert.equal(st.correctionsStatus(db, { fights: [RIOS], fighters: [] })[0].state, "applied");
  const wrong = fc.applyFightCorrections(db, [{ ...RIOS, winner: "C", method: "KO" }]);
  assert.equal(wrong.resultsSet, 0); assert.match(wrong.waiting.join(), /not in this fight/);
  assert.equal(st.correctionsStatus(db, { fights: [{ ...RIOS, result: "GONE" }], fighters: [] })[0].state, "nothing to do");
});

test("round 297: the committed corrections load", () => {
  const list = fc.loadFightCorrections();
  assert.ok(list.some((c) => c.result === "bda-b-69a4800996070df80d8bdfa9" && c.method === "DQ" && c.endRound === 9));
  assert.ok(list.some((c) => c.drop === "bda-b-671cd32f3012a998846ec399"));
});

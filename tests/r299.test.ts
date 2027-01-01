import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { miniFeed, providerOf, tempDb } from "./helpers";
import type { DatabaseSync } from "node:sqlite";
import type { FeedData } from "../lib/feed";
import { isBareKnuckle, isTeamCombat, outOfRecords } from "../lib/bare-knuckle";
import { notInProRecord } from "../lib/unconfirmed-fights";
import { correctionProblems, type FightCorrection } from "../lib/fight-corrections";

/** Round 299: BKB cards are bare knuckle, Team Combat League bouts leave records, the unconfirmed report leaves out amateur and other-sport cards,
 *  and a fights.json `cardDate` entry corrects a card's date. */

const cleanup = tempDb("r299");
after(() => cleanup());
let fc: typeof import("../lib/fight-corrections");
let st: typeof import("../lib/corrections-status");
let ing: typeof import("../lib/ingest");
let db: DatabaseSync;

function feed(): FeedData {
  const f = miniFeed();
  f.events = [
    { externalId: "BOX", name: "Cotto vs. Mayorga", date: "2011-03-10", venue: "MGM Grand", city: "Las Vegas", country: "United States" },
    { externalId: "TCL", name: "TCL 1: Week 4", date: "2023-04-27", venue: "Mohegan Sun", city: "Uncasville", country: "United States" },
  ];
  const bout = (id: string, ev: string, red: string, blue: string, winner: string) =>
    ({ externalId: id, eventExternalId: ev, redExternalId: red, blueExternalId: blue, weightClass: "Heavyweight", rounds: 3, winnerExternalId: winner, method: "UD" as const, endRound: 3, title: null, position: 0 });
  f.bouts = [bout("CM1", "BOX", "A", "B", "A"), bout("TC1", "TCL", "B", "A", "B")];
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

test("round 299: BKB cards are bare knuckle; Team Combat League cards are out of records; other names stay in", () => {
  assert.equal(isBareKnuckle("BKB 45: Connelly vs. Reffel"), true);
  assert.equal(isBareKnuckle("BKB Lockdown 2: Sweeney vs. Pearce"), true);
  assert.equal(isBareKnuckle("Mohammad vs. Quaye"), false);
  assert.equal(isTeamCombat("TCL 1: Week 4"), true);
  assert.equal(isTeamCombat("TCL 1: Mega Brawl"), true);
  assert.equal(isTeamCombat("Team Combat League: Finals"), true);
  assert.equal(isTeamCombat("Tclark vs. Smith"), false);
  assert.equal(outOfRecords("TCL 1: Semi-Finals"), true);
  assert.equal(outOfRecords("BKFC 6: Malignaggi vs. Lobov"), true);
  assert.equal(outOfRecords("Cotto vs. Mayorga"), false);
});

test("round 299: a Team Combat League bout is in no rating, and the bout page labels it", () => {
  ing.recomputeRatings(db);
  const rated = (ext: string) => (db.prepare("SELECT count(*) n FROM rating_history h JOIN bouts b ON b.id = h.bout_id WHERE b.external_id = ?").get(ext) as { n: number }).n;
  assert.equal(rated("CM1"), 2);
  assert.equal(rated("TC1"), 0);
  const world = fs.readFileSync(path.join(process.cwd(), "lib/world.ts"), "utf8");
  assert.match(world, /const exhibition = isExhibition\(ev\.date, red\.name, blue\.name\) \|\| bareKnuckle \|\| teamCombat\b/);
  assert.match(fs.readFileSync(path.join(process.cwd(), "lib/off-record.ts"), "utf8"), /"teamCombat" \? t\("Team Combat League"\)/);
});

test("round 299: the unconfirmed report leaves out amateur tournaments and other combat sports, not pro cards named for a memorial", () => {
  assert.equal(notInProRecord("2025 World Boxing Championships: Day 2"), "amateur");
  assert.equal(notInProRecord("2025 IBA Men's World Boxing Championships: Day 6"), "amateur");
  assert.equal(notInProRecord("2026 Panamerican Elite Continental Championships: Day 4"), "amateur");
  assert.equal(notInProRecord("World Boxing Cup Guiyang 2026: Finals"), "amateur");
  assert.equal(notInProRecord("2025 SEA Games: Boxing Finals"), "amateur");
  assert.equal(notInProRecord("Akhmat-Khadzhi Kadyrov Memorial 2019: Day 1"), "amateur");
  assert.equal(notInProRecord("Cuba vs. Mexico"), "amateur");
  assert.equal(notInProRecord("Bigger's Better 1: Nicosia"), "other sport");
  assert.equal(notInProRecord("Bazara 0 Fight Club 2"), "other sport");
  assert.equal(notInProRecord("Silesian MMA 17: Summer Edition"), null, "round 325: a fight on an MMA card counts, so it is listed");
  assert.equal(notInProRecord("Fritz Sdunek Memorial"), null);
  assert.equal(notInProRecord("Memorial Day Weekend Bash"), null);
  assert.equal(notInProRecord("Hard Hitting Championships"), null);
  assert.equal(notInProRecord("Mohammad vs. Quaye"), null);
});

const COTTO: FightCorrection = { cardDate: "BOX", from: "2011-03-10", to: "2011-03-12", source: "https://en.wikipedia.org/wiki/Miguel_Cotto",
  reason: "Cotto v Mayorga was on 12 March 2011", decided: "owner, 2026-12-28" };

test("round 299: a cardDate entry is checked", () => {
  assert.deepEqual(correctionProblems(COTTO), []);
  assert.match(correctionProblems({ ...COTTO, to: "12 March 2011" }).join(), /from and to dates/);
  assert.match(correctionProblems({ ...COTTO, to: "2011-03-10" }).join(), /the same date/);
  assert.match(correctionProblems({ ...COTTO, source: "http://x" }).join(), /source page/);
  assert.match(correctionProblems({ ...COTTO, cardDate: "a b" }).join(), /cardDate must be an id/);
  assert.match(correctionProblems({ ...COTTO, result: "CM1" }).join(), /one change per entry/);
  assert.match(correctionProblems({ reason: "nothing to change here", decided: "owner, 2026-12-28" }).join(), /drop\/keep, moveCard, result, cardDate, dateChecked, cardPlace, notHeld, titles, scores, referee or remove/);
});

test("round 299: a cardDate entry changes the card's date once, never a card dated otherwise; the status follows", () => {
  const date = () => (db.prepare("SELECT date FROM events WHERE external_id = 'BOX'").get() as { date: string }).date;
  assert.equal(st.correctionsStatus(db, { fights: [COTTO], fighters: [] })[0].state, "pending");
  assert.equal(fc.applyFightCorrections(db, [COTTO]).cardsRedated, 1);
  assert.equal(date(), "2011-03-12");
  assert.equal(fc.applyFightCorrections(db, [COTTO]).cardsRedated, 0, "again: nothing more");
  assert.equal(st.correctionsStatus(db, { fights: [COTTO], fighters: [] })[0].state, "applied");
  db.exec("UPDATE events SET date = '2011-03-11' WHERE external_id = 'BOX'"); // the supplier redates it itself
  const r = fc.applyFightCorrections(db, [COTTO]);
  assert.equal(r.cardsRedated, 0); assert.match(r.waiting.join(), /dated 2011-03-11, not 2011-03-10/);
  assert.equal(date(), "2011-03-11", "a third date is left alone");
  assert.equal(st.correctionsStatus(db, { fights: [COTTO], fighters: [] })[0].state, "waiting");
  assert.equal(st.correctionsStatus(db, { fights: [{ ...COTTO, cardDate: "GONE" }], fighters: [] })[0].state, "nothing to do");
});

test("round 299: the committed card dates load", () => {
  const dates = fc.loadFightCorrections().filter((c) => c.cardDate && c.decided === "owner, 2026-12-28");
  assert.equal(dates.length, 7);
  assert.ok(dates.some((c) => c.cardDate === "bda-e-69621e7769fe8e5d3fd1b5cf" && c.from === "2011-03-10" && c.to === "2011-03-12"));
  assert.ok(dates.every((c) => c.source?.startsWith("https://en.wikipedia.org/wiki/")));
});

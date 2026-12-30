import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { likeCards } from "../lib/card-twins";
import { applyFightCorrections, correctionProblems, loadFightCorrections, movedCards, type FightCorrection } from "../lib/fight-corrections";
import { replayHistory } from "../lib/watch/history";

/** Round 315: production's 20 cards held twice, the Wikipedia fights put on the supplier's card (and kept there by a replay), and split cards with no fighter in common. */

const WIKI = "wikipedia:event:2023-02-18:f1:f2";
function world() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, wikipedia_title TEXT, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, round_time TEXT, position INT, status TEXT);
    INSERT INTO boxers (id, external_id, name) VALUES (1,'f1','Cheavon Clarke'),(2,'f2','Israel Duffus'),(3,'f3','Dec Spelman'),(4,'f4','Four'),(5,'f5','Five'),(6,'f6','Six'),(7,'f7','Seven');
    INSERT INTO events VALUES (1,'wood-lara','Wood vs. Lara','2023-02-18','Nottingham Arena','Nottingham','England');
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, status) VALUES (1,'v1',1,1,3,'cancelled');`);
  return db;
}
const accounts = () => {
  const acc = new DatabaseSync(":memory:");
  acc.exec("CREATE TABLE proposals (id INTEGER PRIMARY KEY, source TEXT, status TEXT, kind TEXT, target_key TEXT, new_json TEXT, evidence_json TEXT)");
  acc.prepare("INSERT INTO proposals (source, status, kind, target_key, new_json, evidence_json) VALUES ('wikipedia:history','approved','fight_added','k','{}',?)").run(JSON.stringify({ apply: {
    eventExternalId: WIKI, redExternalId: "f1", blueExternalId: "f2", winnerExternalId: "f1", method: "UD", endRound: 10, rounds: 10, weightClass: "Cruiserweight",
    newCard: { externalId: WIKI, name: "Cheavon Clarke vs. Israel Duffus", date: "2023-02-18", venue: "Nottingham Arena", city: "Nottingham", country: "England" } } }));
  return acc;
};
const move: FightCorrection = { moveCard: { from: WIKI, to: "wood-lara" }, reason: "the same night at the same place", decided: "owner, 2026-12-30" };
const held = (db: DatabaseSync) => ({ cards: (db.prepare("SELECT count(*) n FROM events").get() as { n: number }).n,
  on: (db.prepare("SELECT e.external_id x FROM bouts b JOIN events e ON e.id = b.event_id WHERE b.external_id LIKE 'wikipedia:%'").all() as { x: string }[]).map((r) => r.x) });

test("round 315: a card made for a Wikipedia fight can be merged into the supplier's; other ids keep the strict form", () => {
  assert.deepEqual(correctionProblems(move), []);
  assert.ok(correctionProblems({ ...move, moveCard: { from: "wood-lara", to: WIKI } }).length, "never into a Wikipedia card");
  assert.ok(correctionProblems({ ...move, moveCard: { from: "a:b", to: "wood-lara" } }).length);
});

test("round 315: a replay leaves a merged Wikipedia fight on the supplier's card, and puts it there after a load", () => {
  const db = world(), acc = accounts(), moved = movedCards([move]);
  assert.equal(replayHistory(db, acc).applied, 1);
  assert.deepEqual(held(db), { cards: 2, on: [WIKI] }, "as before round 315: a card of its own");
  applyFightCorrections(db, [move]);
  assert.deepEqual(held(db), { cards: 1, on: ["wood-lara"] });
  assert.deepEqual(replayHistory(db, acc, moved), { applied: 0, alreadyThere: 1, skipped: 0 });
  assert.deepEqual(held(db), { cards: 1, on: ["wood-lara"] }, "no empty card is made");
  const loaded = world(); // the database loaded again: the fight and its card are gone
  assert.equal(replayHistory(loaded, acc, moved).applied, 1);
  assert.deepEqual(held(loaded), { cards: 1, on: ["wood-lara"] });
  const without = world(); without.exec("DELETE FROM bouts; DELETE FROM events");
  assert.equal(replayHistory(without, acc, moved).applied, 1);
  assert.deepEqual(held(without), { cards: 1, on: [WIKI] }, "the supplier's card not held: a card of its own, as approved");
});

test("round 315: cards:twins --like finds an undercard and main event split with no fighter in common", () => {
  const db = world();
  db.exec(`INSERT INTO events VALUES (2,'a','Canelo vs. Trout','2013-04-20','Alamodome','San Antonio','United States'),(3,'b','Trout vs Alvarez','2013-04-20','Alamodome','San Antonio','United States'),
    (4,'c','Broner vs. Vargas','2018-04-21','Barclays Center','Brooklyn','United States'),(5,'d','Vargas vs. Vazquez','2018-04-21','Kings Theatre','Brooklyn','United States'),
    (6,'e','Fight Night','2013-04-20','Alamodome','San Antonio','United States'),(7,'g','Trout vs. Seven','2013-04-20','Hall','Dallas','United States');
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id) VALUES (2,'2',2,1,2),(3,'3',3,4,5),(4,'4',4,1,2),(5,'5',5,4,5),(6,'6',6,6,7),(7,'7',7,6,7);`);
  assert.deepEqual(likeCards(db).map((x) => [x.a.ext, x.b.ext, x.sameVenue]), [["a", "b", true], ["c", "d", false]]);
  db.exec("INSERT INTO bouts (id, external_id, event_id, red_id, blue_id) VALUES (8,'8',3,1,5)");
  assert.deepEqual(likeCards(db).map((x) => x.a.ext), ["c"], "a fighter on both: the other list's pair");
});

test("round 315: the committed entries", () => {
  const mine = loadFightCorrections().filter((c) => c.decided.includes("round 315"));
  const n = (k: keyof FightCorrection) => mine.filter((c) => c[k] !== undefined).length;
  assert.deepEqual([n("moveCard"), n("drop"), n("cardDate"), n("dateChecked")], [20, 1, 9, 9]);
  const moves = mine.filter((c) => c.moveCard).map((c) => c.moveCard!), from = new Set(moves.map((m) => m.from));
  assert.equal(from.size, 20);
  assert.ok(moves.every((m) => !from.has(m.to)), "no card is moved onto one that goes");
  assert.equal(moves.filter((m) => m.from.startsWith("wikipedia:event:")).length, 4);
  for (const c of mine.filter((x) => x.cardDate)) assert.equal(Date.parse(c.to!) - Date.parse(c.from!), 86400000, `${c.cardDate}: a day later`);
  const merges = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "corrections", "fighters.json"), "utf8")) as Record<string, string>[];
  assert.deepEqual(merges.filter((e) => String(e.decided).includes("round 315")).map((e) => [e.merge, e.into]), [["bda-f-6967799a4dc89af5dc6bfeaf", "bda-f-6715fc1faf69bb50508b7b10"]]);
});

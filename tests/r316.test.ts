import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { headlineFirst } from "../lib/card-order";
import { applyFightCorrections, loadFightCorrections, type FightCorrection } from "../lib/fight-corrections";

/** Round 316: the split cards at one venue (production's cards:twins --like), a merge that keeps the poster, and full Spanish names on a card. */

const world = () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, poster_url TEXT, promoter_org_id INT, broadcaster TEXT, attendance INT, broadcaster_org_id INT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, status TEXT);
    INSERT INTO events VALUES (1,'under','Canelo vs. Trout','2013-04-20','Alamodome','San Antonio','United States','under.jpg',7,'Showtime',100,3),
      (2,'main','Trout vs Alvarez','2013-04-20','Alamodome','San Antonio','United States',NULL,NULL,NULL,NULL,NULL),
      (3,'main2','Trout vs Alvarez','2013-04-20','Alamodome','San Antonio','United States','main.jpg',NULL,'HBO',NULL,NULL);
    INSERT INTO bouts VALUES (1,'b1',1,1,2,NULL),(2,'b2',2,3,4,NULL),(3,'b3',3,5,6,NULL);`);
  return db;
};
const move = (to: string): FightCorrection => ({ moveCard: { from: "under", to }, reason: "one night, one card", decided: "owner, 2026-12-30" });
const card = (db: DatabaseSync, ext: string) => ({ ...(db.prepare("SELECT name, poster_url p, promoter_org_id o, broadcaster b, broadcaster_org_id bo, attendance a FROM events WHERE external_id = ?").get(ext) as object) });

test("round 316: a merged card keeps what only the other card held", () => {
  const db = world();
  assert.equal(applyFightCorrections(db, [move("main")]).fightsMoved, 1);
  assert.deepEqual(card(db, "main"), { name: "Trout vs Alvarez", p: "under.jpg", o: 7, b: "Showtime", bo: 3, a: 100 });
  assert.equal((db.prepare("SELECT count(*) n FROM events WHERE external_id = 'under'").get() as { n: number }).n, 0);
});

test("round 316: nothing the kept card holds is changed, and a broadcaster never gets the other's page", () => {
  const db = world();
  applyFightCorrections(db, [move("main2")]);
  assert.deepEqual(card(db, "main2"), { name: "Trout vs Alvarez", p: "main.jpg", o: 7, b: "HBO", bo: null, a: 100 });
});

test("round 316: a full Spanish name is found by the father's surname", () => {
  const names: Record<number, string> = { 1: "Julian Williams", 2: "Jeison Manuel Rosario Bastardo", 3: "Chris Colbert", 4: "Jezzrel Corrales", 5: "Oscar De La Hoya", 6: "Ana Maria De La Cruz" };
  const list = [{ redId: 3, blueId: 4 }, { redId: 1, blueId: 2 }];
  assert.equal(headlineFirst("Williams vs. Rosario", list, (i) => names[i])[0].blueId, 2);
  assert.equal(headlineFirst("Williams vs La Something", [{ redId: 3, blueId: 4 }, { redId: 1, blueId: 6 }], (i) => names[i])[0].redId, 3, "a particle is no surname");
});

test("round 316: the 226 merges, none onto a card that goes", () => {
  const all = loadFightCorrections().filter((c) => c.moveCard), mine = all.filter((c) => c.decided.includes("round 316")).map((c) => c.moveCard!);
  assert.equal(mine.length, 226);
  assert.equal(mine.filter((m) => m.from.startsWith("wikipedia:event:")).length, 33);
  const from = all.map((c) => c.moveCard!.from);
  assert.equal(new Set(from).size, from.length, "each card goes once");
  assert.ok(all.every((c) => !from.includes(c.moveCard!.to)), "no card is moved onto one that goes");
});

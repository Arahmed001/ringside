import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { correctionsStatus } from "../lib/corrections-status";
import { applyFightCorrections, correctionProblems, type FightCorrection } from "../lib/fight-corrections";
import { applyReferee, refereeCategory, refereeIn, withoutOtherFights } from "../lib/watch/fight-referee";

const two = ["Héctor Camacho", "Julio César Chávez"];
const card = `The fight was for the title.
==Fight details==
===Nunn vs. Córdoba===
Referee [[Mills Lane]] would deduct a point from Córdoba for a low blow.
====The fight====
Later in the round the crowd booed.
===Main event===
Chávez won every round.
`;

test("round 347: the category a fight is filed under decides, over a sentence about another fight", () => {
  const filed = `${card}[[Category:Boxing matches refereed by Richard Steele (referee)]]`;
  assert.deepEqual(refereeCategory(filed), { name: "Richard Steele", article: "Richard Steele (referee)" });
  assert.equal(refereeIn(filed)?.name, "Richard Steele");
  assert.match(refereeIn(filed)!.words, /^Category: /);
  const agree = refereeIn("Before the bell referee [[Carlos Padilla Jr.]] warned him. [[Category:Boxing matches refereed by Carlos Padilla]]");
  assert.equal(agree?.name, "Carlos Padilla Jr.");
  assert.match(agree!.words, /warned him/, "the sentence is kept where it names the same person");
  assert.equal(refereeIn("In the last round referee [[Arthur Mercante Sr.]] warned him. [[Category:Boxing matches refereed by Arthur Mercante Jr.]]")?.name, "Arthur Mercante Jr.", "father and son are two people");
  assert.equal(refereeCategory("[[Category:Boxing matches refereed by A Bee]][[Category:Boxing matches refereed by C Dee]]"), null);
});

test("round 347: a part of the article about another fight is not read, down to the next heading of its level", () => {
  assert.equal(refereeIn(card)?.name, "Mills Lane", "without the names, as before");
  assert.equal(refereeIn(card, two), null);
  assert.doesNotMatch(withoutOtherFights(card, two), /booed|Mills Lane/);
  assert.match(withoutOtherFights(card, two), /every round/);
  assert.equal(refereeIn("===Camacho vs. Chávez===\nReferee [[Richard Steele]] let it go on.\n", two)?.name, "Richard Steele");
});

const world = () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, red_id INTEGER, blue_id INTEGER);
    CREATE TABLE people (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT UNIQUE, name TEXT);
    CREATE TABLE officials (bout_id INTEGER, role TEXT, person_id INTEGER, seat INTEGER);
    INSERT INTO boxers VALUES (1, 'Al Able Jr.'), (2, 'Bo Baker'), (3, 'Cy Cole');
    INSERT INTO people VALUES (1, 'a', 'mills-lane', 'Mills Lane'), (2, 'b', 'richard-steele', 'Richard Steele'), (3, 'c', 'joe-cortez', 'Joe Cortez');
    INSERT INTO bouts VALUES (1, 'bout-1', 1, 2), (2, 'bout-2', 1, 3), (3, 'bout-3', 2, 3);
    INSERT INTO officials VALUES (1, 'referee', 1, NULL), (1, 'judge', 3, 1), (2, 'referee', 3, NULL);`);
  return db;
};
const referee = (db: DatabaseSync, id: number) => db.prepare("SELECT p.name FROM officials o JOIN people p ON p.id = o.person_id WHERE o.bout_id = ? AND o.role = 'referee'").all(id).map((x) => (x as { name: string }).name);

test("round 347: an approved referee goes to its own fight, never to another that took the row's number", () => {
  const db = world(), p = (apply: object, label: string) => ({ kind: "referee_added", label, evidence: { apply: { name: "Mills Lane", ...apply } } });
  assert.deepEqual(applyReferee(db, p({ boutId: 3 }, "Al Able Jr. v Bo Baker, 2001-01-01: referee Mills Lane")), { ok: false, error: "stale" });
  assert.deepEqual(applyReferee(db, p({ boutId: 99, ext: "bout-3" }, "Bo Baker v Cy Cole")), { ok: true, changed: true });
  assert.deepEqual(referee(db, 3), ["Mills Lane"]);
  assert.deepEqual(applyReferee(db, p({ boutId: 1 }, "Al Able Jr. v Bo Baker, 2001-01-01: referee Mills Lane")), { ok: true, changed: false });
});

const entry = (o: Partial<FightCorrection>): FightCorrection => ({ referee: "bout-1", held: ["Mills Lane"], is: ["Richard Steele"], source: "https://example.org/report", reason: "the referee is another fight's", decided: "owner, 2027-01-02", ...o });

test("round 347: a referee entry replaces only the referee it names, once, and leaves the judges", () => {
  const db = world(), list = [entry({}), entry({ referee: "bout-2" }), entry({ referee: "bout-3", is: ["New Man"] }), entry({ referee: "gone" })];
  const r = applyFightCorrections(db, list);
  assert.equal(r.refereesSet, 2);
  assert.equal(r.waiting.length, 1);
  assert.deepEqual([1, 2, 3].map((i) => referee(db, i)), [["Richard Steele"], ["Joe Cortez"], ["New Man"]]);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM officials WHERE role = 'judge'").get() as { n: number }).n, 1);
  assert.equal(applyFightCorrections(db, list).refereesSet, undefined, "a second run changes nothing");
  assert.deepEqual(correctionsStatus(db, { fights: list, fighters: [] }).map((x) => x.state), ["applied", "waiting", "applied", "nothing to do"]);
  applyFightCorrections(db, [entry({ held: ["Richard Steele"], is: [] })]);
  assert.deepEqual(referee(db, 1), [], "taken away where the right one is not known");
});

test("round 347: a referee entry that is not plain is refused", () => {
  assert.deepEqual(correctionProblems(entry({})), []);
  for (const bad of [entry({ is: ["Mills Lane"] }), entry({ is: ["A One", "B Two"] }), entry({ held: undefined }), entry({ source: "http://example.org" }), entry({ result: "bout-1" })]) assert.ok(correctionProblems(bad).length);
});

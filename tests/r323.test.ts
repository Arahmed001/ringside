import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { applyFighterCorrections, femaleId, fighterCorrectionProblems, loadFighterCorrections } from "../lib/fighter-merge";

const why = { reason: "the supplier leaves the sex out (test)", decided: "owner, 2026-12-31" };
const sexes = (db: DatabaseSync) => (db.prepare("SELECT name FROM boxers WHERE sex = 'female' ORDER BY id").all() as { name: string }[]).map((x) => x.name);

function make(fights: [string, string][], women: string[]) {
  const db = new DatabaseSync(":memory:"), names = [...new Set(fights.flat())];
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, slug TEXT, name TEXT, country TEXT, wikidata_id TEXT, sex TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, winner_id INTEGER);`);
  names.forEach((n, i) => db.prepare("INSERT INTO boxers (id, external_id, slug, name, sex) VALUES (?, ?, ?, ?, ?)").run(i + 1, n.toLowerCase(), n.toLowerCase(), n, women.includes(n) ? "female" : "male"));
  for (const [a, b] of fights) db.prepare("INSERT INTO bouts (event_id, red_id, blue_id) VALUES (1, ?, ?)").run(names.indexOf(a) + 1, names.indexOf(b) + 1);
  return db;
}

test("a fighter who only boxed women is set to female, a second run changes nothing, and one with an opponent not marked as a woman is left", () => {
  const db = make([["Ann", "Bea"], ["Cat", "Ann"], ["Cat", "Dee"], ["Eve", "Bea"], ["Gus", "Ann"], ["Gus", "Hal"], ["Hal", "Ian"]], ["Ann", "Dee"]);
  // Bea boxed Ann (a woman) and Eve (not marked): neither can be told from the other, so both are left
  const r = applyFighterCorrections(db, [], null);
  assert.deepEqual(r.womenByRule, ["Cat (cat), who only boxed Ann, Dee"]);
  assert.deepEqual(sexes(db), ["Ann", "Cat", "Dee"]);
  assert.equal(applyFighterCorrections(db, [], null).womenByRule, undefined);
  // an entry for Bea lets the rule reach Eve
  assert.deepEqual(applyFighterCorrections(db, [{ female: ["bea Bea"], ...why }], null).womenByRule, ["Eve (eve), who only boxed Bea"]);
  assert.deepEqual(sexes(db), ["Ann", "Bea", "Cat", "Dee", "Eve"]);
});

test("a fighter whose sex is unclear is not moved and does not make her opponent a woman", () => {
  const list = [{ sexUnclear: ["una Una", "vic Vic"], ...why }];
  const db = make([["Una", "Tom"], ["Vic", "Ann"]], ["Una", "Ann"]);
  assert.equal(applyFighterCorrections(db, list, null).womenByRule, undefined);
  assert.deepEqual(sexes(db), ["Una", "Ann"]);
});

test("sexUnclear needs ids with names, each once, and no one committed as unclear is also committed as a woman", () => {
  assert.deepEqual(fighterCorrectionProblems({ sexUnclear: ["b Bea"], ...why }), []);
  for (const sexUnclear of [[], ["b"], ["b Bea", "b Bea"]]) assert.equal(fighterCorrectionProblems({ sexUnclear, ...why }).length, 1);
  const all = loadFighterCorrections(), women = new Set(all.flatMap((c) => c.female ?? []).map(femaleId));
  assert.deepEqual(all.flatMap((c) => c.sexUnclear ?? []).filter((x) => women.has(femaleId(x))), []);
});

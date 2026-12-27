import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { applyFighterCorrections, fighterCorrectionProblems } from "../lib/fighter-merge";
import { ADULT, groupOf, wikidataFor, wrongPerson } from "../lib/wrong-era";

const decided = "owner, 2026-12-27 (round 285)";
const reason = "A reason long enough for the check.";

test("round 285: a rename sets the name, keeps the slug and puts the old name among the aliases; the second run changes nothing", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, slug TEXT, name TEXT, aliases TEXT, country TEXT, wikidata_id TEXT);
    INSERT INTO boxers VALUES (1, 'split:alejandro-damian-garcia-2003', 'alejandro-damian-garcia-2003', 'Alejandro Damian Garcia', NULL, 'Mexico', 'Q2403499');`);
  const c = { rename: "split:alejandro-damian-garcia-2003", to: "Alejandro García", source: "https://en.wikipedia.org/wiki/Alejandro_Garc%C3%ADa_(boxer)", reason, decided };
  assert.deepEqual(fighterCorrectionProblems(c), []);
  const r = applyFighterCorrections(db, [c]);
  assert.deepEqual(r.renamed, ["Alejandro Damian Garcia (split:alejandro-damian-garcia-2003): now Alejandro García"]);
  assert.deepEqual({ ...db.prepare("SELECT slug, name, aliases FROM boxers").get() }, { slug: "alejandro-damian-garcia-2003", name: "Alejandro García", aliases: '["Alejandro Damian Garcia"]' });
  assert.equal(applyFighterCorrections(db, [c]).renamed, undefined);
  assert.ok(fighterCorrectionProblems({ rename: "x", to: "A", source: "https://x.y", reason, decided }).length, "a name of two letters is refused");
  assert.ok(fighterCorrectionProblems({ rename: "x", to: "Alejandro García", reason, decided }).length, "a source is needed");
});

test("round 285: one era group is one verdict (Rollin Williams's 1988 and 1990 fights go together)", () => {
  const own = ["2014-05-01", "2015-06-01"], o = { total: 46, held: 7 };
  assert.deepEqual(groupOf("1990-09-25", ["1988-07-06", "1991-06-25", "1992-10-16"]), ["1988-07-06", "1990-09-25", "1991-06-25", "1992-10-16"]);
  const a = wrongPerson("Rollin Williams", own, "1988-07-06", o, ["1990-09-25"]), b = wrongPerson("Rollin Williams", own, "1990-09-25", o, ["1988-07-06"]);
  assert.ok(a && b, "both refused: the career would run from 1988");
  assert.equal(wrongPerson("Rollin Williams", own, "1990-09-25", o), null, "alone, 1990 is within 25 years, as round 283 had it");
});

test("round 285: the room needed grows with the years, and a comeback far after the last held fight is refused", () => {
  assert.match(wrongPerson("Cesar Martinez", ["2025-03-01"], "2004-03-27", { total: 13, held: 2 })!, /12 unheld needed|21 unheld needed|unheld needed/);
  assert.equal(wrongPerson("Alejandro Moreno", ["2025-01-01"], "2003-01-10", { total: 80, held: 2 }), null);
  assert.equal(wrongPerson("Kevin Carter", ["1998-05-01"], "2014-10-31", { total: 87, held: 2 }), "the held Kevin Carter boxed 1998, not 2014, and it would come 17 years after their last held fight");
});

test("round 285: a Wikidata identity is drafted only for someone 18 or more at the first fight", () => {
  assert.equal(ADULT, 18);
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE wikidata_boxers (qid TEXT, name TEXT, birth_year INTEGER, enwiki TEXT, matched_boxer_id INTEGER);
    INSERT INTO wikidata_boxers VALUES ('Q5764263', 'Raul Gonzalez', 1967, 'Raúl González (boxer)', NULL), ('Q7299802', 'Raul Martinez', 1982, 'Raúl Martínez (boxer)', NULL);`);
  assert.equal(wikidataFor(db, "Raul Gonzalez", "1983-08-08", "1983-10-17").pick, null, "16 in 1983");
  assert.deepEqual(wikidataFor(db, "Raul Martinez", "2009-04-19", "2009-04-19").pick, { qid: "Q7299802", birthYear: 1982, enwiki: "Raúl Martínez (boxer)", matched: null, label: "Raul Martinez" });
});

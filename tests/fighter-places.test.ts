import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { countriesFromWikidata, countryFromArticle } from "../lib/fighter-places";
import { applyFighterCorrections, fighterCorrectionProblems, type FighterCorrection } from "../lib/fighter-merge";

test("a fighter with no country takes his linked Wikidata person's country; a fighter with one, or a country the site cannot name, is left (round 197)", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, country TEXT, wikidata_id TEXT); CREATE TABLE wikidata_boxers (qid TEXT PRIMARY KEY, country TEXT)");
  const b = db.prepare("INSERT INTO boxers (name, country, wikidata_id) VALUES (?, ?, ?)"), w = db.prepare("INSERT INTO wikidata_boxers VALUES (?, ?)");
  b.run("Armando Torres", "Unknown", "Q1"); w.run("Q1", "Mexico");
  b.run("Blank", null, "Q2"); w.run("Q2", "United States of America");
  b.run("Home", "Unknown", "Q3"); w.run("Q3", "England");
  b.run("Has one", "Argentina", "Q4"); w.run("Q4", "Mexico");
  b.run("No country there", "Unknown", "Q5"); w.run("Q5", null);
  b.run("Not a country", "Unknown", "Q6"); w.run("Q6", "Ottoman Empire");
  b.run("Not linked", "Unknown", null);
  assert.deepEqual(countriesFromWikidata(db).map((x) => [x.name, x.country]), [["Armando Torres", "Mexico"], ["Blank", "United States"], ["Home", "England"]]);
  assert.deepEqual((db.prepare("SELECT name, country FROM boxers ORDER BY id").all() as { name: string; country: string }[]).map((x) => x.country), ["Mexico", "United States", "England", "Argentina", "Unknown", "Unknown", "Unknown"]);
  assert.deepEqual(countriesFromWikidata(db), [], "a second run has nothing to do");
});

const article = (nationality: string | null, lead: string, birthPlace = "[[Tijuana]], Baja California, Mexico") =>
  `{{Short description|Mexican boxer}}\n{{Infobox boxer\n|name=X\n${nationality === null ? "" : `|nationality=${nationality}\n`}|birth_place=${birthPlace}\n}}\n${lead}\n\n==Professional career==\nHe fought in [[Mexico]].`;

test("a Wikipedia article's country: the infobox's nationality, else the opening sentence; one plainly written nationality only (round 202)", () => {
  const of = (n: string | null, lead: string) => countryFromArticle(article(n, lead))?.country ?? null;
  // José Salas's article: the nationality field is empty, the opening sentence says it
  const salas = countryFromArticle(article("", "'''José Manuel Salas Reyes''' (born March 31, 2002) is a Mexican [[professional boxer]] who has held the [[International Boxing Federation]] (IBF) [[bantamweight]] title since December 2025.<ref>{{cite web|title=x}}</ref>"));
  assert.deepEqual(salas && [salas.country, salas.from], ["Mexico", "lead"]);
  assert.match(salas!.quote, /^José Manuel Salas Reyes \(born March 31, 2002\) is a Mexican professional boxer/);
  assert.equal(of("Mexican", "'''X''' is a boxer."), "Mexico", "the infobox, as a nationality word");
  assert.equal(of("{{flagicon|MEX}} [[Mexico|Mexican]]", "'''X''' is a boxer."), "Mexico", "flag templates and links are read through");
  assert.equal(of("Philippines", "'''X''' is a boxer."), "Philippines", "the infobox, as a country name");
  assert.equal(of(null, "'''X''' is a [[Puerto Rico|Puerto Rican]] former professional boxer."), "Puerto Rico");
  assert.equal(of(null, "'''X''' (born 1990) is a Welsh professional boxer."), "Wales", "a home nation stays itself");
  assert.equal(of(null, "'''X''' was an American boxer who competed from 1950 to 1960."), "United States");
  assert.equal(of("Mexican", "'''X''' is a Mexican professional boxer."), "Mexico", "both places, agreeing");
  // nothing taken
  assert.equal(of("Mexican", "'''X''' is an American professional boxer."), null, "the two places disagree");
  assert.equal(of(null, "'''X''' is a Mexican-American professional boxer."), null, "two nationalities");
  assert.equal(of("British / Nigerian", "'''X''' is a boxer."), null, "two nationalities in the infobox");
  assert.equal(of(null, "'''X''' is a Ghanaian and British professional boxer."), null);
  assert.equal(of(null, "'''X''' is a Martian professional boxer."), null, "a word the site cannot place");
  assert.equal(of(null, "'''X''' (born 1995) is a professional boxer."), null, "no nationality: the birthplace (Mexico) is not used");
});

test("a country correction fills a fighter who has none and never changes one who has a country; an entry needs a country as the site spells it and its source (round 202)", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, country TEXT, wikidata_id TEXT)");
  const b = db.prepare("INSERT INTO boxers (external_id, name, country) VALUES (?, ?, ?)");
  b.run("f1", "José Salas", "Unknown"); b.run("f2", "Has one", "Argentina"); b.run("f3", "Blank", null);
  const entry = (ext: string, to: string): FighterCorrection => ({ country: ext, to, source: "https://en.wikipedia.org/w/index.php?title=Jos%C3%A9_Salas_(boxer)&oldid=1391072842", reason: "Wikipedia, the opening sentence", decided: "owner, 2026-12-18" });
  const list = [entry("f1", "Mexico"), entry("f2", "Mexico"), entry("f3", "Wales"), entry("missing", "Mexico")];
  assert.deepEqual(applyFighterCorrections(db, list, null).placed, ["José Salas (f1): Mexico", "Blank (f3): Wales"]);
  assert.deepEqual((db.prepare("SELECT country FROM boxers ORDER BY id").all() as { country: string }[]).map((x) => x.country), ["Mexico", "Argentina", "Wales"]);
  assert.deepEqual(applyFighterCorrections(db, list, null).placed, [], "a second run has nothing to do");
  assert.deepEqual(fighterCorrectionProblems(entry("f1", "Mexico")), []);
  assert.ok(fighterCorrectionProblems(entry("f1", "Mexican")).length, "a nationality word is not a country");
  assert.ok(fighterCorrectionProblems(entry("f1", "USA")).length, "only the site's own spelling");
  assert.ok(fighterCorrectionProblems({ ...entry("f1", "Mexico"), source: undefined }).length, "the source is required");
  assert.ok(fighterCorrectionProblems({ ...entry("f1", "Mexico"), clear: "f1", fields: ["country"] }).length, "one change per entry");
});

test("a country correction with \"instead\" replaces that one wrong country (the supplier's, sent again by every load) and no other (round 203)", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, country TEXT, wikidata_id TEXT)");
  const b = db.prepare("INSERT INTO boxers (external_id, name, country) VALUES (?, ?, ?)");
  b.run("a1", "Abraham Alvarez", "United States"); b.run("a2", "Other", "Spain"); b.run("a3", "None", "Unknown");
  const e = (ext: string): FighterCorrection => ({ country: ext, to: "Mexico", instead: "United States", source: "https://www.boxing247.com/boxing-news/broadway-boxing-results-from/76535", reason: "Boxing247: Mexican, from El Rosario", decided: "owner, 2026-12-18" });
  const list = ["a1", "a2", "a3"].map(e);
  assert.deepEqual(applyFighterCorrections(db, list, null).placed, ["Abraham Alvarez (a1): Mexico", "None (a3): Mexico"]);
  assert.deepEqual(applyFighterCorrections(db, list, null).placed, [], "a second run has nothing to do");
  db.prepare("UPDATE boxers SET country = 'United States' WHERE external_id = 'a1'").run(); // the next load sends the supplier's country again
  assert.deepEqual(applyFighterCorrections(db, list, null).placed, ["Abraham Alvarez (a1): Mexico"]);
  assert.deepEqual((db.prepare("SELECT country FROM boxers ORDER BY id").all() as { country: string }[]).map((x) => x.country), ["Mexico", "Spain", "Mexico"]);
  assert.ok(fighterCorrectionProblems({ ...e("a1"), instead: "Mexico" }).length, "instead is the other, wrong country");
  assert.ok(fighterCorrectionProblems({ merge: "a1", into: "a2", instead: "United States", reason: "a reason here", decided: "owner, 2026-12-18" }).length, "instead goes with country");
});

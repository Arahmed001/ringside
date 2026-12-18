import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { countriesFromWikidata } from "../lib/fighter-places";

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

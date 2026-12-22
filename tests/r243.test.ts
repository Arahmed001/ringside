import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

test("--boxer points the Wikipedia fights reader at named fighters only; an unknown address or one with no article is refused by name, and nothing is read", async () => {
  const { historySource } = await import("../lib/watch/history");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, birth_year INT, weight_class TEXT, rating REAL);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INT, red_id INT, blue_id INT, status TEXT, weight_class TEXT, winner_id INT, rounds INT, position INT, method TEXT);
    INSERT INTO boxers VALUES (1,'wikidata:Q36107','muhammad-ali','Muhammad Ali',NULL,NULL,NULL,1942,'Heavyweight',NULL),(2,'b2','joe-frazier','Joe Frazier',NULL,NULL,'Joe Frazier',1944,'Heavyweight',1700);`);
  const r = await historySource.run!({ main: db, boxers: ["muhammad-ali", "https://ringsidedb.app/boxers/nobody/"], log: () => {}, fetch: { gapMs: 0, cacheDir: undefined } } as never);
  assert.deepEqual(r.refused.map((x) => [x.scope, x.reason]), [
    ["muhammad-ali", "no Wikipedia article on record for this fighter"],
    ["https://ringsidedb.app/boxers/nobody/", "no fighter at that address"],
  ]);
  assert.equal(r.compared, 0, "Frazier's article is not read: he was not asked for");
});

import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { placeUkNations } from "../lib/card-places";

/** Round 308: "United Kingdom" cards go to the nation their city's other cards name (twice or more, and no other nation). */

function db() {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT);
    CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, country TEXT);
    INSERT INTO boxers VALUES (1, 'Old Fighter', 'United Kingdom');
    INSERT INTO events VALUES
      (1,'e1','York Hall 1','2015-01-01','York Hall','Bethnal Green','United Kingdom'),
      (2,'e2','York Hall 2','2020-01-01','York Hall','Bethnal Green','England'),
      (3,'e3','York Hall 3','2021-01-01','York Hall','bethnal green ','England'),
      (4,'e4','Once','2015-02-01','Hall','Redditch','United Kingdom'),
      (5,'e5','Once 2','2020-02-01','Hall','Redditch','England'),
      (6,'e6','Split','2015-03-01','Hall','Newport','United Kingdom'),
      (7,'e7','Split E','2020-03-01','Hall','Newport','England'),
      (8,'e8','Split E2','2020-04-01','Hall','Newport','England'),
      (9,'e9','Split W','2020-05-01','Hall','Newport','Wales'),
      (10,'e10','Arena','2015-04-01','The O2 Arena','The O2 Arena','United Kingdom'),
      (11,'e11','Glasgow 1','2015-05-01','Hydro','Glasgow','United Kingdom'),
      (12,'e12','Glasgow 2','2020-05-01','Hydro','Glasgow','Scotland'),
      (13,'e13','Glasgow 3','2021-05-01','Hydro','Glasgow','Scotland');`);
  return d;
}
const country = (d: DatabaseSync, id: number) => (d.prepare("SELECT country FROM events WHERE id = ?").get(id) as { country: string }).country;

test("round 308: a United Kingdom card takes the nation its city's other cards name twice or more, and no other", () => {
  const d = db();
  const placed = placeUkNations(d);
  assert.equal(country(d, 1), "England", "Bethnal Green, the city's case and spaces aside");
  assert.equal(country(d, 11), "Scotland");
  assert.equal(country(d, 4), "United Kingdom", "one England card is not enough");
  assert.equal(country(d, 6), "United Kingdom", "Newport has England and Wales cards");
  assert.equal(country(d, 10), "United Kingdom", "a venue given as the city: nothing to go on");
  assert.deepEqual(placed.map((x) => [x.id, x.nation]), [[1, "England"], [11, "Scotland"]]);
  assert.deepEqual(placeUkNations(d), [], "again: nothing more");
  assert.equal((d.prepare("SELECT country FROM boxers").get() as { country: string }).country, "United Kingdom", "fighters are never moved");
});

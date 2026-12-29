import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { placeListedUkCards, loadUkPlaces, type UkPlace } from "../lib/card-places";

/** Round 309: British venues given as the city, and towns, from data/corrections/uk-places.json. */

const list: UkPlace[] = [
  { held: "The O2 Arena", city: "Greenwich", country: "England", source: "https://en.wikipedia.org/wiki/The_O2_Arena" },
  { held: "Wakefield", country: "England", source: "https://en.wikipedia.org/wiki/Wakefield" },
  { held: "Detroit", country: "United States", source: "https://en.wikipedia.org/wiki/MotorCity_Casino_Hotel" },
];
function db() {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT);
    INSERT INTO events VALUES
      (1,'e1','Arena','2015-01-01','The O2 Arena','the o2 arena ','United Kingdom'),
      (2,'e2','Town','2016-01-01','LS-Live','Wakefield','United Kingdom'),
      (3,'e3','Abroad','2017-01-01','Motor City Casino','Detroit','United Kingdom'),
      (4,'e4','Placed by the supplier','2018-01-01','Hall','Wakefield','England'),
      (5,'e5','Not listed','2019-01-01','Hall','Town Hall','United Kingdom'),
      (6,'e6','Detroit itself','2019-02-01','Arena','Detroit','United States');`);
  return d;
}
const row = (d: DatabaseSync, id: number) => d.prepare("SELECT city, country FROM events WHERE id = ?").get(id) as { city: string; country: string };

test("round 309: a listed name held in the United Kingdom takes the list's city and country; nothing else moves", () => {
  const d = db();
  const placed = placeListedUkCards(d, list);
  assert.deepEqual({ ...row(d, 1) }, { city: "Greenwich", country: "England" }, "a venue as the city, case and spaces aside");
  assert.deepEqual({ ...row(d, 2) }, { city: "Wakefield", country: "England" }, "a town keeps its name");
  assert.deepEqual({ ...row(d, 3) }, { city: "Detroit", country: "United States" });
  assert.deepEqual({ ...row(d, 4) }, { city: "Wakefield", country: "England" });
  assert.deepEqual({ ...row(d, 5) }, { city: "Town Hall", country: "United Kingdom" }, "not on the list");
  assert.deepEqual(placed.map((x) => x.id), [1, 2, 3]);
  assert.deepEqual(placeListedUkCards(d, list), [], "again: nothing more");
});

test("round 309: the committed list loads, every entry has an https source, and a bad entry is refused", () => {
  const real = loadUkPlaces(path.join(process.cwd(), "data", "corrections", "uk-places.json"));
  assert.ok(real.length >= 90);
  assert.ok(real.every((p) => p.source.startsWith("https://en.wikipedia.org/wiki/")));
  assert.equal(new Set(real.map((p) => p.held.toLowerCase())).size, real.length, "no name listed twice");
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "r309-")), "uk.json");
  fs.writeFileSync(f, JSON.stringify({ places: [{ held: "Somewhere", country: "England" }] }));
  assert.throws(() => loadUkPlaces(f), /needs held, country and an https source/);
  assert.deepEqual(loadUkPlaces(f + ".missing"), []);
});

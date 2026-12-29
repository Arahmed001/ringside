import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { fixCardCountries } from "../lib/card-places";
import { loadFightCorrections } from "../lib/fight-corrections";

/** Round 307: "Georgia" for a US Georgia city, and two-letter codes for a country, put right after every load; the 23 held cards as cardPlace entries. */

function db() {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT);
    INSERT INTO events VALUES
      (1,'e1','Davis vs. Gamboa','2019-12-28','State Farm Arena','Atlanta','Georgia'),
      (2,'e2','Tbilisi Night','2020-01-01','Hall','Tbilisi','Georgia'),
      (3,'e3','Sangre de Campeones','2018-06-30','Arena','Ciudad Nezahualcoyotl','MX'),
      (4,'e4','Boxfest Round 29','2023-02-12','Fairplex','Pomona','CA'),
      (5,'e5','Pomona Night','2023-03-01','Fox Theater','Pomona','United States'),
      (6,'e6','Toronto Night','2023-04-01','Hall','Toronto','CA'),
      (7,'e7','Toronto Show','2023-05-01','Hall','Toronto','Canada'),
      (8,'e8','Nowhere Night','2023-06-01','Hall','Smalltown','CA'),
      (9,'e9','Super Brawl','2023-02-11','Jamil Shrine Arena','Columbia','SC'),
      (10,'e10','Columbia Night','2022-02-11','Hall','Columbia','United States'),
      (11,'e11','Stars','2022-03-11','Hall','Reno','USA');`);
  return d;
}
const country = (d: DatabaseSync, id: number) => (d.prepare("SELECT country FROM events WHERE id = ?").get(id) as { country: string }).country;

test("round 307: Georgia becomes the United States only for a US Georgia city, and codes become the country they name", () => {
  const d = db();
  const fixed = fixCardCountries(d);
  assert.equal(country(d, 1), "United States");
  assert.equal(country(d, 2), "Georgia", "Tbilisi stays in Georgia");
  assert.equal(country(d, 3), "Mexico");
  assert.equal(country(d, 4), "United States", "CA in Pomona: the city's other cards are in the United States");
  assert.equal(country(d, 6), "Canada", "CA in Toronto: the city's other cards are in Canada");
  assert.equal(country(d, 8), "CA", "CA with nothing to tell California from Canada stays");
  assert.equal(country(d, 9), "United States", "SC in Columbia: South Carolina, not Seychelles");
  assert.equal(country(d, 11), "United States");
  assert.deepEqual(fixed.map((x) => x.id).sort((a, b) => a - b), [1, 3, 4, 6, 9, 11]);
  assert.deepEqual(fixCardCountries(d), [], "again: nothing more");
});

test("round 307: the 23 held cards with a wrong country are committed as cardPlace entries that keep the city", () => {
  const list = loadFightCorrections().filter((c) => c.cardPlace && c.reason.endsWith("(round 307)"));
  assert.equal(list.length, 23);
  assert.ok(list.every((c) => c.was!.city === c.place!.city && ["Georgia", "CA", "SC", "MX"].includes(c.was!.country)));
  assert.equal(list.filter((c) => c.was!.country === "Georgia").length, 20);
  assert.ok(list.every((c) => c.place!.country === (c.was!.country === "MX" ? "Mexico" : "United States")));
  assert.ok(!list.some((c) => ["Tbilisi", "Tsnori", "Poti"].includes(c.was!.city)));
});

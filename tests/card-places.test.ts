import test, { after } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { tempDb } from "./helpers";
import { placeOnly } from "../lib/providers/boxing-data-api";
import { placeStoredCards } from "../lib/card-places";

const cleanup = tempDb("card-places");
after(cleanup);

test("a place written in one piece gives its country only when the text itself names one (the 39 real cards stored as Unknown, round 196)", () => {
  assert.deepEqual(placeOnly("Mexico"), { city: "Mexico", country: "Mexico" });
  assert.deepEqual(placeOnly("in Russia"), { city: "Russia", country: "Russia" });
  assert.deepEqual(placeOnly("Matagalpa Nicaragua"), { city: "Matagalpa", country: "Nicaragua" });
  assert.deepEqual(placeOnly("Leicester England"), { city: "Leicester", country: "England" });
  assert.deepEqual(placeOnly("Tennyson. Queensland"), { city: "Tennyson", country: "Australia" });
  assert.deepEqual(placeOnly("Corrientes"), { city: "Corrientes", country: "Argentina" });
  assert.deepEqual(placeOnly("Macao"), { city: "Macao", country: "Macao SAR China" });
  for (const t of ["Las Vegas", "Mexico City", "Panama City", "Georgia", "Atlanta Georgia", "Wembley", ""]) assert.equal(placeOnly(t), null, t);
});

test("stored cards with no country take one from their own text, or from a city whose other cards all but agree; anything else is left", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, city TEXT, country TEXT)");
  const add = db.prepare("INSERT INTO events (name, city, country) VALUES (?, ?, ?)");
  for (let i = 0; i < 20; i++) add.run(`LV ${i}`, "Las Vegas", "United States");
  add.run("LV odd", "Las Vegas", "Argentina"); // one supplier slip among 21 does not stop the city lending its country
  for (let i = 0; i < 3; i++) add.run(`Small ${i}`, "Smalltown", "Canada"); // too few cards to lend
  for (let i = 0; i < 5; i++) add.run(`Split ${i}`, "Springfield", i < 3 ? "United States" : "Canada"); // cards that disagree lend nothing
  add.run("A", "Las Vegas", "Unknown"); add.run("B", "Mexico", "Unknown"); add.run("C", "Smalltown", "Unknown"); add.run("D", "Springfield", "Unknown"); add.run("E", "Wembley", "Unknown");
  const r = placeStoredCards(db);
  assert.deepEqual(r.map((c) => [c.name, c.city, c.country, c.how]), [["A", "Las Vegas", "United States", "city"], ["B", "Mexico", "Mexico", "text"]]);
  assert.deepEqual((db.prepare("SELECT name FROM events WHERE country = 'Unknown' ORDER BY name").all() as { name: string }[]).map((x) => x.name), ["C", "D", "E"]);
  assert.deepEqual(placeStoredCards(db), [], "a second run has nothing to do");
});

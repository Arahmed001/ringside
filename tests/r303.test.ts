import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { applyFightCorrections, cardPlaceState, correctionProblems, loadFightCorrections, type FightCorrection } from "../lib/fight-corrections";
import { correctionsStatus } from "../lib/corrections-status";

/** Round 303: fights.json `cardPlace` moves a card held at the wrong city and country to the place a source gives, only while it is held at `was`. */

const OK: FightCorrection = {
  cardPlace: "bda-e-card1", was: { city: "Siem Reap", country: "Cambodia" }, place: { city: "General Santos City", country: "Philippines" },
  source: "https://tribune.net.ph/2025/04/28/tapales-topples-triple-j", reason: "moved to General Santos City", decided: "owner, 2026-12-29",
};

const db = () => {
  const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT); INSERT INTO events VALUES (1,'bda-e-card1','Tapales vs Jet','2025-04-27','Venue 88','Siem Reap','Cambodia');");
  return d;
};
const at = (d: DatabaseSync) => d.prepare("SELECT venue, city, country FROM events WHERE id = 1").get() as { venue: string; city: string; country: string };

test("round 303: a cardPlace entry needs the card, the held and the right place, and the source, and is one change", () => {
  assert.deepEqual(correctionProblems(OK), []);
  assert.match(correctionProblems({ ...OK, was: undefined }).join(), /cardPlace needs was/);
  assert.match(correctionProblems({ ...OK, place: { city: "", country: "Philippines" } }).join(), /cardPlace needs place/);
  assert.match(correctionProblems({ ...OK, place: { ...OK.place!, venue: "" } }).join(), /cardPlace needs place/);
  assert.match(correctionProblems({ ...OK, place: { city: "Siem Reap", country: "Cambodia" } }).join(), /was and place are the same/);
  assert.match(correctionProblems({ ...OK, source: "http://x" }).join(), /cardPlace needs the source page/);
  assert.match(correctionProblems({ ...OK, cardPlace: "bad id!" }).join(), /cardPlace must be an id/);
  assert.match(correctionProblems({ ...OK, cardDate: "bda-e-card1", from: "2025-04-13", to: "2025-04-27" }).join(), /one change per entry/);
});

test("round 303: it changes the city and country once, keeps the venue unless one is given, and leaves a card held elsewhere alone", () => {
  const d = db();
  const st = () => correctionsStatus(d, { fights: [OK], fighters: [] })[0].state;
  assert.equal(st(), "pending");
  assert.equal(applyFightCorrections(d, [OK]).cardsPlaced, 1);
  assert.deepEqual({ ...at(d) }, { venue: "Venue 88", city: "General Santos City", country: "Philippines" });
  assert.equal(st(), "applied");
  assert.equal(applyFightCorrections(d, [OK]).cardsPlaced, 0, "again: nothing more");

  const v = db();
  applyFightCorrections(v, [{ ...OK, place: { ...OK.place!, venue: "Lagao Gym" } }]);
  assert.equal(at(v).venue, "Lagao Gym");

  const o = db();
  o.exec("UPDATE events SET city = 'Phnom Penh'");
  assert.equal(cardPlaceState(o, OK), "other");
  const r = applyFightCorrections(o, [OK]);
  assert.equal(r.cardsPlaced, 0);
  assert.match(r.waiting.join(), /held at Phnom Penh, Cambodia, not Siem Reap, Cambodia/);
  assert.equal(at(o).city, "Phnom Penh");
  assert.equal(correctionsStatus(o, { fights: [OK], fighters: [] })[0].state, "waiting");
  assert.equal(correctionsStatus(o, { fights: [{ ...OK, cardPlace: "bda-e-gone" }], fighters: [] })[0].state, "nothing to do");
});

test("round 303: the committed Tapales place loads", () => {
  const p = loadFightCorrections().filter((c) => c.cardPlace);
  assert.ok(p.some((c) => c.cardPlace === "bda-e-67caa7ecd3bee8ab112933d7" && c.place?.city === "General Santos City" && c.place.country === "Philippines" && c.was?.city === "Siem Reap"));
  assert.ok(p.every((c) => c.source?.startsWith("https://")));
});

test("round 303: the open cases' committed entries load", () => {
  const L = loadFightCorrections();
  assert.ok(L.some((c) => c.drop === "bda-b-69c2b84b4d375216220136fb" && c.keep === "bda-b-69e8f2c369f35d5d3ab423a1"), "the Night of Champions IX copy of Novytskyi vs. Flores");
  const dates = new Map(L.filter((c) => c.cardDate && c.decided === "owner, 2026-12-29").map((c) => [c.cardDate!, `${c.from}>${c.to}`]));
  assert.equal(dates.get("bda-e-69e8f2bb69f35d5d3ab42398"), "2026-04-25>2026-04-24");
  assert.equal(dates.get("bda-e-69c2b8084d375216220136d5"), "2026-03-28>2026-03-27");
  assert.equal(dates.get("bda-e-69621e6469fe8e5d3fd1b5b9"), "2019-02-19>2019-02-15");
  const checked = L.filter((c) => c.dateChecked).slice(14, 16); // round 303's two
  assert.deepEqual(checked.map((c) => [c.dateChecked, c.date]), [["bda-e-696e69a15b6771c8a18f2870", "2024-07-11"], ["bda-e-68a5877d08771d8e22865907", "2025-08-23"]]);
});

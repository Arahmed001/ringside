import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { resultsToCome } from "../lib/card-results";

test("round 217: a card with no result in says so instead of \"Final results\"", () => {
  const today = "2026-12-19";
  const none = [{ method: null }, { method: null }];
  assert.equal(resultsToCome({ date: "2026-12-06", upcoming: false }, none, today), "past", "Vazquez vs Pineiro, 6 December, no result in");
  assert.equal(resultsToCome({ date: today, upcoming: false }, none, today), "today", "tonight's card");
  assert.equal(resultsToCome({ date: "2026-12-06", upcoming: false }, [{ method: "UD" }, { method: null }], today), null, "results in for part of it: its results");
  assert.equal(resultsToCome({ date: "2026-12-26", upcoming: true }, none, today), null);
  assert.equal(resultsToCome({ date: "2026-12-06", upcoming: false, status: "cancelled" }, none, today), null);
  assert.equal(resultsToCome({ date: "2026-12-06", upcoming: false }, [], today), null);
  assert.match(fs.readFileSync("app/[locale]/events/[id]/page.tsx", "utf8"), /awaiting \? \(awaiting === "today" \? t\("Fight night"\) : t\("Results not in yet"\)\) : t\("Final results"\)/);
});

test("round 217: the fight a card is named after is its main event, when exactly one fight on it is between those two", async () => {
  const { headlineFirst } = await import("../lib/card-order");
  const names: Record<number, string> = { 1: "Anthony Cacace", 2: "Nick Ball", 3: "Henry Turner", 4: "Tyrone McKenna", 5: "Lewis Crocker", 6: "Owen Cooper", 7: "Carlos Hernandez", 8: "Jose Hernandez", 9: "Luis Hernandez", 10: "Juan Hernandez", 11: "Óscar De La Hoya", 12: "Jesse James Leija", 13: "Jean Pascal", 14: "Ahmed El Biali" };
  const n = (id: number) => names[id];
  const bout = (redId: number, blueId: number, status: string | null = null) => ({ redId, blueId, status });
  // the vendor's order put Turner vs McKenna first
  const card = [bout(3, 4), bout(5, 6), bout(1, 2)];
  assert.deepEqual(headlineFirst("Cacace vs. Ball: Weight for It", card, n).map((b) => b.redId), [1, 3, 5]);
  // already first, or not a "vs" name, or two fights that fit: left as it was (the same array)
  const ok = [bout(1, 2), bout(3, 4)];
  assert.equal(headlineFirst("Cacace vs. Ball", ok, n), ok);
  assert.equal(headlineFirst("Fight Night at the O2", card, n), card);
  const two = [bout(5, 6), bout(7, 8), bout(9, 10)];
  assert.equal(headlineFirst("Hernandez vs. Hernandez", two, n), two, "two fights between Hernandezes: not guessed");
  // a cancelled fight is never made the main event; accents and a surname of several words
  assert.equal(headlineFirst("Cacace vs. Ball", [bout(3, 4), bout(1, 2, "cancelled")], n)[0].redId, 3);
  assert.equal(headlineFirst("De La Hoya vs. Leija", [bout(3, 4), bout(11, 12)], n)[0].redId, 11);
  // a two-word surname written as one on the card (round 218)
  assert.equal(headlineFirst("Elbiali vs. Pascal", [bout(3, 4), bout(13, 14)], n)[0].redId, 13);
});

test("round 218: a card whose named fight is not held says so, and does not call the first fight held its main event", async () => {
  const { namedBouts, namesOf } = await import("../lib/card-order");
  const fury = { name: "Tyson Fury" }, hammer = { name: "Christian Ciocan", nickname: "The Hammer" }, whyte = { name: "Dillian Whyte" }, other = { name: "Beka Lobjanidze" };
  const people: Record<number, { name: string; nickname?: string }> = { 1: fury, 2: hammer, 3: whyte, 4: other };
  const n = (id: number) => namesOf(people[id]);
  // the nickname's last word is a name on the card: "Fury vs Hammer" holds Fury vs Christian Ciocan
  assert.equal(namedBouts("Fury vs Hammer", [{ redId: 1, blueId: 2 }], n).length, 1);
  // the undercard listing of the same night holds no fight between them
  assert.equal(namedBouts("Fury vs. Hammer: Risky Business", [{ redId: 3, blueId: 4 }], n).length, 0);
  assert.equal(namedBouts("Fight Night Belfast", [{ redId: 1, blueId: 2 }], n).length, 0, "no fight named");
  assert.deepEqual(namesOf({ name: "Christian Ciocan", aliases: ["Christian Hammer"], nickname: "The Hammer" }), ["Christian Ciocan", "Christian Hammer", "Hammer"]);
  const page = fs.readFileSync("app/[locale]/events/[id]/page.tsx", "utf8");
  assert.match(page, /notNamed \? t\("On the card"\) : i === 0 \? t\("Main event"\)/);
  assert.match(page, /named === "elsewhere" && namedOn/);
  assert.match(fs.readFileSync("components/Poster.tsx", "utf8"), /up\(notNamed \? t\("On the card"\) : t\("Main event"\)\)/);
});

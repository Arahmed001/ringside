import test from "node:test";
import assert from "node:assert/strict";
import { loadFightCorrections } from "../lib/fight-corrections";

/** Round 306: production's cards:day-off --entries list (117 cards two records or more put a day late) as fights.json cardDate entries. */

const DAY = 86400000;

test("round 306: each entry moves its card one day earlier, on a record page, once, and never a card another entry dates", () => {
  const all = loadFightCorrections();
  const list = all.filter((c) => c.decided.includes("round 306: two records or more"));
  assert.equal(list.length, 117);
  for (const c of list) {
    assert.equal(Date.parse(c.from!) - Date.parse(c.to!), DAY, c.cardDate);
    assert.match(c.source ?? "", /^https:\/\/en\.wikipedia\.org\/wiki\/\S+$/);
    assert.match(c.reason, /on production, round 306\)$/);
  }
  const mine = new Set(list.map((c) => c.cardDate));
  assert.equal(mine.size, list.length);
  assert.ok(all.filter((c) => !c.decided.includes("round 306")).every((c) => !mine.has(c.cardDate) && !mine.has(c.dateChecked)));
  assert.ok(list.some((c) => c.cardDate === "bda-e-681e2837f5b946f4b581d359" && c.to === "2025-07-19"), "Barrios vs. Pacquiao");
});

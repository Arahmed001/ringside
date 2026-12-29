import test from "node:test";
import assert from "node:assert/strict";
import { loadFightCorrections } from "../lib/fight-corrections";

/** Round 305: cards two fighters' records or more put a day off the held date (cards:day-off --entries) are redated with fights.json cardDate. */

const DAY = 86400000;

test("round 305: each day-off entry moves its card by one day, to the records' date, on a record page as the source", () => {
  const list = loadFightCorrections().filter((c) => c.decided.includes("round 305: two records or more"));
  assert.ok(list.length >= 59);
  assert.ok(list.every((c) => c.to! < c.from!), "only cards held a day late go on the records alone");
  for (const c of list) {
    assert.ok(c.cardDate && c.from && c.to, JSON.stringify(c));
    assert.equal(Math.abs(Date.parse(c.to) - Date.parse(c.from)), DAY, c.cardDate);
    assert.match(c.source ?? "", /^https:\/\/en\.wikipedia\.org\/wiki\/\S+$/);
    assert.match(c.reason, /^\d+ fighters' Wikipedia records put this card on \d{4}-\d{2}-\d{2} \(\w+day\) and none has the held/);
  }
  assert.equal(new Set(list.map((c) => c.cardDate)).size, list.length, "one entry per card");
  const ids = new Set(loadFightCorrections().filter((c) => !c.decided.includes("round 305")).flatMap((c) => [c.cardDate, c.dateChecked]).filter(Boolean));
  assert.ok(list.every((c) => !ids.has(c.cardDate)), "no card another entry already dates");
  assert.ok(list.some((c) => c.cardDate === "bda-e-696fbdc4112ecc42c354d9f0" && c.from === "2015-05-03" && c.to === "2015-05-02"), "Mayweather vs. Pacquiao");
});

test("round 305: the sample's four day-early cards carry a report of the time, and Ramirez vs. Commey's held day is checked", () => {
  const L = loadFightCorrections();
  const early = new Map(L.filter((c) => c.cardDate && c.decided === "owner, 2026-12-29" && Date.parse(c.to!) - Date.parse(c.from!) === DAY).map((c) => [c.cardDate!, c.to!]));
  assert.deepEqual([...early.values()].sort(), ["2023-06-18", "2025-05-03", "2025-05-11", "2025-06-25"]);
  assert.ok(L.filter((c) => early.has(c.cardDate ?? "")).every((c) => !/wikipedia\.org/.test(c.source ?? "")));
  assert.ok(L.some((c) => c.dateChecked === "bda-e-696f7f7fe9c179ea4360f91c" && c.date === "2023-03-25"));
});

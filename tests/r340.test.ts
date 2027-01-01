import { test } from "node:test";
import assert from "node:assert/strict";
import { loadFightCorrections } from "../lib/fight-corrections";

test("round 340: the three retirements held as something else are set as both records give them", () => {
  const list = loadFightCorrections();
  const of = (id: string) => list.filter((c) => c.result === id).map((c) => [c.method, c.endRound, c.roundTime]);
  assert.deepEqual(of("bda-b-696fb96c112ecc42c354d05c"), [["RTD", 4, "3:00"]], "Makabu v Mabika: the round just finished");
  assert.deepEqual(of("bda-b-69612b7d6d169b2d09bdbf15"), [["RTD", 10, "3:00"]], "Fury v Chisora II");
  assert.deepEqual(of("bda-b-696fa231112ecc42c3549ea9"), [["RTD", 10, "0:06"]], "Cotto v Martinez");
});

test("round 340: a date only a preview or an aggregator backs is not written down as checked", () => {
  const checked = new Set(loadFightCorrections().map((c) => c.dateChecked));
  assert.ok(!checked.has("bda-e-697282a00b15a729e4e56cc7"), "Kalajdzic v Theran");
  assert.ok(!checked.has("bda-e-696f8e18d417f3366db7bd79"), "de los Santos v Antigua");
});

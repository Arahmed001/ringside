import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/** Round 310: single-record day-late cards checked against a report from the time (first 30 of production's 130). */
type Entry = { cardDate?: string; dateChecked?: string; from?: string; to?: string; date?: string; source: string; reason: string; decided: string };
const all = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "corrections", "fights.json"), "utf8")) as Entry[];
const r310 = all.filter((e) => e.decided.includes("round 310"));

test("round 310: 26 card dates a day earlier and 1 held date confirmed, each on a report (https) from the time", () => {
  const dates = r310.filter((e) => e.cardDate);
  const checked = r310.filter((e) => e.dateChecked);
  assert.equal(dates.length, 26);
  assert.equal(checked.length, 1);
  for (const e of dates) {
    assert.equal((Date.parse(e.from!) - Date.parse(e.to!)) / 86_400_000, 1, `${e.cardDate}: one day earlier`);
    assert.ok(e.source.startsWith("https://") && !e.source.includes("wikipedia.org"), `${e.cardDate}: a report, not the record`);
  }
  assert.equal(checked[0].dateChecked, "bda-e-696135196d169b2d09bdc766", "Dubois vs Snijders, London: the supplier's 29 August is right");
  assert.equal(checked[0].date, "2020-08-29");
  const mine = new Set(r310.map((e) => e.cardDate ?? e.dateChecked));
  assert.equal(mine.size, r310.length, "no card listed twice in the round");
  assert.equal(all.filter((e) => !e.decided.includes("round 310") && mine.has(e.cardDate ?? e.dateChecked)).length, 0, "none listed in an earlier round");
});

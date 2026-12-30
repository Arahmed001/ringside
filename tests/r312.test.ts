import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/** Round 312: single-record day-late cards checked against a report from the time (lines 61-90 of production's 130). */
type Entry = { cardDate?: string; dateChecked?: string; from?: string; to?: string; date?: string; source: string; reason: string; decided: string };
const all = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "corrections", "fights.json"), "utf8")) as Entry[];
const r312 = all.filter((e) => e.decided.includes("round 312"));

test("round 312: 27 card dates a day earlier, each on a report (https) from the time", () => {
  const dates = r312.filter((e) => e.cardDate);
  assert.equal(dates.length, 27);
  assert.equal(r312.filter((e) => e.dateChecked).length, 0);
  for (const e of dates) {
    assert.equal((Date.parse(e.from!) - Date.parse(e.to!)) / 86_400_000, 1, `${e.cardDate}: one day earlier`);
    assert.ok(e.source.startsWith("https://") && !e.source.includes("wikipedia.org"), `${e.cardDate}: a report, not the record`);
    assert.ok(e.reason.endsWith("(round 312)"));
  }
  const mine = new Set(r312.map((e) => e.cardDate ?? e.dateChecked));
  assert.equal(mine.size, r312.length, "no card listed twice in the round");
  assert.equal(all.filter((e) => !e.decided.includes("round 312") && mine.has(e.cardDate ?? e.dateChecked)).length, 0, "none listed in an earlier round");
});

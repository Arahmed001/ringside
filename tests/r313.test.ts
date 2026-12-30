import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/** Round 313: single-record day-late cards checked against a report from the time (lines 91-130 of production's 130). */
type Entry = { cardDate?: string; dateChecked?: string; from?: string; to?: string; date?: string; source: string; reason: string; decided: string };
const all = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "corrections", "fights.json"), "utf8")) as Entry[];
const r313 = all.filter((e) => e.decided.includes("round 313"));

test("round 313: 32 card dates a day earlier, each on a report (https) from the time", () => {
  const dates = r313.filter((e) => e.cardDate);
  assert.equal(dates.length, 32);
  assert.equal(r313.filter((e) => e.dateChecked).length, 0);
  for (const e of dates) {
    assert.equal((Date.parse(e.from!) - Date.parse(e.to!)) / 86_400_000, 1, `${e.cardDate}: one day earlier`);
    assert.ok(e.source.startsWith("https://") && !e.source.includes("wikipedia.org"), `${e.cardDate}: a report, not the record`);
    assert.ok(e.reason.endsWith("(round 313)"));
  }
  const mine = new Set(r313.map((e) => e.cardDate ?? e.dateChecked));
  assert.equal(mine.size, r313.length, "no card listed twice in the round");
  assert.equal(all.filter((e) => !e.decided.includes("round 313") && mine.has(e.cardDate ?? e.dateChecked)).length, 0, "none listed in an earlier round");
});

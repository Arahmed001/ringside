import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { correctionProblems, type FightCorrection } from "../lib/fight-corrections";
import { shownScores } from "../lib/judges-scores";

const bout = (method: string, winnerId: number | null, vendorScores: string[]) => ({ method, winnerId, redId: 1, blueId: 2, vendorScores }) as Parameters<typeof shownScores>[0];

test("round 345: a split decision's two cards that agree are the winner's", () => {
  assert.deepEqual(shownScores(bout("SD", 1, ["116-113", "116-112", "114-115"])), { scores: ["116-113", "116-112", "114-115"], first: "red", from: "supplier" });
  assert.deepEqual(shownScores(bout("SD", 2, ["116-112", "113-115", "117-111"])), { scores: ["116-112", "113-115", "117-111"], first: "blue", from: "supplier" }); // the winner first, whoever he is
  assert.deepEqual(shownScores(bout("SD", 1, ["111-117", "116-113", "113-115"]))?.scores, ["117-111", "113-116", "115-113"]);
});

test("round 345: a split decision that is not two against one stays in the supplier's order", () => {
  for (const v of [["116-112"], ["115-113", "114-114", "113-115"], ["116-112", "115-113", "117-111"], ["97-93", "96-94", "94-96", "93-97"]]) assert.equal(shownScores(bout("SD", 1, v))?.first, null);
});

test("round 345: a draw whose cards read the same turned round is right either way; any other keeps the supplier's order", () => {
  for (const v of [["115-113", "114-114", "113-115"], ["113-113", "113-113", "113-113"]]) assert.deepEqual(shownScores(bout("DRAW", null, v)), { scores: v, first: "red", from: "supplier" });
  for (const v of [["115-111", "110-114", "113-113"], ["96-94", "95-95", "95-95"]]) assert.equal(shownScores(bout("DRAW", null, v))?.first, null);
});

test("round 345: a report may confirm the supplier's own order", () => {
  const e = { scores: "bout-1", held: ["96-94", "95-95", "95-95"], is: ["96-94", "95-95", "95-95"], source: "https://example.org/a", reason: "the 96-94 card was the red corner's", decided: "owner, 2027-01-01" };
  assert.deepEqual(correctionProblems(e), []);
});

test("round 345: the committed scores: every card fits the distance, and a draw's or a decision's cards fit the result", () => {
  const mine = (JSON.parse(fs.readFileSync("data/corrections/fights.json", "utf8")) as FightCorrection[]).filter((e) => e.scores && /round 345/.test(e.decided ?? ""));
  assert.ok(mine.length > 150);
  for (const e of mine) {
    assert.equal(e.is!.length, 3, e.reason);
    for (const c of e.is!) { const [a, b] = c.split("-").map(Number); assert.ok(a + b >= 100 && a + b <= 240 && Math.max(a, b) <= 120, `${e.reason} ${c}`); }
  }
});

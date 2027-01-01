import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { cardMisfit } from "../lib/card-misfits";
import { correctionsStatus } from "../lib/corrections-status";
import { applyFightCorrections, correctionProblems, type FightCorrection } from "../lib/fight-corrections";
import { shownScores } from "../lib/judges-scores";

const bout = (method: string, winnerId: number | null, vendorScores: string[] | null, reportScores?: string[]) => ({ method, winnerId, redId: 1, blueId: 2, vendorScores, reportScores }) as Parameters<typeof shownScores>[0];

test("round 344: the winner's number goes first where the supplier's cards can only be read one way", () => {
  assert.deepEqual(shownScores(bout("UD", 1, ["111-116", "112-115", "113-114"])), { scores: ["116-111", "115-112", "114-113"], first: "red", from: "supplier" });
  assert.deepEqual(shownScores(bout("UD", 2, ["116-111", "115-112", "114-113"])), { scores: ["116-111", "115-112", "114-113"], first: "blue", from: "supplier" });
  assert.deepEqual(shownScores(bout("MD", 1, ["95-95", "94-96", "93-97"]))?.scores, ["95-95", "96-94", "97-93"]);
});

test("round 344: cards that point both ways, and a draw's, stay in the supplier's order", () => {
  for (const b of [bout("SD", 1, ["96-94", "94-96", "93-97"]), bout("UD", 1, ["90-100", "90-100", "98-92"]), bout("DRAW", null, ["96-94", "94-96", "95-95"]), bout("UD", 1, ["98-94", "x"])])
    assert.deepEqual(shownScores(b), { scores: b.vendorScores, first: null, from: "supplier" });
});

test("round 344: a report's scores stand in for the supplier's; an empty list shows none; a stoppage shows none", () => {
  assert.deepEqual(shownScores(bout("SD", 2, ["98-92", "97-93", "97-93"], ["112-115", "112-115", "114-113"])), { scores: ["115-112", "115-112", "113-114"], first: "blue", from: "report" });
  assert.deepEqual(shownScores(bout("DRAW", null, null, ["96-94", "94-96", "95-95"])), { scores: ["96-94", "94-96", "95-95"], first: "red", from: "report" });
  assert.equal(shownScores(bout("UD", 1, ["29-28", "29-28", "29-28"], [])), null);
  assert.equal(shownScores(bout("RTD", 1, ["40-36", "40-36", "40-36"])), null);
  assert.equal(shownScores(bout("UD", 1, null)), null);
});

const entry = (o: Partial<FightCorrection>): FightCorrection => ({ scores: "b1", held: ["91-99", "92-98"], is: ["114-112", "111-115"], source: "https://example.org/report", reason: "the scores are another fight's", decided: "owner, 2027-01-01", ...o });

test("round 344: a scores entry is set beside the supplier's scores, once, and only over the ones it names", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, red_id INTEGER, blue_id INTEGER, vendor_scores TEXT); CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, date TEXT);
    INSERT INTO bouts VALUES (1, 'b1', 1, 2, '["91-99","92-98"]'), (2, 'b2', 1, 2, NULL), (3, 'b3', 1, 2, '["100-90"]')`);
  const list = [entry({}), entry({ scores: "b2", held: [] }), entry({ scores: "b3" }), entry({ scores: "gone" })];
  const r = applyFightCorrections(db, list);
  assert.equal(r.scoresSet, 2);
  assert.equal(r.waiting.length, 1);
  const rows = db.prepare("SELECT vendor_scores v, report_scores r FROM bouts ORDER BY id").all().map((x) => ({ ...x }));
  assert.deepEqual(rows, [{ v: '["91-99","92-98"]', r: '["114-112","111-115"]' }, { v: null, r: '["114-112","111-115"]' }, { v: '["100-90"]', r: null }]);
  assert.equal(applyFightCorrections(db, list).scoresSet, undefined, "a second run changes nothing");
  db.exec("UPDATE bouts SET vendor_scores = '[\"114-112\",\"111-115\"]' WHERE id = 1"); // the supplier mends its own
  assert.deepEqual(correctionsStatus(db, { fights: list, fighters: [] }).map((x) => x.state), ["applied", "applied", "waiting", "nothing to do"]);
});

test("round 344: a scores entry that is not plain is refused", () => {
  assert.deepEqual(correctionProblems(entry({ scores: "bout-1" })), []);
  for (const bad of [entry({ is: ["114"] }), entry({ is: ["91-99", "92-98"] }), entry({ source: "http://example.org" }), entry({ held: undefined }), entry({ result: "b1" })]) assert.ok(correctionProblems({ ...bad, scores: "bout-1" }).length);
});

test("round 344: the committed scores fit the results beside them", () => {
  const all = JSON.parse(fs.readFileSync("data/corrections/fights.json", "utf8")) as FightCorrection[];
  const mine = all.filter((e) => e.scores);
  assert.equal(new Set(mine.map((e) => e.scores)).size, mine.length, "one entry a fight");
  const result = new Map(all.filter((e) => e.result).map((e) => [e.result!, e]));
  let checked = 0;
  for (const e of mine) {
    const r = result.get(e.scores!);
    if (!r || e.is!.length !== 3) continue;
    assert.equal(cardMisfit(r.method!, r.endRound ?? null, e.is!), null, e.reason);
    checked++;
  }
  assert.ok(checked > 30);
});

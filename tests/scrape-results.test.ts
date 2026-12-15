import test from "node:test";
import assert from "node:assert/strict";
import { methodOf, parseResultLines, roundOf } from "../lib/scrape/results";
import { matchLine, proposalsFrom, RESULTS_URL, type Found } from "../lib/watch/news-results";

test("result lines: winner, loser, method, round; a method that cannot be told is not read", () => {
  const r = parseResultLines([
    "Filip Hrgovic def. Moses Itauma by TKO (R9, 2:27) | Watch video",
    "Sam Noakes def. Denys Berinchyk by unanimous decision (100-90, 99-91, 98-92) | Watch video",
    "Arbnor Jashari def. Numan Hussain by points (59-55)",
    "Aloys Youmbi def. Sherif Musah by decision (60-54)",
    "Sam King def. Jack Swallow by points",
    "Joe Bloggs def. Jim Smith by decision",
    "Filip Hrgovic (21-1, 16 KOs) defeats Moses Itauma (14-1, 12 KOs) by ninth-round TKO to claim the vacant IBF heavyweight title.",
    "Josh Taylor and Jack Catterall fought to a split draw",
    "Joshua beats Fury",
  ].join("\n"));
  assert.deepEqual(r.map((x) => [x.winner, x.loser, x.draw, x.method, x.round]), [
    ["Filip Hrgovic", "Moses Itauma", null, "TKO", 9],
    ["Sam Noakes", "Denys Berinchyk", null, "UD", null],
    ["Arbnor Jashari", "Numan Hussain", null, "UD", null],
    ["Aloys Youmbi", "Sherif Musah", null, "UD", null],
    ["Sam King", "Jack Swallow", null, "UD", null],
    ["Filip Hrgovic", "Moses Itauma", null, "TKO", 9],
    [null, null, ["Josh Taylor", "Jack Catterall"], "DRAW", null],
  ]);
  assert.equal(methodOf("split decision (115-113, 113-115, 116-112)"), "SD");
  assert.equal(methodOf("decision (115-113, 113-115, 116-112)"), "SD", "the cards tell a split");
  assert.equal(methodOf("decision (114-114, 115-113, 116-112)"), "MD");
  assert.equal(methodOf("corner retirement after round 7"), "RTD");
  assert.equal(methodOf("decision"), null);
  assert.equal(roundOf("KO in round 3"), 3);
  assert.equal(roundOf("10th-round TKO at super middleweight"), 10);
});

test("a result is matched to one open bout, decisions end at our distance, and disagreeing sites propose nothing", () => {
  const bouts = [{ extId: "b1", date: "2026-12-13", rounds: 12, red: "Moses Itauma", blue: "Filip Hrgovic", redExt: "x1", blueExt: "x2" }];
  const [tko, ud] = parseResultLines("Filip Hrgovic def. Moses Itauma by TKO (R9, 2:27)\nMoses Itauma def. Filip Hrgovic by unanimous decision (116-112, 116-112, 115-113)");
  const m = matchLine(bouts, tko)!;
  assert.deepEqual([m.winnerExt, m.winner, m.method, m.endRound], ["x2", "Filip Hrgovic", "TKO", 9]);
  assert.equal(matchLine(bouts, ud)!.endRound, 12);
  assert.equal(matchLine([], tko), null);
  const at = (x: ReturnType<typeof matchLine>, site: string): Found => ({ ...x!, url: `https://${site}/r`, site });
  const one = proposalsFrom([at(m, "a.com"), at(m, "b.com")], () => ({ outcome: "TKO", status: "completed" }));
  assert.equal(one.changes.length, 1);
  assert.equal(one.changes[0].kind, "result_set", "the vendor agrees");
  assert.match((one.changes[0].evidence as { corroboration: string }).corroboration, /2 news sites agree/);
  const split = proposalsFrom([at(m, "a.com"), at(matchLine(bouts, ud), "b.com")]);
  assert.equal(split.changes.length, 0);
  assert.match(split.refused[0].reason, /disagree/);
  const noRound = { ...m, endRound: null };
  const merged = proposalsFrom([at(noRound, "a.com"), at(m, "b.com")]);
  assert.equal(merged.changes.length, 1, "a line without the round does not disagree");
  assert.equal((merged.changes[0].new as { endRound: number }).endRound, 9);
  assert.equal(proposalsFrom([at(m, "a.com"), at({ ...m, endRound: 8 }, "b.com")]).changes.length, 0);
  assert.ok(RESULTS_URL.test("/boxing-moses-itauma-vs-filip-hrgovic-live-results/") && !RESULTS_URL.test("/itauma-hrgovic-press-conference/"));
});

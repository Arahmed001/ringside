import test, { after } from "node:test";
import assert from "node:assert/strict";
import { miniFeed, tempDb } from "./helpers";

/**
 * Round 78, from the user's first look at a real cache (261 of 8,414 records add up, 223 conflicts): the same fight listed twice, a vendor total that trails the
 * last days' results, fighters whose records still contradict the feed, and fights skipped for reasons the count did not say.
 */
process.env.RINGSIDE_NO_SEED = "1";
const cleanup = tempDb("round78");
after(cleanup);

import * as B from "../lib/providers/boxing-data-api";
import { dropConflicted, reconcileFeed } from "../lib/vendor-verify";
import type { FeedData } from "../lib/feed";
import type { ProviderBout } from "../lib/providers";

const KEY = "sk-test-key-0123456789abcdef0123456789";
const notes = () => ({ ...B.boxingDataApiProvider({ key: KEY, purpose: "evaluation", fetchImpl: (async () => new Response("{}")) as typeof fetch }).notes() });
const bout = (id: string, red: string, blue: string, ev: string, over: Partial<ProviderBout> = {}): ProviderBout => ({
  externalId: id, eventExternalId: ev, redExternalId: red, blueExternalId: blue, weightClass: "Lightweight", rounds: 12, winnerExternalId: red, method: "UD", endRound: 12, title: null, position: 0, ...over,
});
const dates = new Map([["e1", "2018-10-13"], ["e2", "2018-10-14"], ["e3", "2018-10-15"], ["e9", "2019-03-01"]]);

test("the same fight listed twice is one fight: the copies within a day of each other, agreeing on the winner, merge to the one with a result", () => {
  const n = notes();
  const out = B.mergeDuplicateFights([
    bout("old", "H", "K", "e1", { method: "KO", scores: undefined }),
    bout("new", "K", "H", "e2", { winnerExternalId: "H", method: "TKO" }),   // the other record: corners swapped, a day later, TKO for KO
    bout("other", "H", "Z", "e1"),                                            // a different opponent: untouched
  ], dates, n);
  assert.equal(out.length, 2); assert.ok(out.some((b) => b.externalId === "other"));
  const kept = out.filter((b) => b.externalId !== "other");
  assert.equal(kept.length, 1, "one copy of the fight with K"); assert.equal(kept[0].winnerExternalId, "H");
  assert.equal(n.duplicateFightsMerged, 1); assert.equal(n.duplicateFightsDisagree, 0);
  // a copy with no result and a copy with one: the one with the result is kept, even though the other sorts first
  const m = B.mergeDuplicateFights([bout("m1", "M", "N", "e1", { winnerExternalId: null, method: null, endRound: null }), bout("m2", "M", "N", "e2")], dates, notes());
  assert.deepEqual(m.map((b) => [b.externalId, b.winnerExternalId]), [["m2", "M"]]);
});

test("copies that disagree on the winner are not believed: one stays, as 'no result yet'", () => {
  const n = notes();
  const out = B.mergeDuplicateFights([
    bout("a", "H", "D", "e1", { winnerExternalId: "H" }),
    bout("b", "H", "D", "e1", { winnerExternalId: "D" }),
    bout("c", "D", "H", "e1", { winnerExternalId: null, method: "DRAW" }),
  ], dates, n);
  assert.equal(out.length, 1);
  assert.equal(out[0].winnerExternalId, null); assert.equal(out[0].method, null); assert.equal(out[0].endRound, null);
  assert.equal(n.duplicateFightsMerged, 2); assert.equal(n.duplicateFightsDisagree, 1);
});

test("what is not merged: months apart, copies days apart that no result tells apart or whose winners differ, a cancelled copy, a copy with no date", () => {
  const n = notes();
  const none = { winnerExternalId: null, method: null, endRound: null };
  const all = [
    bout("r1", "H", "D", "e1"), bout("r2", "H", "D", "e9"),             // five months apart
    bout("t1", "A", "B", "e1", none), bout("t2", "A", "B", "e3", none), // 13th and 15th, neither with a result: which date is right is not known
    bout("w1", "J", "K", "e1"), bout("w2", "J", "K", "e3", { winnerExternalId: "K" }), // two days apart, different winners
    bout("c1", "C", "E", "e1"), bout("c2", "C", "E", "e1", { status: "cancelled" }),
    bout("u1", "F", "G", "e1"), bout("u2", "F", "G", "nodate"),
  ];
  assert.equal(B.mergeDuplicateFights(all, dates, n).length, all.length);
  assert.equal(n.duplicateFightsMerged, 0);
  // exactly a day apart is one fight
  assert.equal(B.mergeDuplicateFights([bout("x1", "A", "B", "e1"), bout("x2", "A", "B", "e2")], dates, n).length, 1);
});

test("copies up to a week apart are one fight when a result tells them apart (Pacquiao v Hatton on 2 and 9 May 2009)", () => {
  const n = notes();
  const d = new Map([["may2", "2009-05-02"], ["may9", "2009-05-09"], ["may11", "2009-05-11"], ["dec13", "2025-12-13"], ["dec20", "2025-12-20"]]);
  const none = { winnerExternalId: null, method: null, endRound: null };
  const kept = B.mergeDuplicateFights([
    bout("ph-b", "P", "H", "may9", { method: "KO", endRound: 2 }), bout("ph-a", "P", "H", "may2", { method: "KO", endRound: 2 }), // both P by KO: the lower id is kept
    bout("em-1", "E", "M", "dec13", none), bout("em-2", "E", "M", "dec20", { method: "KO", endRound: 1 }),                        // one result: that copy is kept
    bout("ph-c", "P", "H", "may11", { method: "KO", endRound: 2 }),                                                                  // within a week of 9 May: the same run
  ], d, n).map((b) => b.externalId);
  assert.deepEqual(kept.sort(), ["em-2", "ph-a"]);
  assert.equal(n.duplicateFightsWeekApart, 3);
  assert.equal(n.duplicateFightsMerged, 3);
});

test("skipped fights are counted under their reason, and in the total", () => {
  const n = notes();
  const f = (over: Record<string, unknown>) => ({ id: "x", date: "2024-12-21T21:00:00+00:00", fighters: { fighter_1: { fighter_id: "A" }, fighter_2: { fighter_id: "B" } }, ...over }) as unknown as B.ApiFight;
  assert.equal(B.mapFight(f({ id: "" }), n), null);
  assert.equal(B.mapFight(f({ fighters: { fighter_1: { fighter_id: "A" }, fighter_2: { fighter_id: null } } }), n), null);
  assert.equal(B.mapFight(f({ date: "soon" }), n), null);
  assert.equal(B.mapFight(f({ fighters: { fighter_1: { fighter_id: "A" }, fighter_2: { fighter_id: "A" } } }), n), null);
  assert.deepEqual([n.fightsSkippedNoId, n.fightsSkippedNoFighter, n.fightsSkippedNoDate, n.fightsSkippedSameFighter, n.fightsSkipped], [1, 1, 1, 1, 4]);
});

const rec = (w: number, l: number, d: number) => ({ wins: w, losses: l, draws: d });
const withBouts = (events: [string, string][], bouts: ProviderBout[]): FeedData => ({ ...miniFeed(), boxers: ["A", "B", "C"].map((id) => ({ externalId: id, name: `Fighter ${id}` }) as FeedData["boxers"][number]), events: events.map(([externalId, date]) => ({ externalId, date }) as FeedData["events"][number]), bouts: bouts as FeedData["bouts"] });

test("in a load, a surplus that is only the last days' fights is the vendor's total trailing (lagging), and an older one is still a conflict", () => {
  const feed = withBouts([["new", "2026-10-01"], ["old", "2026-08-01"]], [bout("1", "A", "B", "new"), bout("2", "C", "B", "old")]);
  const vendor = new Map([["A", rec(0, 0, 1)], ["B", rec(0, 1, 0)], ["C", rec(0, 0, 1)]]);
  // A: a win 4 days old against a vendor total with no win; C: the same win 2 months old; B: two losses against one, one of them 4 days old
  const strict = reconcileFeed(feed, vendor);
  assert.deepEqual([strict.conflict, strict.lagging], [3, 0], "strictly all three exceed the vendor's totals");
  const r = reconcileFeed(feed, vendor, { today: "2026-10-05", days: 7 });
  assert.deepEqual(r.conflicts.map((m) => m.externalId), ["C"], "only C's surplus has nothing to do with the last days");
  assert.deepEqual(r.laggards.map((m) => m.externalId).sort(), ["A", "B"], "A's and B's surpluses vanish without the 4-day-old fight");
  assert.equal(r.lagging, 2);
});

test("--drop-conflicts: the conflicted fighters leave with their fights, the others stay, and nobody becomes a conflict", () => {
  const feed = withBouts([["e", "2020-01-01"]], [bout("1", "A", "B", "e"), bout("2", "B", "C", "e", { winnerExternalId: "C" })]);
  const vendor = new Map([["A", rec(1, 0, 0)], ["B", rec(1, 0, 0)], ["C", rec(1, 0, 0)]]); // B: loaded 0-2-0 against 1-0-0
  const before = reconcileFeed(feed, vendor);
  assert.deepEqual(before.conflicts.map((m) => m.externalId), ["B"]);
  const out = dropConflicted(feed, before);
  assert.deepEqual(out.feed.boxers.map((b) => b.externalId), ["A", "C"]);
  assert.equal(out.feed.bouts.length, 0); assert.equal(out.fightsDropped, 2);
  assert.deepEqual(out.dropped.map((m) => [m.name, m.loaded, m.vendor]), [["Fighter B", "0-2-0", "1-0-0"]]);
  const after = reconcileFeed(out.feed, vendor);
  assert.equal(after.conflict, 0); assert.equal(after.partial, 2, "A and C each lost the fight with B: shorter, so partial, not a conflict");
  const clean = dropConflicted(out.feed, after);
  assert.equal(clean.feed, out.feed, "nothing to drop: the feed is returned as it was"); assert.deepEqual(clean.dropped, []);
});

import { lagDays } from "../lib/vendor-backfill";
test("how long a vendor total may trail its results: a week for the daily update, two for a load, either set by the environment, nonsense ignored (round 80)", () => {
  assert.equal(lagDays("update", {}), 7); assert.equal(lagDays("load", {}), 14);
  assert.equal(lagDays("update", { VENDOR_LAG_DAYS: "10" }), 10); assert.equal(lagDays("load", { VENDOR_LAG_DAYS: "10" }), 10, "the older variable still sets both");
  assert.equal(lagDays("load", { VENDOR_LAG_DAYS: "10", VENDOR_LOAD_LAG_DAYS: "3" }), 3); assert.equal(lagDays("update", { VENDOR_LAG_DAYS: "10", VENDOR_LOAD_LAG_DAYS: "3" }), 10);
  for (const bad of ["", "0", "-2", "x", "3.5"]) { assert.equal(lagDays("update", { VENDOR_LAG_DAYS: bad }), 7, bad); assert.equal(lagDays("load", { VENDOR_LOAD_LAG_DAYS: bad }), 14, bad); }
});

test("the same fight under two PROFILES of the same opponent, a day apart, is one fight (round 82: Mayweather against two 'Canelo Alvarez' ids)", () => {
  const n = notes();
  const names = new Map([["M", "Floyd Mayweather"], ["C1", "Canelo Alvarez"], ["C2", "Canelo Álvarez "], ["X", "Someone Else"]]);
  const out = B.mergeDuplicateFights([
    bout("old", "M", "C1", "e1", { method: "MD" }),
    bout("new", "M", "C2", "e2", { method: "MD" }),            // the other generation: the other profile, a day later, the accent and a trailing space differ
    bout("other", "M", "X", "e1"),                             // a different opponent
  ], dates, n, names);
  assert.equal(out.length, 2); assert.ok(out.some((b) => b.externalId === "other"));
  assert.equal(n.duplicateFightsMerged, 1); assert.equal(n.duplicateFightsAcrossProfiles, 1, "counted as across profiles");
  // without the names the two profiles are two opponents: nothing merges
  const n2 = notes();
  assert.equal(B.mergeDuplicateFights([bout("old", "M", "C1", "e1"), bout("new", "M", "C2", "e2")], dates, n2).length, 2);
  // the same two ids merge as before, and are not counted as across profiles
  const n3 = notes();
  assert.equal(B.mergeDuplicateFights([bout("a", "M", "C1", "e1"), bout("b", "C1", "M", "e2", { winnerExternalId: "M" })], dates, n3, names).length, 1);
  assert.equal(n3.duplicateFightsAcrossProfiles, 0);
});

test("one fighter under two profiles spelled with and without a letter that has no accent form (Michał / Michal, Głowacki / Glowacki) is one opponent: the fight listed under each is one fight (round 134)", () => {
  const n = notes();
  const names = new Map([["G", "Mairis Briedis"], ["P1", "Krzysztof Głowacki"], ["P2", "Krzysztof Glowacki"], ["Q1", "Michał Cieślak"], ["Q2", "Michal Cieslak"]]);
  const out = B.mergeDuplicateFights([bout("g1", "G", "P1", "e1"), bout("g2", "G", "P2", "e1"), bout("c1", "G", "Q1", "e1"), bout("c2", "G", "Q2", "e1")], dates, n, names);
  assert.equal(out.length, 2);
  assert.equal(n.duplicateFightsMerged, 2); assert.equal(n.duplicateFightsAcrossProfiles, 2);
});

test("two copies under two profiles of the same winner agree: the result is kept, not blanked as a disagreement", () => {
  const n = notes();
  const names = new Map([["H1", "Hal Hill"], ["H2", "Hal  Hill"], ["D", "Dan Day"], ["Z", "Zed Zee"]]);
  const out = B.mergeDuplicateFights([
    bout("a", "H1", "D", "e1", { winnerExternalId: "H1" }),
    bout("b", "H2", "D", "e1", { winnerExternalId: "H2" }),
  ], dates, n, names);
  assert.equal(out.length, 1); assert.equal(n.duplicateFightsDisagree, 0);
  assert.equal(out[0].method, "UD"); assert.ok(out[0].winnerExternalId === "H1" || out[0].winnerExternalId === "H2");
  // the same copies with different winners by name are still not believed
  const m = B.mergeDuplicateFights([bout("c", "H1", "D", "e1", { winnerExternalId: "H1" }), bout("d", "H2", "D", "e1", { winnerExternalId: "D" })], dates, notes(), names);
  assert.equal(m.length, 1); assert.equal(m[0].method, null);
});

test("one person under two profiles (same name, same birth year, the same career total) becomes one fighter; two people who only share a name and a year stay two", () => {
  const n = notes();
  const bx = (id: string, name: string, year: number | null) => ({ externalId: id, name, birthYear: year });
  const boxers = [bx("P1", "Cane Alvarez", 1990), bx("P2", "Cané Alvarez", 1990), bx("Q1", "Al Gonzalez", 2002), bx("Q2", "Al Gonzalez", 2002), bx("R1", "Ray Lee", null), bx("R2", "Ray Lee", null), bx("O1", "Opp One", 1991), bx("O2", "Opp Two", 1992)];
  const careers = new Map([["P1", { wins: 60, losses: 3, draws: 2 }], ["P2", { wins: 60, losses: 3, draws: 2 }], ["Q1", { wins: 18, losses: 0, draws: 0 }], ["Q2", { wins: 20, losses: 11, draws: 1 }], ["R1", { wins: 5, losses: 1, draws: 0 }], ["R2", { wins: 5, losses: 1, draws: 0 }]]);
  const bouts = [bout("b1", "P1", "O1", "e1"), bout("b2", "P2", "O2", "e2"), bout("b3", "P2", "O1", "e3")]; // P1 is the winner of b1 (bout() makes the red corner the winner)
  const out = B.mergeDuplicateProfiles(boxers, bouts, careers, n);
  assert.deepEqual(out.boxers.map((b) => b.externalId).sort(), ["O1", "O2", "P2", "Q1", "Q2", "R1", "R2"], "P2 holds more fights and is kept; P1 is gone; different totals and unknown birth years are not merged");
  assert.deepEqual(out.bouts.map((b) => [b.externalId, b.redExternalId, b.winnerExternalId]), [["b1", "P2", "P2"], ["b2", "P2", "P2"], ["b3", "P2", "P2"]], "the winner is moved with the fighter, or two copies of one fight would read as disagreeing");
  assert.equal(n.duplicateProfilesMerged, 1);
  assert.equal(B.mergeDuplicateProfiles(boxers, bouts, new Map(), notes()).boxers.length, boxers.length, "no career totals, nothing to go on");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { cardMisfit } from "../lib/card-misfits";

test("round 343: cards that fit the result, either corner first, are in order", () => {
  assert.equal(cardMisfit("UD", 12, ["111-116", "112-115", "113-114"]), null);
  assert.equal(cardMisfit("SD", 10, ["96-94", "94-96", "93-97"]), null);
  assert.equal(cardMisfit("MD", 10, ["95-95", "96-94", "97-93"]), null);
  assert.equal(cardMisfit("DRAW", 10, ["95-95", "96-94", "94-96"]), null);
  assert.equal(cardMisfit("TD", 7, ["59-55", "59-55", "58-56"]), null, "the unfinished round may be unscored");
});

test("round 343: cards that contradict the result say how", () => {
  assert.equal(cardMisfit("UD", 8, ["75-77", "75-77", "77-75"]), "kind");
  assert.equal(cardMisfit("SD", 12, ["116-112", "115-114", "114-114"]), "kind");
  assert.equal(cardMisfit("DRAW", 10, ["96-94", "96-94", "95-95"]), "winner");
  assert.equal(cardMisfit("MD", 10, ["96-94", "95-95", "95-95"]), "winner");
  assert.equal(cardMisfit("UD", 6, ["99-91", "99-91", "99-91"]), "rounds");
  assert.equal(cardMisfit("DRAW", 10, ["57-57", "57-57", "57-57"]), "rounds");
  assert.equal(cardMisfit("UD", 6, ["59-56", "116-112", "115-113"]), "mixed");
});

test("round 343: a stoppage, a missing card or an unreadable one is not judged", () => {
  assert.equal(cardMisfit("TKO", 6, ["49-46", "49-46", "49-46"]), null);
  assert.equal(cardMisfit("UD", 8, ["98-94"]), null);
  assert.equal(cardMisfit("UD", 8, ["80-72", "x", "80-72"]), null);
});

test("round 343: the committed results", async () => {
  const { default: fs } = await import("node:fs");
  const all = JSON.parse(fs.readFileSync("data/corrections/fights.json", "utf8")) as { result?: string; winner?: string; method?: string; endRound?: number; decided?: string }[];
  const mine = all.filter((e) => e.result && /round 343/.test(e.decided ?? ""));
  assert.equal(mine.length, 112);
  const of = (id: string) => mine.find((e) => e.result === id);
  assert.deepEqual([of("bda-b-68ce99efc3096c3e54151719")?.winner, of("bda-b-68ce99efc3096c3e54151719")?.method], ["draw", "DRAW"], "Fulghum v Stevens 2025");
  assert.deepEqual([of("bda-b-671cda713012a998846ecafb")?.method, of("bda-b-671cda713012a998846ecafb")?.endRound], ["DQ", 10], "Magdaleno v Vicente 2020");
  assert.equal(of("bda-b-6905aabaa08d0ebb0d8c0b51")?.method, "SD", "Kavaliauskas v Molina 2025: round 341's majority put back to the split");
});

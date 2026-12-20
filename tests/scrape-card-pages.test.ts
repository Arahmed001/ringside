import test from "node:test";
import assert from "node:assert/strict";
import { boutsWanting, cardPageBout, indexBouts, slugSurname } from "../lib/scrape/card-pages";

const claim = (fighter: string, status: string, url: string) => JSON.stringify({ kind: "weigh_in", event: { name: "Spence vs Garcia", date: "2019-03-16", fighters: ["Errol Spence Jr.", "Mikey García"] }, fighter, status, sourceUrl: url });

test("round 229: pages that name both boxers of a bout still wanting a second weight", () => {
  assert.equal(slugSurname("Errol Spence Jr."), "spence");
  assert.equal(slugSurname("Mikey García"), "garcia");
  const want = boutsWanting([claim("Errol Spence Jr.", "verified", "https://www.fightmag.com/a"), claim("Mikey García", "single_source", "https://www.fightmag.com/a")].join("\n"));
  assert.equal(want.length, 1, "one boxer verified is not enough");
  const by = indexBouts(want);
  assert.ok(cardPageBout("https://www.badlefthook.com/2019/3/16/1/spence-vs-garcia-results-live", undefined, by), "date from the address, either order");
  assert.ok(cardPageBout("https://www.boxing247.com/boxing-news/garcia-spence-weights-and-running-order/1", "2019-03-15T10:00:00Z", by), "date from lastmod");
  assert.equal(cardPageBout("https://www.badlefthook.com/2019/3/1/1/spence-vs-garcia-preview", undefined, by), null, "more than three days before");
  assert.equal(cardPageBout("https://www.badlefthook.com/2019/3/16/1/spence-garcia-talk-trash", undefined, by), null, "not a card-like page");
  assert.equal(cardPageBout("https://www.fightmag.com/2019/3/16/spence-vs-garcia-results", undefined, by), null, "the site that already gave the weight");
  assert.equal(cardPageBout("https://www.badlefthook.com/2019/3/16/1/spence-results", undefined, by), null, "one boxer only");
  assert.equal(boutsWanting([claim("Errol Spence Jr.", "verified", "u"), claim("Mikey García", "verified", "u")].join("\n")).length, 0, "both verified: nothing wanted");
});

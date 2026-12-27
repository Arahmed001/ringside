import { test } from "node:test";
import assert from "node:assert/strict";
import { fighterCorrectionProblems } from "../lib/fighter-merge";

const base = { reason: "A test reason long enough.", decided: "owner, 2026-12-27" };

test("round 284: country, clear and unlink may name a profile made from Wikidata (wikidata:Q...)", () => {
  assert.deepEqual(fighterCorrectionProblems({ ...base, country: "wikidata:Q77102", to: "Germany", instead: "United States", source: "https://en.wikipedia.org/wiki/Max_Schmeling" }), []);
  assert.deepEqual(fighterCorrectionProblems({ ...base, clear: "wikidata:Q77102", fields: ["nickname"] }), []);
  assert.deepEqual(fighterCorrectionProblems({ ...base, unlink: "wikidata:Q77102", wikidata: "Q77102" }), []);
  assert.ok(fighterCorrectionProblems({ ...base, country: "wikidata Q1 x", to: "Germany", source: "https://x.y" }).length);
});

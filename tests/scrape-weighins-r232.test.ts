import test from "node:test";
import assert from "node:assert/strict";
import { beforeComparison, proseWeights } from "../lib/scrape/weighins-prose";
import { SITES, WEIGH_IN_URL } from "../lib/scrape/sites";

// round 232: a comparison after the weight, and two more news sites

test("round 232: the words before a comparison that follows a weight are read; one before any weight leaves the sentence whole", () => {
  const s = "Munguia stepped on the scale Friday afternoon at 169.1 pounds (76.7 kilograms), more than a full pound than in each of his wins over Erik Bazinyan and John Ryder earlier this year.";
  assert.equal(beforeComparison(s), "Munguia stepped on the scale Friday afternoon at 169.1 pounds (76.7 kilograms), ");
  const old = "He hadn't weighed in at more than 140¾ pounds before.";
  assert.equal(beforeComparison(old), old);
  assert.equal(beforeComparison("Smith weighed 147 pounds."), "Smith weighed 147 pounds.");
  const page = [
    "Jaime Munguia and Bruno Surace weighed in on Friday.",
    s,
    "Paul Smith had not weighed more than 160 pounds in his last fight.",
  ].join("\n");
  const got = proseWeights(page, [{ date: "2024-12-14", red: "Jaime Munguia", blue: "Bruno Surace" }, { date: "2024-12-14", red: "Paul Smith", blue: "Tom Jones" }]);
  assert.deepEqual(got.map((p) => [p.fighter, p.lb, p.quote === s]), [["Jaime Munguia", 169.1, true]]);
});

test("round 232: Boxing News 24 and Boxing Insider are read for weigh-ins", () => {
  assert.equal(SITES.boxingnews24.name, "Boxing News 24");
  assert.equal(SITES.boxinginsider.name, "Boxing Insider");
  assert.ok(!("premierboxingchampions" in SITES), "a Cloudflare challenge: not read");
  assert.ok(WEIGH_IN_URL.test("/2024/12/munguia-vs-surace-weigh-in-results/"));
});

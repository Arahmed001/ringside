import test from "node:test";
import assert from "node:assert/strict";
import { WEIGHT_TOLERANCE, numberStated, numbersIn } from "../lib/research/text";

test("round 213: numbers written against lbs/kg or with a fraction are read, and a weight must be the one written", () => {
  assert.ok(numbersIn("Benn came in at 146lbs").includes(146));
  assert.ok(numbersIn("(69.3kg)").includes(69.3));
  assert.ok(numbersIn("Naoya Inoue (121½)").includes(121.5));
  assert.ok(numbersIn("at just 236 ¼ pounds").includes(236.25));
  assert.ok(numbersIn("Zinad, who weighed 174 1/4lbs,").includes(174.25));
  assert.deepEqual(numbersIn("$72.2 million"), [72.2, 72200000], "money as before");
  assert.ok(!numbersIn("the 3rd round").includes(3), "a number glued to other letters is still not read");
  const q = "Benn came in at 146lbs while Garcia was 145.5lbs, both clearing the 147 limit.";
  assert.ok(numberStated(146, q, WEIGHT_TOLERANCE) && numberStated(145.5, q, WEIGHT_TOLERANCE));
  assert.ok(!numberStated(145.5, "Benn came in at 146lbs.", WEIGHT_TOLERANCE), "Benn's 146 does not state Garcia's 145.5");
  assert.ok(numberStated(145.5, "Benn came in at 146lbs."), "the default (money) leeway is unchanged");
});

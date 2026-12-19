import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { isPlaceholder, realText } from "../lib/placeholder";

test("round 216: a feed's \"None\" or \"N/A\" is no nickname (Masanori Rikiishi “None”)", () => {
  for (const s of ["None", "none", "N/A", "n/a", "NA", "null", "-", "—", "?", " None "]) assert.ok(isPlaceholder(s), s);
  for (const s of ["Canelo", "The Monster", "Nonito", "Nana", "Baby Bull", "Na'im"]) assert.ok(!isPlaceholder(s), s);
  assert.equal(realText("None"), null);
  assert.equal(realText("  "), null);
  assert.equal(realText(null), null);
  assert.equal(realText("Canelo"), "Canelo");
});

test("round 216: the world, the vendor reader and the merge check all use it", () => {
  assert.match(fs.readFileSync("lib/world.ts", "utf8"), /nickname: realText\(r\.nickname/);
  assert.match(fs.readFileSync("lib/providers/boxing-data-api.ts", "utf8"), /const nick = realText\(cleanText\(f\.nickname/);
  assert.match(fs.readFileSync("lib/fighter-merge.ts", "utf8"), /if \(isPlaceholder\(r\.n\)\) continue;/);
});

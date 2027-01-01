import test from "node:test";
import assert from "node:assert/strict";
import { beltName } from "../lib/lineage";
import { titleName, titlesInNote } from "../lib/record-titles";
import { DIVISIONS } from "../lib/divisions";
import { parseRecordTable, recordRowsOf } from "../lib/watch/results";

/** Round 338: The Ring's titles are read by their own division; a belt with a word of its own is not the body's world title. */
test("a Ring title belongs to the division it names, whatever the fight is filed under", () => {
  const here = beltName("The Ring Featherweight Champion", "Featherweight"), filed = beltName("The Ring Featherweight Champion", "Super Featherweight");
  assert.deepEqual(filed, here);
  assert.equal(filed.division, "Featherweight");
  for (const d of DIVISIONS) assert.equal(beltName(titleName("The Ring", "", d.name), "Heavyweight").division, d.name);
  assert.equal(beltName("The Ring Women's Champion", "Flyweight").division, "Flyweight", "one that names none keeps the fight's");
});

const read = (n: string) => { const t = titlesInNote(n); return t === "unclear" ? t : t.map((x) => `${x.body}${x.kind && ` ${x.kind}`} ${x.division}`); };
test("a belt with a word of its own after the body is not a world title, known to us or not", () => {
  for (const n of ["Won vacant WBC–CABOFE light flyweight title", "Retained WBC FECONSUR middleweight title", "Won vacant WBC Middle East Silver light heavyweight title", "Won WBA Someplace lightweight title"]) assert.deepEqual(read(n), [], n);
});
test("a lesser belt after \"and\" or a comma does not take the world title away", () => {
  assert.deepEqual(read("Retained WBA (Regular) and WBC Silver light-heavyweight titles"), ["WBA Light Heavyweight"]);
  assert.deepEqual(read("Retained WBO and EBP (Super) light-heavyweight titles"), ["WBO Light Heavyweight"]);
  assert.deepEqual(read("Won WBA (Unified), WBC, IBO, The Ring, and inaugural WBF (Foundation) light heavyweight titles"), ["WBA Super Light Heavyweight", "WBC Light Heavyweight", "The Ring Light Heavyweight"]);
  assert.deepEqual(read("For vacant WBC world heavyweight title"), ["WBC Heavyweight"]);
});

test("nothing is read from an article whose record table is another fighter's", () => {
  const text = ["== Professional boxing record ==", "{| class=\"wikitable\"", "|-", "!No.", "!Result", "!Record", "!Opponent", "!Type", "!Round, time", "!Date", "!Location", "!Notes", "|-", "|1", "|Win", "|1–0", "|A Boxer", "|UD", "|12", "|18 May 2024", "|San Diego, California, U.S.", "|", "|}"].join("\n");
  assert.equal(parseRecordTable(text).length, 1);
  assert.equal(recordRowsOf("Denys_Berinchyk", text).length, 1);
  assert.equal(recordRowsOf("Sukhdeep_Singh_Chakria", text).length, 0);
  assert.equal(recordRowsOf("Sukhdeep Singh Chakria", text).length, 0);
});

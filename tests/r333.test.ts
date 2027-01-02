import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { beltName, boutTitles } from "../lib/lineage";
import { normalizeDivision, titleDivision } from "../lib/divisions";
import { titleBody } from "../lib/providers/boxing-data-api";
import type { World } from "../lib/world";
import type { BoutRow } from "../lib/types";
import type { FightCorrection } from "../lib/fight-corrections";

/** Round 333: the titles the supplier left out, entered from the fighters' own records. Whatever is added to the list later has to hold to the same rules. */
const all = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "corrections", "fights.json"), "utf8")) as FightCorrection[];
const titles = all.filter((c) => c.titles !== undefined);

test("a fight has one titles entry", () => {
  const seen = new Set<string>();
  for (const c of titles) { assert.ok(!seen.has(c.titles!), `${c.titles} is entered twice`); seen.add(c.titles!); }
  assert.ok(titles.length > 600);
});

test("every title entered is a belt the site can place: a body it knows, a division it has, and no belt twice in one fight", () => {
  for (const c of titles) {
    const keys = new Set<string>();
    for (const t of c.is!) {
      assert.ok(titleBody(t), `${c.reason}: ${t}`);
      const ring = /^The Ring (.+) Champion$/.exec(t);
      // the division the title names, as the champions page reads it: never another one because of the fight's own
      const named = ring ? normalizeDivision(ring[1]) : beltName(t, c.division ?? "").division;
      assert.ok(named && titleDivision(named) === named, `${c.reason}: ${t}`);
      if (c.division && c.is!.length === 1) assert.equal(named, c.division, c.reason);
      const key = `${ring ? "ring" : beltName(t, named!).key}|${named}`;
      assert.ok(!keys.has(key), `${c.reason}: ${t} twice`); keys.add(key);
    }
  }
});

test("no regional, silver or eliminator title is entered as a world one", () => {
  for (const c of titles) for (const t of c.is!) assert.doesNotMatch(t, /International|Continental|Silver|Gold|ABCO|Oriental|Asia|Youth|Latin|Eliminator|FECARBOX|CISBB/i, c.reason);
});

test("one body's titles in two divisions are two belts; the same belt written twice is one", () => {
  const w = { orgs: new Map([[1, { id: 1, name: "World Boxing Council" }]]) } as unknown as World;
  const fight = (more: string[]) => boutTitles(w, { title: "WBC World Welterweight Champion", titleOrgId: 1, moreTitles: more, weightClass: "Welterweight" } as unknown as BoutRow).map((t) => t.title);
  assert.deepEqual(fight(["WBC World Super Welterweight Champion"]), ["WBC World Welterweight Champion", "WBC World Super Welterweight Champion"]);
  assert.deepEqual(fight(["WBC World Welterweight"]), ["WBC World Welterweight Champion"]);
});

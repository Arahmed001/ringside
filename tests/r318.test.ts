import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeBoxer, miniFeed, providerOf, tempDb } from "./helpers";
import type { DatabaseSync } from "node:sqlite";

const cleanup = tempDb("r318");
const files = ["fighters", "fights"].map((k) => path.join(os.tmpdir(), `r318-${k}-${process.pid}.json`));
[process.env.FIGHTER_CORRECTIONS, process.env.FIGHT_CORRECTIONS] = files;
for (const f of files) fs.writeFileSync(f, "[]");
after(() => { cleanup(); for (const f of files) fs.rmSync(f, { force: true }); });

let fm: typeof import("../lib/fighter-merge"), db: DatabaseSync, load: () => Promise<unknown>;
const why = { source: "https://en.wikipedia.org/wiki/X", reason: "the supplier's year is wrong (test)", decided: "owner, 2026-12-30" };
const born = (ext: string) => ({ ...(db.prepare("SELECT birth_date d, birth_year y FROM boxers WHERE external_id = ?").get(ext) as object) });

before(async () => {
  fm = await import("../lib/fighter-merge");
  db = await (await import("../lib/db")).getDb();
  const f = miniFeed();
  f.boxers = [...f.boxers, makeBoxer("H", "Lightweight", { name: "Carlos H", birthYear: 2002 }), makeBoxer("D", "Lightweight", { name: "Devin H", birthYear: 1998 })];
  const ing = await import("../lib/ingest");
  load = () => ing.ingest(db, providerOf(f));
  await load();
});

test("a born entry needs a real date or a year, and its page", () => {
  for (const to of ["1971-01-23", "1988"]) assert.deepEqual(fm.fighterCorrectionProblems({ born: "bda-f-1", to, ...why }), []);
  for (const to of ["1971-02-30", "71", "1971-1-2", "1700"]) assert.ok(fm.fighterCorrectionProblems({ born: "bda-f-1", to, ...why }).length, to);
  assert.ok(fm.fighterCorrectionProblems({ born: "bda-f-1", to: "1988", reason: why.reason, decided: why.decided }).length, "no source");
  assert.ok(fm.fighterCorrectionProblems({ born: "bda-f-1", rename: "bda-f-1", to: "1988", ...why }).length, "one change per entry");
});

test("a born entry sets both fields, says so once, and holds after the supplier sends its year again", async () => {
  db.prepare("UPDATE boxers SET birth_date = '1997-11-17' WHERE external_id = 'D'").run(); // a Wikidata date beside the supplier's right year
  assert.deepEqual(fm.twoBirthYears(db).map((x) => [x.ext, x.date, x.year]), [["D", "1997-11-17", 1998]]);
  const list = [{ born: "H", to: "1971-01-23", ...why }, { born: "D", to: "1998-11-17", ...why }];
  const { correctionsStatus } = await import("../lib/corrections-status");
  const states = () => correctionsStatus(db, { fights: [], fighters: list }).map((s) => s.state);
  assert.deepEqual(states(), ["pending", "pending"]);
  assert.deepEqual(fm.applyFighterCorrections(db, list, null).born, ["Carlos H (H): 1971-01-23 (was 2002)", "Devin H (D): 1998-11-17 (was 1997-11-17, year 1998)"]);
  assert.deepEqual([born("H"), born("D")], [{ d: "1971-01-23", y: 1971 }, { d: "1998-11-17", y: 1998 }]);
  assert.equal(fm.applyFighterCorrections(db, list, null).born, undefined, "a second run has nothing to do");
  assert.deepEqual(states(), ["applied", "applied"]);
  assert.deepEqual(fm.twoBirthYears(db), []);
  fs.writeFileSync(files[0], JSON.stringify(list));
  await load();
  assert.deepEqual(born("H"), { d: "1971-01-23", y: 1971 }, "a load brings 2002 back, and the entry sets it right again");
});

test("a year alone keeps a held date of that year and drops one of another", () => {
  assert.deepEqual(fm.bornFields("1988", "1988-09-08"), { date: "1988-09-08", year: 1988 });
  assert.deepEqual(fm.bornFields("1988", "1989-09-08"), { date: null, year: 1988 });
});

test("the supplier's 1900 is an unknown year: not read, and taken off a profile stored with it", async () => {
  const { mapFighter } = await import("../lib/providers/boxing-data-api");
  const notes = new Proxy({} as Record<string, number>, { get: (t, k: string) => t[k] ?? 0 }) as never;
  assert.equal(mapFighter({ id: "1", name: "Nobody Known", birth_year: 1900 } as never, notes)?.birthYear, null);
  assert.equal(mapFighter({ id: "1", name: "Nobody Known", birth_year: 1901 } as never, notes)?.birthYear, 1901);
  db.prepare("INSERT INTO boxers (external_id, slug, name, birth_year) VALUES ('bda-f-1', 'n1', 'Nobody Known', 1900), ('wikidata:Q1', 'n2', 'Born Then', 1900)").run();
  assert.equal(fm.applyFighterCorrections(db, [], null).cleared.length, 1);
  assert.deepEqual([born("bda-f-1"), born("wikidata:Q1")], [{ d: null, y: null }, { d: null, y: 1900 }]);
});

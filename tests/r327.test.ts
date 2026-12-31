import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeBoxer, miniFeed, providerOf, tempDb } from "./helpers";
import type { DatabaseSync } from "node:sqlite";

/** Round 327: a `debut` entry sets the year turned professional and the first fight's date; the report lists any fight from before that year. */

const cleanup = tempDb("r327");
const files = ["fighters", "fights"].map((k) => path.join(os.tmpdir(), `r327-${k}-${process.pid}.json`));
const committed = path.join(process.cwd(), "data", "corrections", "fighters.json");
[process.env.FIGHTER_CORRECTIONS, process.env.FIGHT_CORRECTIONS] = files;
for (const f of files) fs.writeFileSync(f, "[]");
after(() => { cleanup(); for (const f of files) fs.rmSync(f, { force: true }); });

let fm: typeof import("../lib/fighter-merge"), db: DatabaseSync, load: () => Promise<unknown>;
const why = { source: "https://en.wikipedia.org/wiki/X", reason: "the supplier's year is wrong (test)", decided: "owner, 2026-12-31" };
const held = (ext: string) => ({ ...(db.prepare("SELECT debut_date d, turned_pro y FROM boxers WHERE external_id = ?").get(ext) as object) });

before(async () => {
  fm = await import("../lib/fighter-merge");
  db = await (await import("../lib/db")).getDb();
  const f = miniFeed();
  f.boxers = [...f.boxers, makeBoxer("K", "Lightweight", { name: "Andy C", turnedPro: 2011 }), makeBoxer("M", "Heavyweight", { name: "Arslan M", turnedPro: 2018 })];
  const ing = await import("../lib/ingest");
  load = () => ing.ingest(db, providerOf(f));
  await load();
});

test("a debut entry needs a real date or a year, and its page", () => {
  for (const to of ["2023-07-15", "2017"]) assert.deepEqual(fm.fighterCorrectionProblems({ debut: "bda-f-1", to, ...why }), []);
  for (const to of ["2023-02-30", "23", "soon"]) assert.ok(fm.fighterCorrectionProblems({ debut: "bda-f-1", to, ...why }).length, to);
  assert.ok(fm.fighterCorrectionProblems({ debut: "bda-f-1", to: "2017", reason: why.reason, decided: why.decided }).length, "no source");
  assert.ok(fm.fighterCorrectionProblems({ debut: "bda-f-1", born: "bda-f-1", to: "2017", ...why }).length, "one change per entry");
});

test("a debut entry sets the year and the date, says so once, and holds after the supplier sends its year again", async () => {
  const list = [{ debut: "K", to: "2023-07-15", ...why }, { debut: "M", to: "2017", ...why }];
  const { correctionsStatus } = await import("../lib/corrections-status");
  const states = () => correctionsStatus(db, { fights: [], fighters: list }).map((s) => s.state);
  assert.deepEqual(states(), ["pending", "pending"]);
  assert.deepEqual(fm.applyFighterCorrections(db, list, null).debut, ["Andy C (K): 2023-07-15 (was 2011)", "Arslan M (M): 2017 (was 2018)"]);
  assert.deepEqual([held("K"), held("M")], [{ d: "2023-07-15", y: 2023 }, { d: null, y: 2017 }]);
  assert.equal(fm.applyFighterCorrections(db, list, null).debut, undefined, "a second run has nothing to do");
  assert.deepEqual(states(), ["applied", "applied"]);
  fs.writeFileSync(files[0], JSON.stringify(list));
  await load();
  assert.deepEqual([held("K"), held("M")], [{ d: "2023-07-15", y: 2023 }, { d: null, y: 2017 }], "a load brings 2011 back, and the entry sets it right again");
});

test("a fight one year before the year turned professional is listed", () => {
  const a = (db.prepare("SELECT turned_pro y FROM boxers WHERE external_id = 'A'").get() as { y: number }).y; // the feed's one fight is from 2025
  db.prepare("UPDATE boxers SET turned_pro = 2026, birth_year = 1995 WHERE external_id = 'A'").run();
  assert.deepEqual(fm.tooEarlyFights(db, []).filter((x) => x.ext === "A").map((x) => [x.pro, x.first]), [[2026, "2025-01-10"]]);
  db.prepare("UPDATE boxers SET turned_pro = ? WHERE external_id = 'A'").run(a);
});

test("the round's entries: 14 debuts, 12 years emptied, each fighter once", () => {
  const mine = fm.loadFighterCorrections(committed).filter((c) => /round 327/.test(c.decided));
  assert.deepEqual([mine.filter((c) => c.debut).length, mine.filter((c) => c.clear).length], [14, 12]);
  assert.equal(new Set(mine.map((c) => c.debut ?? c.clear)).size, 26);
  assert.ok(mine.every((c) => c.debut || (c.fields!.length === 1 && c.fields![0] === "turned_pro")));
});

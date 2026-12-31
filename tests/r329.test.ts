import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeBoxer, miniFeed, providerOf, tempDb } from "./helpers";
import type { DatabaseSync } from "node:sqlite";

/** Round 329: the disputed mark goes when no fight is held any more, and Wikidata's death dates are taken with the corrections. */

const cleanup = tempDb("r329");
const files = ["fighters", "fights"].map((k) => path.join(os.tmpdir(), `r329-${k}-${process.pid}.json`));
[process.env.FIGHTER_CORRECTIONS, process.env.FIGHT_CORRECTIONS] = files;
for (const f of files) fs.writeFileSync(f, "[]");
after(() => { cleanup(); for (const f of files) fs.rmSync(f, { force: true }); });

let fm: typeof import("../lib/fighter-merge"), db: DatabaseSync;
const died = (ext: string) => (db.prepare("SELECT death_date d FROM boxers WHERE external_id = ?").get(ext) as { d: string | null }).d;
const link = (ext: string, qid: string, death: string | null) => {
  db.prepare("INSERT INTO wikidata_boxers (qid, name, death_date) VALUES (?, ?, ?)").run(qid, qid, death);
  db.prepare("UPDATE boxers SET wikidata_id = ? WHERE external_id = ?").run(qid, ext);
};

before(async () => {
  fm = await import("../lib/fighter-merge");
  db = await (await import("../lib/db")).getDb();
  const f = miniFeed();
  f.boxers = [...f.boxers, makeBoxer("H", "Lightweight", { name: "No Fights" }), makeBoxer("Y", "Lightweight", { name: "Year Only" })];
  await (await import("../lib/ingest")).ingest(db, providerOf(f));
});

test("the disputed mark goes from a fighter with no fight held, and stays where the held fights exceed the total", async () => {
  const { clearSettledMarks } = await import("../lib/in-records");
  const win = db.prepare("SELECT b.external_id x, b.name n FROM bouts v JOIN boxers b ON b.id = v.winner_id WHERE v.method IS NOT NULL LIMIT 1").get() as { x: string; n: string };
  db.prepare("UPDATE boxers SET record_disputed = 1, vendor_wins = 4, vendor_losses = 0, vendor_draws = 0 WHERE external_id = 'H'").run();
  db.prepare("UPDATE boxers SET record_disputed = 1, vendor_wins = 0, vendor_losses = 0, vendor_draws = 0 WHERE external_id = ?").run(win.x);
  assert.deepEqual(clearSettledMarks(db), ["No Fights"]);
  assert.equal((db.prepare("SELECT record_disputed d FROM boxers WHERE external_id = ?").get(win.x) as { d: number }).d, 1);
});

test("a linked fighter gets Wikidata's death date with the corrections; not before a held fight, nor from a year alone", () => {
  link("H", "Q901", "2021-01-15T00:00:00Z"); link("A", "Q902", "2020-01-01"); link("Y", "Q903", "2008"); // A boxed in 2025
  assert.deepEqual(fm.applyFighterCorrections(db, [], null).deaths, ["No Fights (2021-01-15)"]);
  assert.deepEqual([died("H"), died("A"), died("Y")], ["2021-01-15", null, null]);
  assert.equal(fm.applyFighterCorrections(db, [], null).deaths, undefined, "a second run has nothing to do");
});

test("a profile made by a split takes the death date on the same run", () => {
  db.prepare("UPDATE boxers SET wikidata_id = NULL WHERE external_id = 'A'").run(); // the wrong link of the test above
  db.prepare("INSERT INTO wikidata_boxers (qid, name, death_date) VALUES ('Q904', 'Older Man', '2026-06-01')").run();
  const entry = { split: "A", bouts: ["on:2025-01-10"], name: "Older Man", newId: "split:older-man", wikidata: "Q904", reason: "a namesake's fight (test)", decided: "owner, 2026-12-31" };
  assert.deepEqual(fm.applyFighterCorrections(db, [entry], null).deaths, ["Older Man (2026-06-01)"]);
  assert.equal(died("split:older-man"), "2026-06-01");
});

import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { miniFeed, providerOf, tempDb } from "./helpers";
import type { DatabaseSync } from "node:sqlite";

/** Round 330: past fights with no result: a result entry may give the scheduled rounds, and a fight that never took place is shown as cancelled. */

const cleanup = tempDb("r330");
const files = ["fighters", "fights"].map((k) => path.join(os.tmpdir(), `r330-${k}-${process.pid}.json`));
[process.env.FIGHTER_CORRECTIONS, process.env.FIGHT_CORRECTIONS] = files;
for (const f of files) fs.writeFileSync(f, "[]");
after(() => { cleanup(); for (const f of files) fs.rmSync(f, { force: true }); });

let fc: typeof import("../lib/fight-corrections"), db: DatabaseSync, ext: string, red: string;
const why = { source: "https://en.wikipedia.org/wiki/X", reason: "a test of the entry", decided: "owner, 2026-12-31" };
const row = () => db.prepare("SELECT winner_id w, method m, end_round e, rounds r, status s, red_id red FROM bouts WHERE external_id = ?").get(ext) as { w: number | null; m: string | null; e: number | null; r: number; s: string | null; red: number };
const blank = () => db.prepare("UPDATE bouts SET winner_id = NULL, method = NULL, end_round = NULL, rounds = 10, status = NULL WHERE external_id = ?").run(ext);

before(async () => {
  fc = await import("../lib/fight-corrections");
  db = await (await import("../lib/db")).getDb();
  await (await import("../lib/ingest")).ingest(db, providerOf(miniFeed()));
  ({ x: ext, red } = db.prepare("SELECT b.external_id x, r.external_id red FROM bouts b JOIN boxers r ON r.id = b.red_id JOIN events e ON e.id = b.event_id WHERE b.method IS NOT NULL ORDER BY e.date LIMIT 1").get() as { x: string; red: string });
});

test("a result sets the scheduled rounds when it gives them, and names the fighters it touched", () => {
  blank();
  const c = { result: ext, winner: red, method: "TKO", endRound: 3, rounds: 6, ...why };
  assert.deepEqual(fc.correctionProblems(c), []);
  assert.equal(fc.resultState(db, c), "differs");
  const r = fc.applyFightCorrections(db, [c]), b = row();
  assert.deepEqual([r.resultsSet, r.touched.length, b.w, b.m, b.e, b.r], [1, 2, b.red, "TKO", 3, 6]);
  assert.equal(fc.resultState(db, c), "same");
  assert.equal(fc.resultState(db, { ...c, rounds: 8 }), "differs", "a wrong distance is still to put right");
  assert.equal(fc.applyFightCorrections(db, [c]).resultsSet, 0);
  assert.match(fc.correctionProblems({ ...c, endRound: 7 }).join(), /not fewer than endRound/);
});

test("a fight that never took place is shown as cancelled, and one with a result is left alone", async () => {
  const { correctionsStatus } = await import("../lib/corrections-status");
  const c = { notHeld: ext, ...why }, state = () => correctionsStatus(db, { fights: [c], fighters: [] })[0].state;
  assert.deepEqual(fc.correctionProblems(c), []);
  assert.match(fc.correctionProblems({ ...c, source: undefined }).join(), /needs the source page/);
  const held = fc.applyFightCorrections(db, [c]); // it still has the result set above
  assert.deepEqual([held.notHeld, held.waiting.length, row().s, state()], [0, 1, null, "waiting"]);
  blank();
  assert.equal(state(), "pending");
  assert.equal(fc.applyFightCorrections(db, [c]).notHeld, 1);
  assert.deepEqual([row().s, state()], ["cancelled", "applied"]);
  assert.equal(fc.applyFightCorrections(db, [c]).notHeld, 0);
});

test("every committed entry is well formed, and no fight has two results", () => {
  const list = fc.loadFightCorrections(path.join(process.cwd(), "data", "corrections", "fights.json"));
  const ids = list.flatMap((c) => c.result ?? c.notHeld ?? []);
  assert.equal(new Set(ids).size, ids.length);
});

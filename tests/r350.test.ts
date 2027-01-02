import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { miniFeed, providerOf, tempDb } from "./helpers";
import type { DatabaseSync } from "node:sqlite";

/** Round 350: a fight that never took place says so on its own page, with the reason and the source when an entry of the file gives them. */

const cleanup = tempDb("r350");
const file = path.join(os.tmpdir(), `r350-fights-${process.pid}.json`);
process.env.FIGHT_CORRECTIONS = file;
fs.writeFileSync(file, "[]");
after(() => { cleanup(); fs.rmSync(file, { force: true }); });

let fc: typeof import("../lib/fight-corrections"), db: DatabaseSync, id: number, ext: string;
const entry = { source: "https://example.org/report", reason: "The opponent changed on the day.", decided: "owner, 2027-01-02" };

before(async () => {
  fc = await import("../lib/fight-corrections");
  db = await (await import("../lib/db")).getDb();
  await (await import("../lib/ingest")).ingest(db, providerOf(miniFeed()));
  ({ id, x: ext } = db.prepare("SELECT id, external_id x FROM bouts LIMIT 1").get() as { id: number; x: string });
});

test("the page is given the reason and source of a never-held entry, and nothing without one", () => {
  assert.equal(fc.whyCancelled(db, id), null);
  fs.writeFileSync(file, JSON.stringify([{ notHeld: ext, ...entry }]));
  assert.deepEqual(fc.whyCancelled(db, id), { reason: entry.reason, source: entry.source }, "read again when the file changes");
  assert.equal(fc.whyCancelled(db, -1), null);
});

test("the later decision still stands between a hand correction and the file", () => {
  const red = (db.prepare("SELECT r.external_id x FROM bouts b JOIN boxers r ON r.id = b.red_id WHERE b.id = ?").get(id) as { x: string }).x;
  fs.writeFileSync(file, JSON.stringify([{ result: ext, winner: red, method: "KO", endRound: 2, ...entry }]));
  assert.equal(fc.replacedByEntry(ext, "method", "2027-01-01T10:00:00Z"), true);
  assert.equal(fc.replacedByEntry(ext, "method", "2027-01-03T10:00:00Z"), false);
  assert.equal(fc.whyCancelled(db, id), null);
});

test("the fight page shows the label and the sentence", () => {
  const page = fs.readFileSync(path.join(process.cwd(), "app", "[locale]", "bouts", "[id]", "page.tsx"), "utf8");
  assert.match(page, /t\("Cancelled"\)/);
  assert.match(page, /did not take place on this date/);
});

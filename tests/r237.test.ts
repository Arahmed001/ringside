import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appendHistory, failedInARow, historyPath, HISTORY_KEEP, readHistory, type NightlyStatus } from "../lib/nightly-status";

test("round 237: the nightly history keeps the last nights, newest first, and counts failures in a row", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r237-")), file = historyPath(path.join(dir, "nightly-status.json"));
  const run = (day: number, result: NightlyStatus["result"], upd: number): NightlyStatus => ({ version: 1, started: `2026-12-${String(day).padStart(2, "0")}T03:30:00.000Z`, finished: `2026-12-${String(day).padStart(2, "0")}T03:34:00.000Z`,
    result, exitCode: upd, exitMeaning: "", steps: [{ name: "update", exitCode: upd, ok: upd === 0, message: "", seconds: 1, meaning: "" }], next: null } as unknown as NightlyStatus);
  assert.deepEqual(readHistory(file), []);
  appendHistory(file, run(1, "ok", 0));
  for (let d = 2; d <= 20; d++) appendHistory(file, run(d, d >= 18 ? "failed" : "ok", d >= 18 ? 1 : 0));
  const h = readHistory(file);
  assert.equal(h.length, HISTORY_KEEP);
  assert.equal(h[0]!.startedAt.slice(0, 10), "2026-12-20");
  assert.equal(failedInARow(h), 3);
  appendHistory(file, run(20, "failed", 1)); // the same run written twice stays one entry
  assert.equal(readHistory(file).length, HISTORY_KEEP);
  appendHistory(file, run(21, "ok", 0));
  assert.equal(failedInARow(readHistory(file)), 0);
  fs.rmSync(dir, { recursive: true });
});

test("round 237: the search box folds apostrophes, straight or curly, and keeps the split word; the Ask rules' normalize is unchanged", async () => {
  const { normalize, searchNormalize } = await import("../lib/fighter-search");
  assert.equal(searchNormalize("Cus D'Amato"), "cus damato d amato");
  assert.equal(searchNormalize("Cus D’Amato"), searchNormalize("Cus D'Amato"));
  for (const typed of ["amato", "damato", "d'amato", "D’Amato"]) for (const w of searchNormalize(typed).split(" ")) assert.ok(searchNormalize("Cus D'Amato").includes(w), typed);
  assert.equal(searchNormalize("José López"), "jose lopez");
  assert.equal(normalize("Canelo's record"), "canelo's record");
});

test("round 237: two neighbouring stored divisions give the heavier only when a fighter has no fights held", async () => {
  const { divisionFor } = await import("../lib/watch/history");
  const row = { date: "1950-01-01", quote: "W | KO | 3 | Somebody" } as unknown as Parameters<typeof divisionFor>[0];
  assert.deepEqual(divisionFor(row, { wc: "Welterweight", noFights: true }, { wc: "Super Welterweight" }), { division: "Super Welterweight", from: "the heavier of the two fighters' neighbouring divisions (as we hold them now)" });
  assert.ok("refused" in divisionFor(row, { wc: "Welterweight" }, { wc: "Super Welterweight" }), "two vendor fighters: their divisions now say nothing of 1950");
  assert.ok("refused" in divisionFor(row, { wc: "Welterweight", noFights: true }, { wc: "Middleweight", noFights: true }), "two apart: refused");
});

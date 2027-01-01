import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutWikipediaCopies } from "../lib/world";

type Row = { id: number; redId: number; blueId: number; date: string; status: "completed" | "scheduled" | "cancelled" | "postponed"; fromWikipedia?: true };
const row = (id: number, redId: number, blueId: number, date: string, wiki = false, status: Row["status"] = "completed"): Row => ({ id, redId, blueId, date, status, ...(wiki ? { fromWikipedia: true as const } : {}) });
const ids = (rows: Row[]) => withoutWikipediaCopies(rows).map((r) => r.id);

test("round 342: a Wikipedia fight the vendor also holds is left out, corners either way, within three days", () => {
  assert.deepEqual(ids([row(1, 5, 9, "2020-01-04"), row(2, 9, 5, "2020-01-01", true)]), [1]);
  assert.deepEqual(ids([row(1, 5, 9, "2020-01-05"), row(2, 9, 5, "2020-01-01", true)]), [1, 2]);
});

test("round 342: a cancelled vendor bout, another Wikipedia fight or another pair takes nothing out", () => {
  assert.deepEqual(ids([row(1, 5, 9, "2020-01-01", false, "cancelled"), row(2, 5, 9, "2020-01-01", true)]), [1, 2]);
  assert.deepEqual(ids([row(1, 5, 9, "2020-01-01", true), row(2, 5, 9, "2020-01-02", true)]), [1, 2]);
  assert.deepEqual(ids([row(1, 5, 91, "2020-01-01"), row(2, 59, 1, "2020-01-01", true)]), [1, 2]);
});

test("round 342: the same answer as comparing every fight with every other", () => {
  let seed = 7; const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const rows = Array.from({ length: 3000 }, (_, i) => row(i, rnd(25), 25 + rnd(25), new Date(Date.UTC(2020, 0, 1 + rnd(200))).toISOString().slice(0, 10), rnd(3) === 0, rnd(9) === 0 ? "cancelled" : "completed"));
  const slow = rows.filter((b) => !b.fromWikipedia || !rows.some((o) => !o.fromWikipedia && o.status !== "cancelled" && ((o.redId === b.redId && o.blueId === b.blueId) || (o.redId === b.blueId && o.blueId === b.redId)) && Math.abs(Date.parse(o.date) - Date.parse(b.date)) <= 3 * 86400000));
  assert.ok(slow.length < rows.length);
  assert.deepEqual(ids(rows), slow.map((r) => r.id));
});

test("round 342: production's number of fights takes a moment, not seconds", () => {
  const rows = Array.from({ length: 50_000 }, (_, i) => row(i, i % 9000, 9000 + (i * 7) % 9000, "2020-01-01", i % 5 === 0));
  const t0 = performance.now();
  withoutWikipediaCopies(rows);
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `took ${Math.round(ms)} ms; comparing every fight with every other took over 3,000`);
});

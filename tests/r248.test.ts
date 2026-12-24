import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { MAX_TRIES, retryDelayMs, serverBusy } from "../lib/review/busy";
import { SHORT_FROM, parseProcStat, stealShare } from "../lib/cpu-steal";

/**
 * Round 248: approving on the review page no longer freezes the site. On 24 December approving 68 changes held the site's only thread for some ten minutes on a
 * CPU-starved machine: every page answered 503 and the approval looked broken. What must hold here (the rest is in vendor-gate-groups and capacity-update):
 * the page tells "busy" from a real refusal and never sends a decision twice by itself; the CPU shortage is read from /proc/stat's steal time.
 */
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

test("busy, not refused: no answer, a gateway's 502/503/504, or an answer without our error code; a real refusal is not busy", () => {
  assert.equal(serverBusy({ ok: false, status: 0, data: { error: "network" } }), true);
  for (const s of [502, 503, 504]) assert.equal(serverBusy({ ok: false, status: s, data: {} }), true, String(s));
  assert.equal(serverBusy({ ok: false, status: 500, data: {} }), true, "a page that is not ours");
  assert.equal(serverBusy({ ok: false, status: 409, data: { error: "group_changed" } }), false);
  assert.equal(serverBusy({ ok: false, status: 403, data: { error: "forbidden" } }), false);
  assert.equal(serverBusy({ ok: true, status: 200, data: {} }), false);
});

test("the queue is read again after 5, 10, 15 and then every 20 seconds, for about ten minutes", () => {
  assert.deepEqual([1, 2, 3, 4, 9].map(retryDelayMs), [5000, 10000, 15000, 20000, 20000]);
  const total = Array.from({ length: MAX_TRIES }, (_, i) => retryDelayMs(i + 1)).reduce((a, b) => a + b, 0);
  assert.ok(total >= 9 * 60_000 && total <= 12 * 60_000, String(total));
});

test("the pages never send a decision again by themselves: a busy answer reads the list again, and says the decision may have gone through", () => {
  for (const f of ["components/UpdateGroups.tsx", "components/UpdateQueue.tsx"]) {
    const s = src(f);
    assert.match(s, /serverBusy\(r\)/, f);
    assert.match(s, /may already have gone through/, f);
    // the only POSTs are the ones the buttons make: none inside a timer
    assert.doesNotMatch(s, /setTimeout\([^)]*"POST"/, f);
  }
  assert.match(src("components/UpdateGroups.tsx"), /The server is busy\. Trying again in a moment/);
});

test("the review routes answer before the bookkeeping and rebuild the site's data in the background, not with every visitor waiting", () => {
  for (const f of ["app/api/review/updates/route.ts", "app/api/review/updates/groups/route.ts"]) {
    const s = src(f);
    assert.match(s, /"later"/, f);
    assert.match(s, /noteDataChanged\(\)/, f);
    assert.doesNotMatch(s, /bumpDbVersion/, f);
  }
});

test("steal time: the first cpu line of /proc/stat, the share the host took between two samples, short from 30%", () => {
  const a = parseProcStat("cpu  100 0 50 800 10 0 0 40 0 0\ncpu0 1 2 3 4 5 6 7 8\n")!;
  assert.deepEqual(a, { total: 1000, steal: 40 });
  const b = parseProcStat("cpu  150 0 60 840 10 0 0 140 0 0\n")!;
  assert.equal(stealShare(a, b), 100 / 200);
  assert.equal(stealShare(a, a), null);
  assert.equal(parseProcStat("intr 1 2 3"), null);
  assert.equal(parseProcStat("cpu 1 2 3"), null);
  assert.equal(SHORT_FROM, 0.3);
});

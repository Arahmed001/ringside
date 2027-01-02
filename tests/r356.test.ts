import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { matches, queuePage } from "../lib/watch/queue-page";

/** Round 356: the updates page: every waiting row can be reached and found, and a refusal is seen. */

function queue(n: number) {
  const acc = new DatabaseSync(":memory:");
  acc.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT);
    CREATE TABLE proposals (id INTEGER PRIMARY KEY, source TEXT, kind TEXT, target_key TEXT, label TEXT, old_json TEXT, new_json TEXT, evidence_json TEXT, status TEXT DEFAULT 'pending', first_seen TEXT, last_seen TEXT, decided_by INT, decided_at TEXT, note TEXT, checked_note TEXT, checked_at TEXT, checked_by TEXT)`);
  const ins = acc.prepare("INSERT INTO proposals (id, source, kind, target_key, label, evidence_json, first_seen, last_seen) VALUES (?, 'wikipedia:history', 'fight_added', ?, ?, ?, '2027-01-02', '2027-01-02')");
  for (let i = 1; i <= n; i++) ins.run(i, `history|${String(i).padStart(5, "0")}`, `Fighter ${i} v Someone`, JSON.stringify({ corroboration: "both fighters' articles agree" }));
  // the last two in order, and the only ones of their group: past the old limit of 500
  for (const i of [n + 1, n + 2]) ins.run(i, `history|9999${i}`, "Jorgelina Guanini v Raven Núñez, 2022-09-24", JSON.stringify({ corroboration: "the two fighters' articles disagree", disputed: {} }));
  return acc;
}
const DISPUTED = "wikipedia:history|fight_added|fight.disputed";

test("with 694 waiting, every row is reached page by page, once, and the count says how many there are", () => {
  const acc = queue(692), seen = new Set<number>();
  for (let offset = 0; offset < 694; offset += 100) {
    const p = queuePage(acc, { offset });
    assert.equal(p.total, 694); assert.deepEqual(p.kinds, { "wikipedia:history|fight_added": 694 });
    for (const r of p.items) seen.add(r.id);
  }
  assert.equal(seen.size, 694);
  assert.deepEqual(queuePage(acc, { limit: 0 }).items, [], "the counts alone");
});

test("a group's own rows are found wherever they are in the queue, and its checked part is apart", () => {
  const acc = queue(692);
  assert.deepEqual(queuePage(acc, { group: DISPUTED }).items.map((r) => r.id), [693, 694]);
  acc.exec("UPDATE proposals SET checked_note = 'looked' WHERE id = 693");
  assert.deepEqual(queuePage(acc, { group: DISPUTED }).items.map((r) => r.id), [694]);
  assert.deepEqual(queuePage(acc, { group: `${DISPUTED}.checked` }).items.map((r) => r.id), [693]);
});

test("the search: a number, a name without its accents, a date; every word must be there", () => {
  const acc = queue(692), ids = (q: string, group?: string) => queuePage(acc, { q, group }).items.map((r) => r.id);
  for (const q of ["694", "#694", "No. 694"]) assert.ok(ids(q).includes(694), q);
  assert.deepEqual(ids("nunez 2022-09-24"), [693, 694]);
  assert.deepEqual(ids("nunez 1999"), []);
  assert.deepEqual(ids("Fighter 7 ", DISPUTED), [], "inside the group only");
  assert.equal(matches({ id: 1961, label: "A v B, 2001-01-01" }, "1961"), true);
  assert.equal(matches({ id: 5, label: "A v B, 1961-01-14" }, "1961"), true, "a year is words of the line too");
  assert.equal(matches({ id: 5, label: "A 100% v B" }, "%"), true); assert.equal(matches({ id: 5, label: "A v B" }, "%"), false, "no wildcards");
});

test("decided rows come newest decision first", () => {
  const acc = queue(3);
  acc.exec("UPDATE proposals SET status = 'approved', decided_at = '2027-01-0' || id WHERE id <= 3");
  assert.deepEqual(queuePage(acc, { status: "approved" }).items.map((r) => r.id), [3, 2, 1]);
});

test("the page: a missing note is said at the note and not sent, the outcome is at the foot of the window, and disputed fights are never approved all at once", () => {
  const s = fs.readFileSync(path.join(process.cwd(), "components/UpdateQueue.tsx"), "utf8");
  assert.match(s, /withNote\(\(\) => decide\(\[r\.id\], "rejected"/); assert.match(s, /withNote\(\(\) => check\(r\.id, note\)\)/);
  assert.match(s, /sticky bottom-4[^]{0,200}role="status"/);
  assert.match(s, /!rows\.some\(\(r\) => [^\n]*\?\.disputed\) && \(confirm/);
  assert.match(s, /t\("No\. \{n\}", \{ n: r\.id \}\)/);
});

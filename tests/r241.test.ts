import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { webPhotosSource, WEB_PHOTOS_SOURCE_ID } from "../lib/photos/web";
import { applyAutomatically } from "../lib/watch/run";
import { PROPOSAL_SCHEMA } from "../lib/watch/schema";

/** Round 241: the promoters' pictures go on by themselves; news stories' pictures still wait for review. */
test("pending promoter pictures are applied by the run and marked approved with a note; news pictures and stale ones stay pending", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r241-"));
  process.env.DATABASE_PATH = path.join(dir, "main.db");
  fs.mkdirSync(path.join(dir, "fighter-photos"));
  for (const f of ["aaaaaaaaaaaaaaaa.webp", "bbbbbbbbbbbbbbbb.webp", "cccccccccccccccc.webp"]) fs.writeFileSync(path.join(dir, "fighter-photos", f), "x");
  const main = new DatabaseSync(":memory:");
  main.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, photo_url TEXT, photo_credit TEXT);
    INSERT INTO boxers VALUES (1,'b1','Bruce Carrington',NULL,NULL),(2,'b2','Moses Itauma',NULL,NULL),(3,'b3','Gabriela Fundora','https://upload.wikimedia.org/x.jpg',NULL);`);
  const acc = new DatabaseSync(":memory:");
  acc.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY); CREATE TABLE audit (id INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT, action TEXT NOT NULL, target TEXT, detail TEXT);${PROPOSAL_SCHEMA}`);
  const ev = (ext: string, file: string, kind: string) => JSON.stringify({ kind, apply: { ext, file, credit: kind === "news" ? "Boxing News" : "Top Rank", pageUrl: "https://example.org/p", kind } });
  const add = acc.prepare("INSERT INTO proposals (source, kind, target_key, label, evidence_json, fingerprint, first_seen, last_seen) VALUES (?, 'photo_found', ?, 'x', ?, 'f', 'now', 'now')");
  add.run(WEB_PHOTOS_SOURCE_ID, "photo|b1", ev("b1", "aaaaaaaaaaaaaaaa.webp", "promoter"));
  add.run(WEB_PHOTOS_SOURCE_ID, "photo|b2", ev("b2", "bbbbbbbbbbbbbbbb.webp", "news"));
  add.run(WEB_PHOTOS_SOURCE_ID, "photo|b3", ev("b3", "cccccccccccccccc.webp", "promoter"));
  assert.deepEqual(applyAutomatically(webPhotosSource, main, acc, "2026-12-22T08:00:00Z"), { applied: 1, refused: 1 });
  const photos = main.prepare("SELECT photo_url FROM boxers ORDER BY id").all() as { photo_url: string | null }[];
  assert.equal(photos[0].photo_url, "/api/fighter-photo/aaaaaaaaaaaaaaaa.webp", "the promoter's picture is on");
  assert.equal(photos[1].photo_url, null, "the news picture waits");
  assert.equal(photos[2].photo_url, "https://upload.wikimedia.org/x.jpg", "a photo already held is never replaced");
  const st = acc.prepare("SELECT target_key, status, decided_by, note FROM proposals ORDER BY id").all() as { target_key: string; status: string; decided_by: number | null; note: string | null }[];
  assert.deepEqual(st.map((s) => s.status), ["approved", "pending", "pending"]);
  assert.equal(st[0].decided_by, null);
  assert.match(st[0].note!, /^applied by the run: a promoter's (or a sanctioning body's )?picture/);
  assert.equal((acc.prepare("SELECT action FROM audit").get() as { action: string }).action, "update.auto_approve");
  assert.deepEqual(applyAutomatically(webPhotosSource, main, acc), { applied: 0, refused: 1 }, "nothing twice");
});

test("coming fights: only those on both schedules with both names as held go on by themselves", async () => {
  const { fixturesSource } = await import("../lib/watch/fixtures");
  const when = fixturesSource.autoApply!.when;
  const p = (evidence: unknown) => ({ kind: "fight_scheduled", targetKey: "fixture|x", evidence });
  assert.equal(when(p({ corroboration: "both schedules" })), true);
  assert.equal(when(p({ corroboration: "both schedules", spelled: ["Jon Smith"] })), false, "a name matched by its spelling waits");
  assert.equal(when(p({ corroboration: "Boxing News 24" })), false, "one schedule only waits");
});

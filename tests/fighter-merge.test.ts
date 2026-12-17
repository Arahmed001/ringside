import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeBoxer, miniFeed, providerOf, tempDb } from "./helpers";
import type { DatabaseSync } from "node:sqlite";
import type { FeedData } from "../lib/feed";
import type { FighterCorrection } from "../lib/fighter-merge";

const cleanup = tempDb("fighter-merge");
const file = path.join(os.tmpdir(), `fighter-corrections-${process.pid}.json`);
process.env.FIGHTER_CORRECTIONS = file;
process.env.FIGHT_CORRECTIONS = path.join(os.tmpdir(), `fighter-merge-fights-${process.pid}.json`);
fs.writeFileSync(process.env.FIGHT_CORRECTIONS, "[]");
after(() => { cleanup(); for (const f of [file, process.env.FIGHT_CORRECTIONS!]) fs.rmSync(f, { force: true }); });
let fm: typeof import("../lib/fighter-merge");
let lib: { ingest: typeof import("../lib/ingest").ingest; recompute: typeof import("../lib/ingest").recomputeRatings; getDb: typeof import("../lib/db").getDb; acc: typeof import("../lib/accounts/store").accountsDb };
let db: DatabaseSync;

/** Fighter A under a second profile, A2 (the supplier's older record: an earlier fight, a stance A lacks); C and D are two people with one name. */
function feed(): FeedData {
  const f = miniFeed();
  f.events = [...f.events, { externalId: "E0", name: "Early Night", date: "2023-03-01", venue: "Hall", city: "Leeds", country: "England" }];
  f.boxers = [
    { ...f.boxers[0], stance: null, birthDate: "1995-06-08", birthYear: 1995, country: "England", heightCm: 173 }, f.boxers[1],
    makeBoxer("A2", "Lightweight", { name: f.boxers[0].name, stance: "Orthodox", birthDate: "1995-06-08", birthYear: 1995, country: "England", heightCm: 173, birthPlace: "Sunderland" }),
    makeBoxer("X", "Lightweight", { name: "Opponent X" }),
  ];
  f.bouts = [...f.bouts, { externalId: "E0-1", eventExternalId: "E0", redExternalId: "A2", blueExternalId: "X", weightClass: "Lightweight", rounds: 6, winnerExternalId: "A2", method: "UD", endRound: 6, title: null, position: 0 }];
  f.weighIns = [...f.weighIns, { boutExternalId: "E0-1", boxerExternalId: "A2", officialLb: 134, limitLb: 135, madeWeight: true }];
  return f;
}
const MERGE: FighterCorrection = { merge: "A2", into: "A", reason: "one person under two profiles (test)", decided: "owner, 2026-12-18" };
const fightsOf = (ext: string) => (db.prepare("SELECT count(*) n FROM bouts b JOIN boxers x ON x.id IN (b.red_id, b.blue_id) WHERE x.external_id = ?").get(ext) as { n: number }).n;
const row = (ext: string) => db.prepare("SELECT id, slug, stance, birth_place, debut_date FROM boxers WHERE external_id = ?").get(ext) as { id: number; slug: string; stance: string | null; birth_place: string | null } | undefined;

before(async () => {
  fm = await import("../lib/fighter-merge");
  const ing = await import("../lib/ingest");
  lib = { ingest: ing.ingest, recompute: ing.recomputeRatings, getDb: (await import("../lib/db")).getDb, acc: (await import("../lib/accounts/store")).accountsDb };
  db = await lib.getDb();
});

test("the report finds the two profiles; a merge moves the fights, weights and follows, fills blanks, keeps the old address; the next load does not undo it", async () => {
  fs.writeFileSync(file, "[]");
  await lib.ingest(db, providerOf(feed()));
  const found = fm.findDuplicateFighters(db, []);
  assert.equal(found.length, 1);
  assert.equal(found[0].level, "same birth date");
  assert.deepEqual(found[0].profiles.map((p) => p.ext).sort(), ["A", "A2"]);
  assert.deepEqual(found[0].against, []);

  const oldSlug = row("A2")!.slug, keptSlug = row("A")!.slug;
  // people attached things to both profiles
  const acc = lib.acc();
  acc.prepare("INSERT INTO users (id, username, pw_hash, created_at) VALUES (1, 'u1', 'x', '2026-01-01'), (2, 'u2', 'x', '2026-01-01')").run();
  acc.prepare("INSERT INTO watchlist (user_id, boxer_ext, added_at) VALUES (1, 'A2', '2026-01-01'), (1, 'A', '2026-01-01'), (2, 'A2', '2026-01-01')").run();
  acc.prepare("INSERT INTO picks (user_id, bout_ext, boxer_ext, picked_at) VALUES (1, 'E0-1', 'A2', '2026-01-01')").run();
  acc.prepare("INSERT INTO forum_threads (id, kind, subject_ext, created_at, last_post_at, post_count) VALUES (10, 'boxer', 'A2', '2026-01-01', '2026-02-01', 1), (11, 'boxer', 'A', '2026-01-01', '2026-01-05', 1)").run();
  acc.prepare("INSERT INTO forum_posts (thread_id, user_id, body, created_at) VALUES (10, 1, 'old profile', '2026-02-01'), (11, 2, 'kept profile', '2026-01-05')").run();

  fs.writeFileSync(file, JSON.stringify([MERGE]));
  const r = fm.applyFighterCorrections(db, [MERGE], acc);
  lib.recompute(db);
  assert.equal(r.merged.length, 1); assert.equal(r.merged[0].fights, 1);
  assert.equal(row("A2"), undefined);
  assert.equal(fightsOf("A"), 2);
  const a = row("A")!;
  assert.equal(a.stance, "Orthodox", "a blank on the kept profile is filled");
  assert.equal(a.birth_place, "Sunderland");
  assert.equal((db.prepare("SELECT count(*) n FROM weigh_ins WHERE boxer_id = ?").get(a.id) as { n: number }).n, 2, "the old profile's weigh-in moved");
  assert.deepEqual({ ...(db.prepare("SELECT boxer_id FROM boxer_aliases WHERE slug = ?").get(oldSlug) as object) }, { boxer_id: a.id });
  // the accounts: one follow each (no double), the pick, one thread with both posts
  assert.deepEqual((acc.prepare("SELECT user_id u, boxer_ext b FROM watchlist ORDER BY u").all() as object[]).map((x) => ({ ...x })), [{ u: 1, b: "A" }, { u: 2, b: "A" }]);
  assert.equal((acc.prepare("SELECT boxer_ext b FROM picks").get() as { b: string }).b, "A");
  assert.deepEqual((acc.prepare("SELECT id, post_count, last_post_at FROM forum_threads WHERE kind = 'boxer'").all() as object[]).map((x) => ({ ...x })), [{ id: 11, post_count: 2, last_post_at: "2026-02-01" }]);

  // the supplier sends the old profile again on the next update: the load puts it back, then merges it again
  await lib.ingest(db, providerOf(feed()));
  assert.equal(row("A2"), undefined, "merged again after the load");
  assert.deepEqual((db.prepare("SELECT slug FROM boxer_aliases").all() as { slug: string }[]).map((x) => x.slug), [oldSlug], "the passing address of the copy sent again is not kept");
  assert.equal(fightsOf("A"), 2);
  assert.equal(fm.findDuplicateFighters(db, [MERGE]).length, 0);
  // the old address still finds the kept profile
  const { getWorld } = await import("../lib/world");
  const w = await getWorld();
  assert.equal(w.bySlug.get(oldSlug)?.slug, keptSlug);
  // a second apply does nothing
  assert.equal(fm.applyFighterCorrections(db, [MERGE], acc).merged.length, 0);
});

test("two profiles that met in the ring are never merged; a missing profile to keep waits; bad entries are refused", () => {
  db.prepare("INSERT INTO boxers (external_id, slug, name) VALUES ('P1', 'same-name', 'Same Name'), ('P2', 'same-name-2', 'Same Name')").run();
  const ev = (db.prepare("SELECT id FROM events LIMIT 1").get() as { id: number }).id;
  const id = (e: string) => row(e)!.id;
  db.prepare("INSERT INTO bouts (external_id, event_id, red_id, blue_id, method) VALUES ('P-BOUT', ?, ?, ?, 'UD')").run(ev, id("P1"), id("P2"));
  const r = fm.applyFighterCorrections(db, [{ merge: "P2", into: "P1", reason: "looks like one person", decided: "owner, 2026-12-18" }, { merge: "P2", into: "NOPE", reason: "keep is not loaded here", decided: "owner, 2026-12-18" }], null);
  assert.equal(r.merged.length, 0);
  assert.match(r.refused[0], /fought each other/);
  assert.match(r.waiting[0], /NOPE/);
  assert.ok(row("P2"));
  assert.deepEqual(fm.fighterCorrectionProblems({ merge: "A", reason: "short", decided: "x" } as FighterCorrection), ["merge and into go together", "reason is required", "decided needs who and the date (yyyy-mm-dd)"]);
  assert.deepEqual(fm.fighterCorrectionProblems({ different: ["A", "A"], reason: "two people, one name", decided: "owner, 2026-12-18" }), ["different needs two fighter ids"]);
});

test("a pair marked different is listed as decided, not as open", () => {
  db.prepare("UPDATE boxers SET birth_date = '1990-01-01' WHERE external_id IN ('P1', 'P2')").run();
  const found = fm.findDuplicateFighters(db, [{ different: ["P2", "P1"], reason: "two people, one name", decided: "owner, 2026-12-18" }]);
  const p = found.find((c) => c.profiles.some((x) => x.ext === "P1"))!;
  assert.equal(p.decided, "different");
  assert.match(p.against.join(), /fought each other/);
});

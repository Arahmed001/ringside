import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeBoxer, miniFeed, providerOf, tempDb } from "./helpers";
import type { DatabaseSync } from "node:sqlite";

const cleanup = tempDb("r317");
const files = ["fighters", "fights"].map((k) => path.join(os.tmpdir(), `r317-${k}-${process.pid}.json`));
[process.env.FIGHTER_CORRECTIONS, process.env.FIGHT_CORRECTIONS] = files;
for (const f of files) fs.writeFileSync(f, "[]");
after(() => { cleanup(); for (const f of files) fs.rmSync(f, { force: true }); });

let fm: typeof import("../lib/fighter-merge"), hist: typeof import("../lib/watch/history"), nb: typeof import("../lib/watch/new-boxers"), ids: typeof import("../lib/boxer-id");
let db: DatabaseSync;
const why = { reason: "one person under two profiles (test)", decided: "owner, 2026-12-30" };
const one = <T>(sql: string, ...a: (string | number)[]) => db.prepare(sql).get(...a) as T;
const person = (qid: string, name: string, x: object = {}) => ({ kind: "boxer_added", targetKey: `boxer|${qid}`, old: null, new: null, evidence: { apply: { qid, name, sex: "male", weightClass: "Lightweight", ...x } } });
const fight = (date: string, red: string, blue: string, winner: string | null) => ({ kind: "fight_added", targetKey: `f|${date}`, old: null, new: null, evidence: { apply: {
  newCard: { externalId: `wikipedia:event:${date}:${red}:${blue}`, name: "A card", date }, eventExternalId: `wikipedia:event:${date}:${red}:${blue}`, redExternalId: red, blueExternalId: blue, winnerExternalId: winner, method: "UD", endRound: 10, rounds: 10, weightClass: "Lightweight" } } });

before(async () => {
  fm = await import("../lib/fighter-merge"); hist = await import("../lib/watch/history"); nb = await import("../lib/watch/new-boxers"); ids = await import("../lib/boxer-id");
  db = await (await import("../lib/db")).getDb();
  const f = miniFeed();
  f.boxers = [...f.boxers, makeBoxer("K", "Lightweight", { name: "Kenshiro Teraji", birthYear: 1992 }), makeBoxer("Y", "Lightweight", { name: "Billy Dib", birthYear: 1985 }), makeBoxer("O", "Lightweight", { name: "Opponent O" })];
  f.events = [...f.events, { externalId: "EK", name: "K v O", date: "2020-05-02", venue: "Hall", city: "Leeds", country: "England" }];
  f.bouts = [...f.bouts, { externalId: "EK-1", eventExternalId: "EK", redExternalId: "K", blueExternalId: "O", weightClass: "Lightweight", rounds: 10, winnerExternalId: "K", method: "UD", endRound: 10, title: null, position: 0 } as (typeof f.bouts)[number]];
  await (await import("../lib/ingest")).ingest(db, providerOf(f));
});

test("a merge and a different may name a profile made from Wikidata", () => {
  assert.deepEqual(fm.fighterCorrectionProblems({ merge: "wikidata:Q30014532", into: "bda-f-1", ...why }), []);
  assert.deepEqual(fm.fighterCorrectionProblems({ different: ["wikidata:Q1", "bda-f-1"], ...why }), []);
  assert.ok(fm.fighterCorrectionProblems({ merge: "wikidata:Q1 x", into: "bda-f-1", ...why }).length);
});

test("one fight under two opponents is reported; the merge ends it, keeps the names and the death date, and leaves a birth date of another year out", async () => {
  assert.equal(nb.applyNewBoxer(db, person("Q1", "Ken Shiro", { birthDate: "1992-01-06", birthYear: 1992, aliases: ["Ken Shirō"], deathDate: "2025-01-02", roles: ["trainer"] })).ok, true);
  assert.equal(nb.applyNewBoxer(db, person("Q2", "William Dib", { birthDate: "1982-08-17", birthYear: 1982 })).ok, true);
  assert.equal(hist.applyHistory(db, fight("2016-08-07", "wikidata:Q1", "wikidata:Q2", "wikidata:Q1")).ok, true);
  // the supplier's fight of 2 May 2020, added again for the second profile (the opponent was not seen as busy then)
  db.prepare("INSERT INTO events (external_id, name, date) VALUES ('wikipedia:event:x', 'O v Ken Shiro', '2020-05-02')").run();
  db.prepare(`INSERT INTO bouts (external_id, event_id, red_id, blue_id, weight_class, rounds, winner_id, method, position) SELECT 'wikipedia:x', e.id, o.id, k.id, 'Lightweight', 10, k.id, 'UD', 0
    FROM events e, boxers o, boxers k WHERE e.external_id = 'wikipedia:event:x' AND o.external_id = 'O' AND k.external_id = 'wikidata:Q1'`).run();
  const night = fm.sameNightOpponents(db, []);
  assert.deepEqual(night.map((n) => [n.boxer, n.profiles.map((p) => p.ext).sort()]), [["Opponent O", ["K", "wikidata:Q1"]]]);
  assert.equal(fm.sameNightOpponents(db, [{ different: ["K", "wikidata:Q1"], ...why }]).length, 0);

  const list = [{ merge: "wikidata:Q1", into: "K", ...why }, { merge: "wikidata:Q2", into: "Y", ...why }];
  assert.equal(fm.applyFighterCorrections(db, list, null).merged.length, 2);
  const k = one<{ birth_date: string; death_date: string; roles: string; aliases: string; wikidata_id: string }>("SELECT birth_date, death_date, roles, aliases, wikidata_id FROM boxers WHERE external_id = 'K'");
  assert.deepEqual({ ...k, aliases: JSON.parse(k.aliases) }, { birth_date: "1992-01-06", death_date: "2025-01-02", roles: '["trainer"]', aliases: ["Ken Shiro", "Ken Shirō"], wikidata_id: "Q1" });
  const y = one<{ birth_date: string | null; birth_year: number }>("SELECT birth_date, birth_year FROM boxers WHERE external_id = 'Y'");
  assert.deepEqual({ ...y }, { birth_date: null, birth_year: 1985 });
  assert.equal(hist.dropWikiDuplicates(db), 1, "the Wikipedia copy of the 2020 fight goes");
  assert.equal(one<{ n: number }>("SELECT count(*) n FROM events WHERE external_id = 'wikipedia:event:x'").n, 0);
  assert.equal(fm.sameNightOpponents(db, []).length, 0);
  assert.equal(fm.applyFighterCorrections(db, list, null).merged.length, 0, "nothing the second time");
});

test("after the merge the old id leads to the kept profile: its fights go there, and the second profile is not made again", () => {
  const k = one<{ id: number }>("SELECT id FROM boxers WHERE external_id = 'K'").id;
  assert.equal(ids.boxerIdOf(db, "K"), k);
  assert.equal(ids.boxerIdOf(db, "wikidata:Q1"), k);
  assert.equal(ids.boxerIdOf(db, "wikidata:Q99"), null);
  assert.equal(ids.boxerIdOf(db, null), null);
  db.prepare("UPDATE boxers SET wikidata_id = 'Q77' WHERE external_id = 'K'").run(); // the kept profile has another item of its own (Rakhimov)
  assert.deepEqual(nb.applyNewBoxer(db, person("Q1", "Ken Shiro")), { ok: false, error: "stale" });
  assert.equal(hist.applyHistory(db, fight("2017-01-05", "wikidata:Q1", "O", "wikidata:Q1")).ok, true);
  assert.equal(one<{ w: number }>("SELECT winner_id w FROM bouts b JOIN events e ON e.id = b.event_id WHERE e.date = '2017-01-05'").w, k);
  assert.equal(hist.applyHistory(db, fight("2020-05-02", "O", "wikidata:Q1", "wikidata:Q1")).ok, false, "the supplier holds it");
});

test("the committed corrections: 58 merges and 2 splits of round 317, no profile merged twice or kept after it went", () => {
  const all = fm.loadFighterCorrections(path.join(process.cwd(), "data", "corrections", "fighters.json"));
  const r = all.filter((c) => c.decided.includes("round 317"));
  assert.equal(r.filter((c) => c.merge?.startsWith("wikidata:")).length, 47);
  assert.equal(r.filter((c) => c.merge?.startsWith("bda-")).length, 11);
  assert.equal(r.filter((c) => c.splitInto).length, 2);
  const gone = all.flatMap((c) => c.merge ?? []);
  assert.equal(new Set(gone).size, gone.length);
  for (const c of all) for (const id of [c.into, c.splitInto]) assert.ok(!id || !gone.includes(id), `${id} is kept in one entry and merged away in another`);
});

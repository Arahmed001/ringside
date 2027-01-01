import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { tempDb } from "./helpers";

/**
 * Round 348: a correction entered by hand on the site and an entry of data/corrections/fights.json may speak about the same field of one fight: the later
 * decision stands, when the site starts, after a load and on the fight's page.
 */
const cleanup = tempDb("r348");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r348-")), file = path.join(dir, "fights.json");
process.env.FIGHT_CORRECTIONS = file;
after(async () => { (await import("../lib/accounts/store")).closeAccountsDb(); cleanup(); fs.rmSync(dir, { recursive: true, force: true }); });

test("round 348: the later of a hand correction and a file entry stands", async () => {
  const main: DatabaseSync = await (await import("../lib/db")).getDb();
  const acc = (await import("../lib/accounts/store")).accountsDb();
  const users = await import("../lib/accounts/users"), C = await import("../lib/accounts/corrections"), F = await import("../lib/fight-corrections");
  const made = await users.createUser("ada_admin", "a-long-passphrase-for-tests-1", acc);
  if ("error" in made) throw new Error(made.error);
  users.setRole("ada_admin", "admin", acc);
  const admin = { ...made.user, role: "admin" as const };
  const b = main.prepare("SELECT b.id, b.external_id e, b.end_round er, b.rounds n, w.external_id w FROM bouts b JOIN boxers w ON w.id = b.winner_id WHERE b.method = 'KO' AND b.end_round > 1 ORDER BY b.id LIMIT 1").get() as { id: number; e: string; er: number; n: number; w: string };
  const held = () => ({ ...main.prepare("SELECT method m, end_round er FROM bouts WHERE id = ?").get(b.id) });
  const notes = () => C.boutPageNotes(main, b.id, acc).map((n) => n.field);
  const entry = (day: string, extra = {}) => fs.writeFileSync(file, JSON.stringify([{ result: b.e, winner: b.w, method: "KO", source: "https://example.org/report", reason: "the referee counted to ten", decided: `owner, ${day}`, ...extra }]));

  const r = C.adminCorrectBout(admin, { boutExt: b.e, method: "TKO", endRound: b.er - 1, sourceUrl: "https://example.org/a", quote: "stopped in the round before", reason: "The article's text says it was stopped." }, main, acc);
  assert.ok(r.ok, JSON.stringify(r));
  acc.prepare("UPDATE reports SET reviewed_at = '2026-12-24T16:18:36.894Z'").run();
  C.applyCorrections(main, acc);
  assert.deepEqual(held(), { m: "TKO", er: b.er - 1 }, "no entry: the hand correction stands");

  entry("2027-01-02");
  F.applyFightCorrections(main);
  C.applyCorrections(main, acc); // what every start of the site does
  assert.deepEqual(held(), { m: "KO", er: b.er - 1 }, "the entry decides the method; the round it does not name stays as corrected by hand");
  assert.deepEqual(notes(), ["end_round"], "the page does not show the replaced one");

  entry("2026-12-20");
  F.applyFightCorrections(main);
  C.applyCorrections(main, acc);
  assert.deepEqual(held(), { m: "TKO", er: b.er - 1 }, "a hand correction made after the entry was decided stands over it");
  assert.deepEqual(notes().sort(), ["end_round", "method"]);

  entry("2026-12-24", { endRound: b.er });
  assert.equal(F.replacedByEntry(b.e, "end_round", "2026-12-24T01:00:00Z"), true, "the same day: the entry");
  assert.equal(F.replacedByEntry(b.e, "rounds", "2026-12-24T01:00:00Z"), false);
  fs.rmSync(file);
  assert.equal(F.replacedByEntry(b.e, "method", "2026-12-24T01:00:00Z"), false, "no file, nothing decided");
  fs.writeFileSync(file, "[");
  const said = console.error; console.error = () => {};
  try { assert.equal(F.replacedByEntry(b.e, "method", "2026-12-24T01:00:00Z"), false, "a file that cannot be read does not stop a page"); } finally { console.error = said; }
});

test("round 348: an old fight from Wikipedia may have been set for twenty rounds; the supplier's may not", async () => {
  const { correctionProblems } = await import("../lib/fight-corrections");
  const c = { winner: "wikidata:Q2", method: "KO", endRound: 2, rounds: 20, source: "https://example.org/a", reason: "a scheduled twenty rounds", decided: "owner, 2027-01-02" };
  assert.deepEqual(correctionProblems({ ...c, result: "wikipedia:wikipedia:event:1917-12-17:wikidata:Q1:wikidata:Q2:wikidata:Q1:wikidata:Q2" }), []);
  assert.match(correctionProblems({ ...c, result: "bda-b-696faa83112ecc42c354afe8" }).join(), /1-15/);
});

test("round 348: a replaced hand correction does not move to the supplier's copy of the fight", async () => {
  const main: DatabaseSync = await (await import("../lib/db")).getDb();
  const acc = (await import("../lib/accounts/store")).accountsDb();
  const { handOver } = await import("../lib/watch/handover");
  const [a, b] = main.prepare("SELECT id, external_id ext FROM boxers ORDER BY id LIMIT 2 OFFSET 30").all() as { id: number; ext: string }[];
  const bout = (ext: string, card: string) => {
    main.prepare("INSERT INTO events (external_id, name, date) VALUES (?, 'card', '2026-12-27')").run(card);
    main.prepare("INSERT INTO bouts (external_id, event_id, red_id, blue_id, winner_id, method, end_round, rounds, weight_class) VALUES (?, (SELECT id FROM events WHERE external_id = ?), ?, ?, ?, 'KO', 5, 10, 'Welterweight')").run(ext, card, a.id, b.id, a.id);
  };
  bout("wikipedia:bout:r348", "wikipedia:event:2026-12-27:r348");
  const id = Number(acc.prepare("INSERT INTO reports (kind, target_type, target_ext, field, proposed_value, shown_value, source_url, quote, status, state, by_admin, created_at, reviewed_at) VALUES ('error', 'bout', 'wikipedia:bout:r348', 'method', 'TKO', 'KO', 'https://example.org/a', 'stopped in the fifth', 'accepted', 'active', 1, '2026-12-28', '2026-12-28T04:00:00Z')").run().lastInsertRowid);
  fs.writeFileSync(file, JSON.stringify([{ result: "wikipedia:bout:r348", winner: a.ext, method: "KO", source: "https://example.org/b", reason: "the referee counted to ten", decided: "owner, 2027-01-02" }]));
  bout("r348-vendor", "r348-vendor-card");
  const h = handOver(main, acc, null);
  assert.deepEqual(h.map((x) => x.carried), [[]]);
  assert.equal((main.prepare("SELECT method m FROM bouts WHERE external_id = 'r348-vendor'").get() as { m: string }).m, "KO");
  assert.deepEqual({ ...acc.prepare("SELECT state, target_ext t FROM reports WHERE id = ?").get(id) }, { state: "retired", t: "wikipedia:bout:r348" });
});

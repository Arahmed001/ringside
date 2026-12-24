import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { tempDb } from "./helpers";

/**
 * Round 249: an administrator corrects a fight already on the site from a source. What must hold: only an administrator may; a link, the exact words and a
 * reason are required; the result and the method must agree; the round it ended in fits the scheduled distance; each changed field becomes one accepted
 * correction, applied by applyCorrections, still there after the feed rewrites the row, shown with its reason, and a second correction retires the first;
 * the scheduled distance is now a field reports can name too.
 */
const cleanup = tempDb("r249");
after(async () => { (await import("../lib/accounts/store")).closeAccountsDb(); cleanup(); });
const SRC = "https://www.example.org/history/1908-sydney";
const QUOTE = "police finally stopping the fight in the 14th round";
const WHY = "Police stopped the fight in round 14; the points award came after.";

async function setup() {
  const main: DatabaseSync = await (await import("../lib/db")).getDb();
  const acc = (await import("../lib/accounts/store")).accountsDb();
  const users = await import("../lib/accounts/users");
  const mk = async (name: string, role: "user" | "editor" | "admin") => {
    const r = await users.createUser(name, "a-long-passphrase-for-tests-1", acc);
    if ("error" in r) throw new Error(r.error);
    if (role !== "user") users.setRole(name, role, acc);
    return { ...r.user, role };
  };
  const C = await import("../lib/accounts/corrections");
  const ing = await import("../lib/ingest");
  return { main, acc, C, ing, admin: await mk("ada_admin", "admin"), editor: await mk("ed_editor", "editor"), member: await mk("mo_member", "user") };
}
let ctx: Awaited<ReturnType<typeof setup>>;
interface Fight { e: string; r: number; u: number; w: number; m: string; er: number; rounds: number }
let first: Fight | undefined; // the fight the tests correct, picked once (after the first correction it is no longer a points win)
const get = async () => (ctx ??= await setup());
const fight = (main: DatabaseSync): Fight => (first ??= pickFight(main));
const pickFight = (main: DatabaseSync) => main.prepare("SELECT external_id e, red_id r, blue_id u, winner_id w, method m, end_round er, rounds FROM bouts WHERE method = 'UD' AND winner_id IS NOT NULL AND rounds >= 10 ORDER BY id LIMIT 1").get() as unknown as Fight;
const row = (main: DatabaseSync, e: string) => main.prepare("SELECT winner_id w, method m, end_round er, rounds FROM bouts WHERE external_id = ?").get(e) as { w: number | null; m: string; er: number; rounds: number };

test("only an administrator, and only with a link, the exact words and a reason", async () => {
  const { main, acc, C, editor, member, admin } = await get();
  const b = fight(main), base = { boutExt: b.e, method: "TKO", endRound: 3, sourceUrl: SRC, quote: QUOTE, reason: WHY };
  assert.deepEqual(C.adminCorrectBout(editor, base, main, acc), { ok: false, error: "forbidden" });
  assert.deepEqual(C.adminCorrectBout(member, base, main, acc), { ok: false, error: "forbidden" });
  assert.deepEqual(C.adminCorrectBout(null, base, main, acc), { ok: false, error: "forbidden" });
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, sourceUrl: "" }, main, acc), { ok: false, error: "url_invalid" });
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, sourceUrl: "javascript:alert(1)" }, main, acc), { ok: false, error: "url_invalid" });
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, quote: "too short" }, main, acc), { ok: false, error: "quote_short" });
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, reason: "because" }, main, acc), { ok: false, error: "note_short" });
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, boutExt: "nope" }, main, acc), { ok: false, error: "target_unknown" });
});

test("the result and the method agree, the round fits the distance, and nothing that is already shown counts as a change", async () => {
  const { main, acc, C, admin } = await get();
  const b = fight(main), base = { boutExt: b.e, sourceUrl: SRC, quote: QUOTE, reason: WHY };
  const winner = b.w === b.r ? "red" : "blue";
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, result: winner, method: "DRAW" }, main, acc), { ok: false, error: "method_mismatch" });
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, result: "draw", method: "UD" }, main, acc), { ok: false, error: "method_mismatch" });
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, result: "nc", method: "KO" }, main, acc), { ok: false, error: "method_mismatch" });
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, method: "XX" }, main, acc), { ok: false, error: "value_invalid" });
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, endRound: b.rounds + 1 }, main, acc), { ok: false, error: "value_invalid" });
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, rounds: 4, endRound: 6 }, main, acc), { ok: false, error: "value_invalid" });
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, method: b.m, endRound: b.er, rounds: b.rounds }, main, acc), { ok: false, error: "no_change" });
});

test("a 'points win' corrected to a stoppage in round 14 of 20: one correction per field, applied, kept after the feed rewrites the row, shown with its reason", async () => {
  const { main, acc, C, ing, admin } = await get();
  const b = fight(main);
  const r = C.adminCorrectBout(admin, { boutExt: b.e, method: "TKO", endRound: 14, rounds: 20, sourceUrl: SRC, quote: QUOTE, reason: WHY }, main, acc);
  assert.ok(r.ok);
  assert.deepEqual(r.fields, ["rounds", "method", "end_round"], "the distance first, so the round is read against it");
  assert.deepEqual({ ...row(main, b.e) }, { w: b.w, m: b.m, er: b.er, rounds: b.rounds }, "nothing is written to the fight until the corrections are applied");
  const applied = C.applyCorrections(main, acc);
  assert.equal(applied.applied, 3); assert.equal(applied.boutsChanged, true);
  assert.deepEqual({ ...row(main, b.e) }, { w: b.w, m: "TKO", er: 14, rounds: 20 });
  // the feed says it again: the next update puts the corrections back
  main.prepare("UPDATE bouts SET method = ?, end_round = ?, rounds = ? WHERE external_id = ?").run(b.m, b.er, b.rounds, b.e);
  C.applyCorrections(main, acc);
  assert.deepEqual({ ...row(main, b.e) }, { w: b.w, m: "TKO", er: 14, rounds: 20 });
  ing.recomputeRatings(main);
  // on the fight's page: each field, its source and the reason
  const id = (main.prepare("SELECT id FROM bouts WHERE external_id = ?").get(b.e) as { id: number }).id;
  const notes = C.boutPageNotes(main, id, acc);
  assert.deepEqual(notes.map((n) => [n.field, n.value, n.sourceUrl, n.reason]), [["rounds", "20", SRC, WHY], ["method", "TKO", SRC, WHY], ["end_round", "14", SRC, WHY]]);
  const log = acc.prepare("SELECT actor, action FROM audit WHERE action = 'admin_correction'").all() as { actor: string }[];
  assert.equal(log.length, 3); assert.ok(log.every((l) => l.actor === "ada_admin"));
});

test("a second correction of the same field retires the first, and the winner can change with its method", async () => {
  const { main, acc, C, admin } = await get();
  const b = fight(main);
  const loser = b.w === b.r ? "blue" : "red";
  const r = C.adminCorrectBout(admin, { boutExt: b.e, result: loser, method: "DQ", endRound: 15, sourceUrl: SRC, quote: QUOTE, reason: "The referee disqualified the other fighter in round 15." }, main, acc);
  assert.ok(r.ok, JSON.stringify(r)); assert.deepEqual(r.fields, ["result", "end_round"]);
  C.applyCorrections(main, acc);
  const now = row(main, b.e);
  assert.equal(now.w, loser === "red" ? b.r : b.u); assert.equal(now.m, "DQ"); assert.equal(now.er, 15);
  const active = acc.prepare("SELECT field FROM reports WHERE by_admin = 1 AND state = 'active' AND target_ext = ? ORDER BY id").all(b.e) as { field: string }[];
  assert.deepEqual(active.map((x) => x.field), ["rounds", "result", "end_round"], "one active correction per field; the result carries the method");
  const retired = acc.prepare("SELECT field FROM reports WHERE by_admin = 1 AND state = 'retired' AND target_ext = ? ORDER BY id").all(b.e) as { field: string }[];
  assert.deepEqual(retired.map((x) => x.field), ["method", "end_round"], "the earlier method and round corrections gave way");
  // applied again: nothing moves (the retired method correction no longer pulls against the result)
  const again = C.applyCorrections(main, acc);
  assert.equal(again.applied, 0); assert.equal(again.vendorChanged, 0);
  assert.deepEqual({ ...row(main, b.e) }, { ...now });
});

test("the scheduled distance is a field a report can name; the route and the form are for administrators only", async () => {
  const { main, C } = await get();
  assert.ok((C.BOUT_FIELDS as readonly string[]).includes("rounds"));
  const b = main.prepare("SELECT external_id e, end_round er FROM bouts WHERE method IS NOT NULL AND end_round IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { e: string; er: number };
  const v = C.validateReport({ kind: "error", targetType: "bout", targetExt: b.e, field: "rounds", proposed: String(b.er - 1 || 0), sourceUrl: SRC, quote: QUOTE }, main);
  assert.deepEqual(v, { ok: false, error: "value_invalid" }, "never fewer rounds than the round it ended in");
  const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
  assert.match(src("app/api/review/correct/route.ts"), /isRole\(user, "admin"\)/);
  assert.match(src("app/api/review/correct/route.ts"), /queueCleanup\(main, acc, (?:true|res\.fields\.some)/, "applied with the ratings in the background (round 248; round 257: only when a result field changed)");
  assert.match(src("components/FightCorrection.tsx"), /me\?\.role !== "admin"\) return null/);
});

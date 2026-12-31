import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { miniFeed, providerOf, tempDb } from "./helpers";
import type { DatabaseSync } from "node:sqlite";
import type { FeedData } from "../lib/feed";
import type { BoutRow } from "../lib/types";
import { tEn } from "../lib/i18n/t";
import { isExhibition, knownResult } from "../lib/exhibitions";
import { hasShownResult, offRecordLabel, shownFor, shownHow, shownLine, shownResult } from "../lib/off-record";

/** Round 326: a bout in no record shows its own result with its label, and is still counted nowhere. */

const cleanup = tempDb("r326");
after(() => cleanup());
let db: DatabaseSync, w: Awaited<ReturnType<typeof import("../lib/world").getWorld>>;

function feed(): FeedData {
  const f = miniFeed();
  const ev = (externalId: string, name: string, date: string) => ({ externalId, name, date, venue: "Arena", city: "Hollywood", country: "United States" });
  f.events = [ev("PRO", "Haye vs. Bellew", "2017-03-04"), ev("EX", "Holyfield vs Belfort", "2021-09-11"), ev("BK", "BKFC 81", "2025-09-27"), ev("UN", "La Ultimata Battla", "2021-11-20"), ev("TJ", "Tyson vs Jones Jr", "2020-11-28")];
  const names = ["David Haye", "Joe Fournier", "Marco Antonio Barrera", "Daniel Ponce de León", "Mike Tyson", "Roy Jones Jr"];
  f.boxers = names.map((name, i) => ({ ...f.boxers[0], externalId: `F${i}`, name }));
  const bout = (id: string, r: number, b: number, win: number | null, method: string | null) =>
    ({ ...f.bouts[0], externalId: id, eventExternalId: id, redExternalId: `F${r}`, blueExternalId: `F${b}`, winnerExternalId: win === null ? null : `F${win}`, method: method as "UD", endRound: method ? 8 : null });
  f.bouts = [bout("PRO", 0, 1, 1, "UD"), bout("EX", 0, 1, 0, "UD"), bout("BK", 0, 1, 1, "KO"), bout("UN", 2, 3, 2, "UD"), bout("TJ", 4, 5, null, null)];
  f.stints = []; f.weighIns = []; f.officials = []; f.scorecards = []; f.corners = []; f.punches = [];
  return f;
}
const of = (ext: string): BoutRow => w.boutById.get((db.prepare("SELECT id FROM bouts WHERE external_id = ?").get(ext) as { id: number }).id)!;

before(async () => {
  const { ingest } = await import("../lib/ingest");
  db = await (await import("../lib/db")).getDb();
  await ingest(db, providerOf(feed()));
  w = await (await import("../lib/world")).getWorld();
});

test("an exhibition and a bare-knuckle bout show who won and how, with their label", () => {
  const ex = of("EX"), bk = of("BK"), pro = of("PRO");
  assert.deepEqual([shownFor(ex, ex.redId), shownFor(ex, ex.blueId), shownLine(ex, tEn)], ["W", "L", "UD · Exhibition"]);
  assert.deepEqual([shownFor(bk, bk.redId), shownLine(bk, tEn)], ["L", "KO R8 · Bare knuckle"]);
  assert.deepEqual([shownFor(pro, pro.blueId), shownLine(pro, tEn), offRecordLabel(pro, tEn)], ["W", "UD", null]);
});

test("nothing that counts sees that result: no winner, no record, no rating", () => {
  for (const x of ["EX", "BK", "UN"]) assert.deepEqual([of(x).winnerId, of(x).method], [null, "NC"], x);
  const haye = w.byId.get(of("PRO").redId)!, fournier = w.byId.get(of("PRO").blueId)!, barrera = w.byId.get(of("UN").redId)!;
  assert.deepEqual([haye.wins, haye.losses, haye.draws, fournier.wins, fournier.losses, barrera.wins], [0, 1, 0, 1, 0, 0]);
  const rated = db.prepare("SELECT DISTINCT b.external_id x FROM rating_history h JOIN bouts b ON b.id = h.bout_id WHERE b.external_id IN ('PRO','EX','BK','UN','TJ')").all() as { x: string }[];
  assert.deepEqual(rated.map((r) => r.x), ["PRO"]);
});

test("a known result comes before the supplier's: not scored, or a draw the supplier does not give", () => {
  const un = of("UN"), tj = of("TJ");
  assert.deepEqual([shownFor(un, un.redId), shownResult(un).winnerId, shownHow(un, tEn), hasShownResult(un)], [null, null, "Not scored", true]);
  assert.deepEqual([shownFor(tj, tj.redId), shownLine(tj, tEn), tj.method], ["D", "Draw · Exhibition", null]);
  assert.deepEqual([knownResult("2025-09-06", "Tomasz Adamek", "Roberto Soldic")?.winner, knownResult("2025-09-06", "Roberto Soldić", "Tomasz Adamek")?.winner], ["b", "a"]);
  assert.equal(knownResult("2025-09-07", "Roberto Soldić", "Tomasz Adamek"), null);
  assert.ok(isExhibition("2025-09-06", "Tomasz Adamek", "Roberto Soldic"));
});

test("the one-line result tells the exhibition's winner and never calls an unscored bout or a no contest a draw", async () => {
  const { resultLine } = await import("../lib/fight-score");
  assert.match(resultLine(w, of("EX"), tEn), /^David Haye beat Joe Fournier/);
  assert.match(resultLine(w, of("UN"), tEn), /^Marco Antonio Barrera vs Daniel Ponce de León · /);
  assert.match(resultLine(w, of("TJ"), tEn), /drew/);
  const nc = { ...of("PRO"), method: "NC" as const, winnerId: null };
  assert.doesNotMatch(resultLine(w, nc, tEn), /drew/);
});

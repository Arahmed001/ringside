import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { miniFeed, providerOf, tempDb } from "./helpers";
import type { DatabaseSync } from "node:sqlite";
import type { FeedData } from "../lib/feed";
import { isAmateur, outOfRecords } from "../lib/bare-knuckle";
import { loadFighterCorrections } from "../lib/fighter-merge";

/** Round 324: bouts at amateur tournaments are shown and count in no record, rating or comparison with a supplier's total. */

const cleanup = tempDb("r324");
after(() => cleanup());
let ing: typeof import("../lib/ingest"), rec: typeof import("../lib/in-records"), res: typeof import("../lib/watch/results"), gap: typeof import("../lib/watch/gap-fill");
let db: DatabaseSync;

function feed(): FeedData {
  const f = miniFeed();
  f.events = [
    { externalId: "PRO", name: "Cotto vs. Mayorga", date: "2026-03-12", venue: "MGM Grand", city: "Las Vegas", country: "United States" },
    { externalId: "AM", name: "2026 European Boxing Elite Championships: Day 7", date: "2026-09-23", venue: "Arena", city: "Sofia", country: "Bulgaria" },
  ];
  const bout = (id: string, ev: string, red: string, blue: string, winner: string) =>
    ({ externalId: id, eventExternalId: ev, redExternalId: red, blueExternalId: blue, weightClass: "Heavyweight", rounds: 10, winnerExternalId: winner, method: "UD" as const, endRound: 3, title: null, position: 0 });
  f.bouts = [bout("P1", "PRO", "A", "B", "A"), bout("M1", "AM", "B", "A", "B")];
  f.weighIns = []; f.officials = []; f.scorecards = []; f.corners = []; f.punches = [];
  return f;
}
const total = (ext: string, w: number, l: number, disputed: number) => db.prepare("UPDATE boxers SET vendor_wins = ?, vendor_losses = ?, vendor_draws = 0, record_disputed = ? WHERE external_id = ?").run(w, l, disputed, ext);
const disputed = (ext: string) => (db.prepare("SELECT record_disputed d FROM boxers WHERE external_id = ?").get(ext) as { d: number }).d;
const idOf = (ext: string) => (db.prepare("SELECT id FROM boxers WHERE external_id = ?").get(ext) as { id: number }).id;

before(async () => {
  ing = await import("../lib/ingest"); rec = await import("../lib/in-records"); res = await import("../lib/watch/results"); gap = await import("../lib/watch/gap-fill");
  db = await (await import("../lib/db")).getDb();
  await ing.ingest(db, providerOf(feed()));
});

test("amateur tournaments are known by name; professional cards with a like name are not", () => {
  for (const n of ["2026 European Boxing Elite Championships: Day 7", "World Boxing Cup Guiyang 2026: Finals", "2026 Taranto Mediterranean Games: Boxing Day 4", "2025 IBA Men's World Boxing Championships: Day 6",
    "Grand Prix Usti nad Labem 2025: World Boxing Challenge Day 2", "2026 Panamerican Elite Continental Championships: Day 4"]) assert.ok(isAmateur(n) && outOfRecords(n), n);
  for (const n of ["IBA.Pro 8", "Gassiev vs. Kadiru: IBA Pro 19", "2025 All Japan Rookie of the Year", "Hard Hitting Championships", "Gorkha Boxing Championships", "No Games", "The Jose Sulaiman World Invitational Tournament", "Fritz Sdunek Memorial", null]) assert.ok(!isAmateur(n), String(n));
});

test("an amateur bout is in no rating and no record, and keeps its result for the page", async () => {
  const rated = (ext: string) => (db.prepare("SELECT count(*) n FROM rating_history h JOIN bouts b ON b.id = h.bout_id WHERE b.external_id = ?").get(ext) as { n: number }).n;
  assert.deepEqual([rated("P1"), rated("M1")], [2, 0]);
  total("A", 5, 0, 0); total("B", 1, 1, 0);
  const { bumpDbVersion } = await import("../lib/db-version"); bumpDbVersion();
  const w = await (await import("../lib/world")).getWorld();
  const a = w.byId.get(idOf("A"))!, b = w.byId.get(idOf("B"))!, m = w.bouts.find((x) => x.offRecord?.kind === "amateur")!;
  assert.deepEqual([a.wins, a.losses, b.wins, b.losses], [1, 0, 0, 1]);
  assert.deepEqual(m.offRecord, { kind: "amateur", winnerId: b.id, method: "UD", endRound: 3 });
  assert.deepEqual([m.winnerId, m.method], [null, "NC"]);
  // A's total is a professional one; B's comes to exactly the held fights with the amateur win, so it counted that
  assert.equal(a.vendorRecord!.wins, 5);
  assert.deepEqual(b.vendorRecord, { wins: 0, losses: 1, draws: 0 });
  // with no professional fight held: a total is their amateur tally, however large, unless a debut or knockouts are known
  db.prepare("UPDATE bouts SET status = 'cancelled', method = NULL, winner_id = NULL WHERE external_id = 'P1'").run();
  const shown = async (w1: number, l1: number, pro: number | null, ko: number | null = null) => {
    total("B", w1, l1, 0); db.prepare("UPDATE boxers SET turned_pro = ?, vendor_ko_wins = ? WHERE external_id = 'B'").run(pro, ko); bumpDbVersion();
    const r = (await (await import("../lib/world")).getWorld()).byId.get(idOf("B"))!.vendorRecord!; return [r.wins, r.losses];
  };
  assert.deepEqual([await shown(1, 0, null), await shown(22, 4, null), await shown(3, 0, 2024), await shown(9, 0, null, 5)], [[0, 0], [0, 0], [3, 0], [9, 0]]);
  db.prepare("UPDATE bouts SET status = 'completed', method = 'UD', winner_id = ? WHERE external_id = 'P1'").run(idOf("A"));
});

test("only a mark the amateur bouts explain is taken off, and it is not put back", () => {
  total("A", 1, 0, 1); total("B", 0, 0, 1); // A: 1-0 without the amateur loss; B: a professional loss too many
  assert.equal(rec.clearSettledMarks(db).length, 1);
  assert.deepEqual([disputed("A"), disputed("B")], [0, 1]);
  assert.equal(rec.clearSettledMarks(db).length, 0);
  assert.equal(res.markExcess(db, [idOf("A")]), 0);
});

test("the room in a record leaves amateur bouts out, and is not worked out from a total that counted them", () => {
  total("A", 3, 0, 0); total("B", 1, 1, 0);
  const room = gap.recordRoom(db), left = (x: string) => { const r = room(x); return "why" in r ? r.why : [r.w, r.l, r.d]; };
  assert.deepEqual(left("A"), [2, 0, 0]);
  assert.equal(left("B"), "has an official total that counts amateur bouts");
});

test("the round's three splits are committed", () => {
  const s = loadFighterCorrections().filter((c) => c.split && /round 324/.test(c.decided));
  assert.deepEqual(s.map((c) => c.newId ?? c.splitInto), ["split:jesse-oltmanns-2012", "bda-f-69e3ace0f19fca8ab4bfcf15", "split:ruben-garcia-2018"]);
});

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { heldScoresSql, shownScores } from "../lib/judges-scores";
import { applyScores, readScores, replayScores, scoresIn, separateApprovedScores } from "../lib/watch/fight-scores";

const CARDS = ["118-109", "117-110", "116-111"];
const mainDb = (extra = "report_scores TEXT, wiki_scores TEXT") => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, nickname TEXT, wikipedia_title TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, winner_id INTEGER, method TEXT, end_round INTEGER, rounds INTEGER, status TEXT, vendor_scores TEXT${extra ? `, ${extra}` : ""});
    INSERT INTO boxers (id, external_id, name) VALUES (1, 'a', 'Julio César Chávez Jr.'), (2, 'b', 'Sebastian Zbik'), (3, 'c', 'Andre Berto'), (4, 'd', 'Steve Forbes');
    INSERT INTO events VALUES (1, 'e1', 'One', '2011-06-04'), (2, 'e2', 'Two', '2008-09-27');
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, winner_id, method, end_round, rounds) VALUES (10, 'x10', 1, 1, 2, 1, 'MD', 12, 12), (11, 'x11', 2, 3, 4, 3, 'UD', 12, 12);`);
  return db;
};
const accDb = (rows: { label: string; apply: unknown; status?: string }[]) => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE proposals (id INTEGER PRIMARY KEY, source TEXT, kind TEXT, label TEXT, evidence_json TEXT, status TEXT);
    CREATE TABLE reports (id INTEGER PRIMARY KEY, target_type TEXT, target_ext TEXT, field TEXT, status TEXT, state TEXT);`);
  for (const r of rows) db.prepare("INSERT INTO proposals (source, kind, label, evidence_json, status) VALUES ('wikipedia:scores', 'scores_added', ?, ?, ?)").run(r.label, JSON.stringify({ page: "A_vs._B", url: "https://en.wikipedia.org/wiki/A_vs._B", apply: r.apply }), r.status ?? "approved");
  return db;
};
const col = (db: DatabaseSync, id: number, c: string) => (db.prepare(`SELECT ${c} v FROM bouts WHERE id = ?`).get(id) as { v: string | null }).v;
const BERTO = { label: "Andre Berto v Steve Forbes, 2008-09-27: judges' scores (red's first)", apply: { boutId: 11, scores: CARDS } };

test("round 346: a judge who 'scored it' is no press card; the press's still are", () => {
  assert.deepEqual(scoresIn("Judge Steve Morrow had 114–114, while Raul Caiz Jr scored it 115–113 and John Keane 116–112 both in favour of Chavez.", 12, "MD"), [[114, 114], [115, 113], [116, 112]]);
  assert.equal(scoresIn("Three reporters scored it 118–110, 117–111 and 116–112.", 12, "UD"), null);
  assert.equal(scoresIn("Our man scored it 118–110, 117–111 and 116–112.", 12, "UD"), null);
  assert.equal(scoresIn("The judges were booed; HBO scored it 118–110, 117–111 and 116–112.", 12, "UD"), null);
});

test("round 346: an article with two different sets of cards settles nothing, unless one is the set held", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r346-"));
  const text = "{{Infobox boxing match\n| fight date = June 4, 2011\n| fighter1 = [[Sebastian Zbik]]\n| fighter2 = [[Julio César Chávez Jr.]]\n}}\nJudge Steve Morrow had 114–114, while Caiz Jr scored it 115–113 and John Keane 116–112 both in favour of Chavez.\n\nChávez defeated Zbik via majority decision (116-112, 115-114, 114-114).\n";
  for (const t of ["Sebastian Zbik vs. Julio César Chávez Jr.", "Julio César Chávez Jr. vs. Sebastian Zbik"]) fs.writeFileSync(path.join(dir, `${t.replace(/[^A-Za-z0-9]/g, "_")}.json`), JSON.stringify({ page: t, wikitext: text }));
  const db = mainDb();
  let r = readScores(db, dir);
  assert.deepEqual([r.missing.length, r.agree.length, r.differ.length], [0, 0, 0]);
  db.exec(`UPDATE bouts SET report_scores = '["116-112","115-113","114-114"]' WHERE id = 10`);
  r = readScores(db, dir);
  assert.deepEqual([r.missing.length, r.agree.length, r.differ.length], [0, 1, 0]);
  fs.rmSync(dir, { recursive: true });
});

test("round 346: approved scores are kept apart from the supplier's, whose own come first", () => {
  const db = mainDb("");
  const p = { kind: "scores_added", label: BERTO.label, evidence: { page: "A_vs._B", url: "https://en.wikipedia.org/wiki/A_vs._B", apply: BERTO.apply } };
  assert.deepEqual(applyScores(db, p), { ok: true, changed: true });
  assert.deepEqual(applyScores(db, p), { ok: true, changed: false });
  assert.equal(col(db, 11, "vendor_scores"), null);
  assert.deepEqual(JSON.parse(col(db, 11, "wiki_scores")!), { scores: CARDS, page: "A_vs._B", url: "https://en.wikipedia.org/wiki/A_vs._B" });
  const held = () => (db.prepare(`SELECT ${heldScoresSql(db)} v FROM bouts b WHERE id = 11`).get() as { v: string }).v;
  assert.equal(held(), JSON.stringify(CARDS));
  db.exec(`UPDATE bouts SET vendor_scores = '["1-2"]' WHERE id = 11`);
  assert.equal(held(), '["1-2"]');
});

test("round 346: an older approval goes only on the fight its words name; a newer one by the fight's own id", () => {
  const db = mainDb();
  assert.equal(replayScores(db, accDb([{ ...BERTO, apply: { boutId: 10, scores: CARDS } }])), 0, "row 10 is another fight now");
  assert.equal(replayScores(db, accDb([{ ...BERTO, apply: { boutId: 10, ext: "x11", scores: CARDS } }])), 1);
  assert.equal(col(db, 10, "wiki_scores"), null);
  assert.ok(col(db, 11, "wiki_scores"));
});

test("round 346: approvals written among the supplier's scores are moved, once; one corrected by hand or replaced is left", () => {
  const db = mainDb(), acc = accDb([BERTO]);
  const put = (v: string[] | null) => db.prepare("UPDATE bouts SET vendor_scores = ?, wiki_scores = NULL WHERE id = 11").run(v && JSON.stringify(v));
  put(CARDS);
  assert.equal(separateApprovedScores(db, acc), 1);
  assert.equal(col(db, 11, "vendor_scores"), null);
  assert.ok(col(db, 11, "wiki_scores"));
  assert.equal(separateApprovedScores(db, acc), 0);
  put(CARDS);
  db.exec("UPDATE bouts SET method = 'RTD' WHERE id = 11");
  assert.equal(separateApprovedScores(db, acc), 1);
  assert.deepEqual([col(db, 11, "vendor_scores"), col(db, 11, "wiki_scores")], [null, null], "stopped since: the cards were another meeting's");
  db.exec("UPDATE bouts SET method = 'UD' WHERE id = 11");
  put(["118-110", "118-110", "118-110"]);
  assert.equal(separateApprovedScores(db, acc), 0, "the supplier's own");
  put(CARDS);
  acc.exec("INSERT INTO reports (target_type, target_ext, field, status, state) VALUES ('bout', 'x11', 'scores', 'accepted', 'active')");
  assert.equal(separateApprovedScores(db, acc), 0, "an administrator's");
  put(CARDS);
  assert.equal(separateApprovedScores(db, accDb([{ ...BERTO, status: "pending" }])), 0, "not approved");
});

test("round 346: the page's order: a report's, the supplier's, then Wikipedia's, the winner's number first", () => {
  const b = (o: object) => ({ method: "UD", winnerId: 2, redId: 1, blueId: 2, wikiScores: { scores: ["109-118", "110-117", "111-116"], url: "https://en.wikipedia.org/wiki/X" }, ...o }) as Parameters<typeof shownScores>[0];
  assert.deepEqual(shownScores(b({})), { scores: CARDS, first: "blue", from: "wikipedia", url: "https://en.wikipedia.org/wiki/X" });
  assert.equal(shownScores(b({ vendorScores: ["109-118", "110-117", "111-116"] }))?.from, "supplier");
  assert.equal(shownScores(b({ reportScores: ["109-118", "110-117", "111-116"] }))?.from, "report");
  assert.equal(shownScores(b({ reportScores: [] })), null, "a report says they are wrong and gives none");
  assert.equal(shownScores(b({ method: "TKO" })), null);
});

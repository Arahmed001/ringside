import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applyHistory, dropWikiDuplicates, historySource, placeOf, HISTORY_EVENT_PREFIX } from "../lib/watch/history";
import type { Change } from "../lib/watch/types";

/** Round 234 (option 4): fights between held boxers on nights no card is held for them, from Wikipedia record tables; an approved one writes its card. */
const db = () => {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, birth_year INT, weight_class TEXT, rating REAL, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT, title TEXT, title_org_id INT, more_titles TEXT);
    CREATE TABLE orgs (id INTEGER PRIMARY KEY, name TEXT);
    INSERT INTO boxers VALUES (1,'b1','Mike Tyson',NULL,NULL,'Mike Tyson',1966,'Heavyweight',1900,0,0,0,0),(2,'b2','Evander Holyfield',NULL,NULL,'Evander Holyfield',1962,'Heavyweight',1950,0,0,0,0),
      (3,'b3','Lennox Lewis',NULL,NULL,NULL,1965,'Heavyweight',1980,0,0,0,0),(4,'b4','Peter McNeeley',NULL,NULL,NULL,1968,'Cruiserweight',1500,0,0,0,0);
    INSERT INTO events VALUES (10,'e10','Tyson vs. McNeeley','1995-08-19',NULL,NULL,NULL,NULL);
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, weight_class, rounds, winner_id, method, end_round, position, status) VALUES (100,'v100',10,1,4,'Heavyweight',10,1,'DQ',1,0,NULL);`);
  return d;
};
const table = (rows: string[]) => `==Professional boxing record==\n{| class="wikitable"\n! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes\n${rows.map((r) => `|-\n| ${r}`).join("\n")}\n|}`;
const cache = (pages: Record<string, string[]>) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "history-r234-"));
  for (const [t, rows] of Object.entries(pages)) fs.writeFileSync(path.join(dir, `${t.replace(/ /g, "_")}.json`), JSON.stringify({ page: t.replace(/ /g, "_"), revision: "1", wikitext: table(rows) }));
  return dir;
};
const run = (d: DatabaseSync, dir: string) => historySource.run!({ main: d, fetch: { cacheDir: dir }, log: () => {} });

test("a location cell is read into venue, city and country", () => {
  assert.deepEqual(placeOf("MGM Grand Garden Arena, Paradise, Nevada, US"), { venue: "MGM Grand Garden Arena", city: "Paradise, Nevada", country: "United States" });
  assert.deepEqual(placeOf("London, England"), { venue: null, city: "London", country: "England" });
  assert.deepEqual(placeOf(undefined), { venue: null, city: null, country: null });
});

test("Tyson v Holyfield II: both articles agree, the title note gives the division, a card is proposed; a night already held is left alone", async () => {
  const d = db();
  const dir = cache({
    "Mike Tyson": ["46 || Loss || 45–3 || Evander Holyfield || DQ || 3 (12), 3:00 || Jun 28, 1997 || MGM Grand Garden Arena, Paradise, Nevada, US || For WBA heavyweight title",
      "41 || Win || 41–1 || Peter McNeeley || DQ || 1 (10), 1:29 || Aug 19, 1995 || MGM Grand Garden Arena, Paradise, Nevada, US ||"],
    "Evander Holyfield": ["36 || Win || 34–3 || Mike Tyson || DQ || 3 (12), 3:00 || Jun 28, 1997 || MGM Grand Garden Arena, Paradise, Nevada, US || Retained WBA heavyweight title"],
  });
  const r = await run(d, dir);
  assert.equal(r.changes.length, 1, JSON.stringify(r.refused));
  const c = r.changes[0] as Change & { new: Record<string, unknown>; evidence: { corroboration: string; apply: { newCard: { name: string; city: string; venue: string; externalId: string } } } };
  assert.equal(c.new.winner, "Evander Holyfield"); assert.equal(c.new.method, "DQ"); assert.equal(c.new.endRound, 3); assert.equal(c.new.rounds, 12); assert.equal(c.new.division, "Heavyweight");
  assert.equal(c.evidence.corroboration, "both fighters' articles agree");
  assert.equal(c.evidence.apply.newCard.name, "Mike Tyson vs. Evander Holyfield");
  assert.equal(c.evidence.apply.newCard.venue, "MGM Grand Garden Arena");
  assert.ok(c.evidence.apply.newCard.externalId.startsWith(HISTORY_EVENT_PREFIX));

  // approving writes the card and the fight; approving again changes nothing; the card is not written twice
  assert.deepEqual(applyHistory(d, c), { ok: true, changed: true, ratings: true });
  assert.equal((d.prepare("SELECT title t FROM bouts WHERE external_id LIKE 'wikipedia:%'").get() as { t: string }).t, "WBA World Heavyweight Champion"); // round 334: from the note
  assert.deepEqual(applyHistory(d, c), { ok: true, changed: false });
  const ev = d.prepare("SELECT name, date, venue, city, country FROM events WHERE external_id = ?").get(c.evidence.apply.newCard.externalId) as Record<string, unknown>;
  assert.deepEqual({ ...ev }, { name: "Mike Tyson vs. Evander Holyfield", date: "1997-06-28", venue: "MGM Grand Garden Arena", city: "Paradise, Nevada", country: "United States" });
  assert.equal((d.prepare("SELECT count(*) n FROM bouts WHERE winner_id = 2 AND method = 'DQ'").get() as { n: number }).n, 1);
  // once written, a second run proposes nothing for that night
  assert.equal((await run(d, dir)).changes.length, 0);
});

test("two articles that differ give two versions (round 245), one that lacks it is proposed alone (round 244); refused: the division is unknown, the name fits no held boxer", async () => {
  const d = db();
  d.exec("UPDATE boxers SET wikipedia_title = 'Lennox Lewis' WHERE id = 3");
  const dir = cache({
    "Mike Tyson": ["50 || Loss || 50–6 || Lennox Lewis || KO || 8 (12), 2:25 || Jun 8, 2002 || The Pyramid, Memphis, Tennessee, US || For WBC heavyweight title",
      "20 || Win || 20–0 || Somebody Unheld || KO || 1 (10) || Jan 1, 1986 || Albany, New York, US ||"],
    "Evander Holyfield": ["30 || Win || 30–0 || Mike Tyson || TKO || 11 (12), 0:37 || Nov 9, 1996 || MGM Grand Garden Arena, Paradise, Nevada, US || Won WBA heavyweight title"],
    "Lennox Lewis": ["40 || Win || 39–2–1 || Mike Tyson || KO || 7 (12) || Jun 8, 2002 || The Pyramid, Memphis, Tennessee, US || Retained WBC heavyweight title"],
  });
  // Holyfield's row for 1996 has no answering row in Tyson's article; Lewis's article gives round 7, Tyson's round 8
  const r = await run(d, dir);
  // round 244 (the owner's option 2): the 1996 fight Tyson's article leaves out is proposed on Holyfield's article alone, saying so; the 2002 fight the two
  // articles tell differently is still refused
  // round 245 (the owner's option 4): the 2002 fight the two articles tell differently is proposed twice, once as each article tells it, for a pick
  const one = r.changes.filter((c) => (c.evidence as { corroboration?: string }).corroboration === "single unofficial source");
  assert.equal(one.length, 1);
  assert.equal((one[0].evidence as { note?: string }).note, "Mike Tyson's article does not have this fight");
  const two = r.changes.filter((c) => (c.evidence as { corroboration?: string }).corroboration === "the two fighters' articles disagree");
  assert.deepEqual(two.map((c) => (c.new as { endRound: number }).endRound).sort(), [7, 8]);
  assert.equal(r.changes.length, 3);
  const why = r.refused.map((x) => x.reason).join(" / ");
  assert.doesNotMatch(why, /does not have this fight|tell this fight differently/);

  // two boxers of differing divisions and no title note: the division is not known
  const d2 = db();
  const dir2 = cache({ "Mike Tyson": ["1 || Win || 1–0 || Peter McNeeley || KO || 1 (6) || Mar 6, 1985 || Albany, New York, US ||"] });
  const r2 = await run(d2, dir2);
  assert.equal(r2.changes.length, 0);
  assert.match(r2.refused.map((x) => x.reason).join(), /division is not known/);
});

test("a refused fight takes its new card away again; a proposal that is not this source's card is refused", () => {
  const d = db();
  const card = { externalId: `${HISTORY_EVENT_PREFIX}1995-08-19:b1:b4`, name: "Mike Tyson vs. Peter McNeeley", date: "1995-08-19", venue: null, city: null, country: null };
  const p = { kind: "fight_added", targetKey: "x", old: null, new: null, evidence: { apply: { eventExternalId: card.externalId, newCard: card, redExternalId: "b1", blueExternalId: "b4", winnerExternalId: "b1", method: "DQ", endRound: 1, rounds: 10, weightClass: "Heavyweight" } } };
  assert.deepEqual(applyHistory(d, p), { ok: false, error: "stale" }); // they already meet that night on a card held
  assert.equal(d.prepare("SELECT 1 x FROM events WHERE external_id = ?").get(card.externalId), undefined);
  assert.deepEqual(applyHistory(d, { ...p, evidence: { apply: { ...p.evidence.apply, newCard: { ...card, externalId: "e10" } } } }), { ok: false, error: "bad_proposal" });
});

test("a fight of the last two years is left to the vendor; one the vendor brings later is removed from the Wikipedia card, and the empty card with it", async () => {
  const d = db();
  const recent = new Date(Date.now() - 200 * 86400000).toISOString().slice(0, 10);
  const [y, m, dd] = recent.split("-");
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1];
  const dir = cache({ "Mike Tyson": [`60 || Win || 60–6 || Evander Holyfield || UD || 12 || ${mon} ${Number(dd)}, ${y} || Cardiff, Wales || For WBA heavyweight title`] });
  assert.equal((await run(d, dir)).changes.length, 0);

  const card = { externalId: `${HISTORY_EVENT_PREFIX}1997-06-28:b1:b2`, name: "Mike Tyson vs. Evander Holyfield", date: "1997-06-28", venue: null, city: null, country: null };
  assert.equal(applyHistory(d, { kind: "fight_added", targetKey: "x", old: null, new: null, evidence: { apply: { eventExternalId: card.externalId, newCard: card, redExternalId: "b1", blueExternalId: "b2", winnerExternalId: "b2", method: "DQ", endRound: 3, rounds: 12, weightClass: "Heavyweight" } } }).ok, true);
  assert.equal(dropWikiDuplicates(d), 0);
  d.exec("INSERT INTO events VALUES (20,'e20','Holyfield vs. Tyson II','1997-06-29',NULL,NULL,NULL,NULL); INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, weight_class, rounds, winner_id, method, end_round, position, status) VALUES (200,'v200',20,2,1,'Heavyweight',12,2,'DQ',3,0,NULL);");
  assert.equal(dropWikiDuplicates(d), 1);
  assert.equal(d.prepare("SELECT 1 x FROM events WHERE external_id = ?").get(card.externalId), undefined);
  assert.equal((d.prepare("SELECT count(*) n FROM bouts").get() as { n: number }).n, 2);
});

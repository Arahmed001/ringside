import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { applyFight, boxerSenses, cardsToLook, searchFits, changeFor, fightOf, fightsSource, noteDivision, readHeld, rowsForCard, sameName, sidesOf, spelledClose, titlesFor } from "../lib/watch/fights";
import type { RecordRow } from "../lib/watch/results";

/** Named main events the vendor lacks, from Wikipedia record tables (round 221; the owner's decisions A-C, PLAN §347): proposed only, onto held cards between held boxers. */
const db = () => {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, date TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);
    INSERT INTO boxers VALUES (1,'b1','Terence Crawford',NULL,'Bud','Terence Crawford',36,0,0,0),(2,'b2','Egidijus Kavaliauskas',NULL,'Mean Machine','Egidijus Kavaliauskas',21,0,1,0),
      (3,'b3','Teofimo Lopez',NULL,NULL,NULL,10,0,0,0),(4,'b4','Ray Robinson',NULL,NULL,NULL,20,4,0,0),(5,'b5','Amir Khan',NULL,NULL,NULL,34,5,0,0);
    INSERT INTO events VALUES (10,'e10','Crawford vs Kavaliauskas','2019-12-14',NULL),(11,'e11','Crawford vs. Khan','2019-04-20',NULL),(12,'e12','Kavaliauskas vs Robinson','2019-03-30',NULL);
    -- the card holds only its undercard; each boxer's nearest other fight is a welterweight one
    INSERT INTO bouts VALUES (100,'v100',10,3,4,'Lightweight',12,3,'UD',12,0,NULL),(101,'v101',11,1,5,'Welterweight',12,1,'TKO',6,0,NULL),(102,'v102',12,2,4,'Welterweight',10,2,'UD',10,0,NULL);`);
  return d;
};
const ROW: RecordRow = { result: "loss", opponent: "Terence Crawford", method: "TKO", round: 9, scheduled: 12, date: "2019-12-14", quote: "22 | Loss | 21–1–1 | Terence Crawford | TKO | 9 (12) | Dec 14, 2019" };

test("a card's two sides, and a record row as the fight we would write", () => {
  assert.deepEqual(sidesOf("Fists of the Fighting Irish: Franklin vs. Crespo"), ["Franklin", "Crespo"]);
  assert.deepEqual(sidesOf("Abraham vs. Smith II"), ["Abraham", "Smith"]);
  assert.equal(sidesOf("Fight Night Belfast"), null);
  const h = { id: 2, ext: "b2", name: "Egidijus Kavaliauskas", aliases: [], nickname: null, title: null }, o = { id: 1, ext: "b1", name: "Terence Crawford", aliases: [], nickname: null, title: null };
  assert.deepEqual(fightOf(ROW, h, o), { winner: o, method: "TKO", endRound: 9, rounds: 12 });
  assert.deepEqual(fightOf({ ...ROW, result: "win", method: "UD", round: 10, scheduled: 10 }, h, o)?.endRound, 10, "a decision ends at the distance");
  assert.equal(fightOf({ ...ROW, method: "UD", round: 10, scheduled: null }, h, o), null, "a decision with no scheduled distance is not written");
  assert.equal(fightOf({ ...ROW, round: 3, scheduled: 3, scheduledShown: false }, h, o), null, "round 223: a stoppage in round 3 with no (N) is not read as a 3-round fight");
  assert.equal(fightOf({ ...ROW, method: "UD", round: 10, scheduled: 10, scheduledShown: false }, h, o)?.rounds, 10, "a decision's round cell is its distance");
});

test("a held card that lacks its named fight gets one proposal, with the division both boxers' nearest fights agree on", () => {
  const m = db(), h = readHeld(m);
  const cards = cardsToLook(m, h);
  assert.deepEqual(cards.map((c) => c.name), ["Crawford vs Kavaliauskas"], "the other two cards hold their named fights");
  const kav = h.byId.get(2)!, crawford = h.byId.get(1)!;
  const hits = rowsForCard(h, cards[0], kav, [crawford], [ROW, { ...ROW, date: "2019-03-30", opponent: "Ray Robinson" }]);
  assert.equal(hits.length, 1);
  const r = changeFor(h, { card: cards[0], holder: kav, opponent: crawford, row: hits[0].row, page: "Egidijus_Kavaliauskas", revision: "1" }, false);
  assert.equal(r.change?.kind, "fight_added");
  assert.deepEqual(r.change?.new, { method: "TKO", winner: "Terence Crawford", endRound: 9, rounds: 12, division: "Welterweight" });
  assert.equal((r.change?.evidence as { corroboration: string }).corroboration, "single unofficial source");
  // approved: written as a "wikipedia:" bout, once; a second apply changes nothing
  assert.deepEqual(applyFight(m, r.change! as never), { ok: true, changed: true, ratings: true });
  const added = m.prepare("SELECT external_id x, winner_id w, method, end_round e, rounds, weight_class wc, position p FROM bouts WHERE event_id = 10 AND red_id IN (1, 2) AND blue_id IN (1, 2)").get() as Record<string, unknown>;
  assert.deepEqual({ ...added }, { x: "wikipedia:e10:b1:b2", w: 1, method: "TKO", e: 9, rounds: 12, wc: "Welterweight", p: 1 });
  assert.deepEqual(applyFight(m, r.change! as never), { ok: true, changed: false });
  assert.equal(cardsToLook(m, readHeld(m)).length, 0, "the card now holds its named fight");
});

test("nothing is proposed or written when the fight is held a day off, or a boxer already fights that night, or the divisions differ", () => {
  const m = db();
  m.exec("INSERT INTO events VALUES (13,'e13','Top Rank on ESPN','2019-12-15',NULL); INSERT INTO bouts VALUES (103,'v103',13,1,2,'Welterweight',12,1,'TKO',9,0,NULL)");
  const h = readHeld(m);
  assert.equal(cardsToLook(m, h).length, 0, "the vendor holds it on a listing dated a day off: not a missing fight");
  const card = { id: 10, ext: "e10", name: "Crawford vs Kavaliauskas", date: "2019-12-14" };
  assert.match(changeFor(h, { card, holder: h.byId.get(2)!, opponent: h.byId.get(1)!, row: ROW, page: "x", revision: "1" }, false).refused ?? "", /already meet/);
  const ap = { kind: "fight_added", targetKey: "fight|e10|b1|b2", old: null, new: null, evidence: { apply: { eventExternalId: "e10", redExternalId: "b1", blueExternalId: "b2", winnerExternalId: "b1", method: "TKO", endRound: 9, rounds: 12, weightClass: "Welterweight" } } };
  assert.deepEqual(applyFight(m, ap), { ok: false, error: "stale" }, "approved after the vendor brought it: not doubled");
  const m2 = db();
  m2.exec("UPDATE bouts SET weight_class = 'Lightweight' WHERE id = 102");
  const h2 = readHeld(m2);
  assert.match(changeFor(h2, { card, holder: h2.byId.get(2)!, opponent: h2.byId.get(1)!, row: ROW, page: "x", revision: "1" }, false).refused ?? "", /division is not known/);
  assert.deepEqual(applyFight(m2, { ...ap, evidence: { apply: { ...ap.evidence.apply, winnerExternalId: "b3" } } }), { ok: false, error: "bad_proposal" }, "a winner who is not in the fight");
});

test("a title in the row's notes names the division, over the boxers' nearest fights; bridgerweight is refused", () => {
  const row = (note: string): RecordRow => ({ ...ROW, quote: `36 | Win | 28–6–1 | Fernando Vargas | MD | 12 | Nov 23, 2007 | Staples Center | ${note}` });
  assert.equal(noteDivision(row("Won vacant WBC Continental Americas super middleweight title")), "Super Middleweight");
  assert.equal(noteDivision(row("Won vacant IBO light middleweight title")), "Super Welterweight");
  assert.equal(noteDivision(row("Retained WBC super-middleweight title")), "Super Middleweight", "hyphenated, as most articles write it");
  assert.equal(noteDivision(row("Won vacant NABO super-featherweight title")), "Super Featherweight");
  assert.equal(noteDivision(row("Retained British and Commonwealth welterweight titles")), "Welterweight");
  assert.equal(noteDivision(row("Won vacant WBC bridgerweight title")), "none");
  assert.equal(noteDivision(row("")), null);
  const m = db(), h = readHeld(m), card = cardsToLook(m, h)[0];
  const r = changeFor(h, { card, holder: h.byId.get(2)!, opponent: h.byId.get(1)!, row: { ...ROW, quote: ROW.quote + " | Won vacant WBO light middleweight title" }, page: "x", revision: "1" }, false);
  assert.equal((r.change?.new as { division: string }).division, "Super Welterweight");
  assert.equal((r.change?.evidence as { divisionFrom: string }).divisionFrom, "title note");
  assert.match(changeFor(h, { card, holder: h.byId.get(2)!, opponent: h.byId.get(1)!, row: { ...ROW, quote: ROW.quote + " | Won WBC bridgerweight title" }, page: "x", revision: "1" }, false).refused ?? "", /bridgerweight/);
});

test("round 222: one middle name more is the same boxer, another first name is not; titles tried for a boxer with none stored", () => {
  assert.ok(sameName("Gabriel Valenzuela", "Gabriel Gollaz Valenzuela"));
  assert.ok(sameName("Cesar Vaca Espinoza", "César Espinoza"));
  assert.ok(!sameName("Angel Giron", "Rene Tellez Giron"));
  assert.ok(!sameName("Valenzuela", "Gabriel Valenzuela"), "a single word is not a name");
  assert.ok(!sameName("Gabriel Valenzuela", "Gabriel Gollaz Perez Valenzuela"), "two middle names more: not read");
  assert.deepEqual(titlesFor({ id: 1, ext: "x", name: "Leon Bunn", aliases: [], nickname: null, title: null }), ["Leon_Bunn", "Leon_Bunn_(boxer)"]);
  assert.deepEqual(titlesFor({ id: 1, ext: "x", name: "Leon Bunn", aliases: [], nickname: null, title: "Leon Bunn" }), ["Leon Bunn"]);
});

test("round 222: neighbouring divisions take the heavier, as the vendor's catchweights do; two apart is refused", () => {
  const card = { id: 10, ext: "e10", name: "Crawford vs Kavaliauskas", date: "2019-12-14" };
  const m = db(); m.exec("UPDATE bouts SET weight_class = 'Super Welterweight' WHERE id = 102");
  const h = readHeld(m);
  const r = changeFor(h, { card, holder: h.byId.get(2)!, opponent: h.byId.get(1)!, row: ROW, page: "x", revision: "1" }, false);
  assert.equal((r.change?.new as { division: string }).division, "Super Welterweight");
  assert.equal((r.change?.evidence as { divisionFrom: string }).divisionFrom, "heavier neighbour");
  const m2 = db(); m2.exec("UPDATE bouts SET weight_class = 'Middleweight' WHERE id = 102");
  const h2 = readHeld(m2);
  assert.match(changeFor(h2, { card, holder: h2.byId.get(2)!, opponent: h2.byId.get(1)!, row: ROW, page: "x", revision: "1" }, false).refused ?? "", /more than one division apart/);
});

test("round 223: an article found by name is stored on the boxer when the fight is approved, never over a title already held", () => {
  const m = db(); m.exec("UPDATE boxers SET wikipedia_title = NULL WHERE id = 2");
  const ap = { kind: "fight_added", targetKey: "fight|e10|b1|b2", old: null, new: null, evidence: { apply: { eventExternalId: "e10", redExternalId: "b1", blueExternalId: "b2", winnerExternalId: "b1", method: "TKO", endRound: 9, rounds: 12, weightClass: "Welterweight", titles: [{ ext: "b2", title: "Egidijus_Kavaliauskas" }, { ext: "b3", title: "Teofimo_Lopez" }] } } };
  assert.deepEqual(applyFight(m, ap), { ok: true, changed: true, ratings: true });
  const title = (id: number) => (m.prepare("SELECT wikipedia_title t FROM boxers WHERE id = ?").get(id) as { t: string | null }).t;
  assert.equal(title(2), "Egidijus_Kavaliauskas");
  assert.equal(title(3), null, "a boxer not in this fight is never touched");
  const m2 = db(); m2.exec("UPDATE boxers SET wikipedia_title = NULL WHERE id = 2; UPDATE boxers SET wikipedia_title = 'Egidijus Kavaliauskas' WHERE id = 4");
  applyFight(m2, ap);
  assert.equal((m2.prepare("SELECT wikipedia_title t FROM boxers WHERE id = 2").get() as { t: string | null }).t, null, "another boxer already holds that article");
});

test("round 225: a card whose name misspells a boxer it holds is not missing its named fight", () => {
  assert.ok(spelledClose("Derevyenchenko", "Sergiy Derevyanchenko"));
  assert.ok(spelledClose("Riakphore", "Richard Riakporhe"));
  assert.ok(spelledClose("Billam Smith", "Chris Billam-Smith"));
  assert.ok(spelledClose("Brown", "Akeem Ennis-Brown"));
  assert.ok(spelledClose("Auimatagi Jr.", "Mose Auimatagi Jr."));
  assert.ok(!spelledClose("Morales", "Alejandro Ortiz"));
  assert.ok(!spelledClose("Rosa", "Andrew Moloney"));
  assert.ok(!spelledClose("Rico", "Rico Verhoeven"), "a first name is not the surname");
  assert.ok(!spelledClose("Cruz", "Luis Cruces"), "short words need the exact name");
  const m = db();
  m.exec("UPDATE events SET name = 'Crawfurd vs. Khan' WHERE id = 11");
  assert.deepEqual(cardsToLook(m, readHeld(m)).map((c) => c.name), ["Crawford vs Kavaliauskas"], "Crawfurd vs. Khan holds Crawford v Khan");
  m.exec("UPDATE events SET name = 'Crawfurd vs. Brook' WHERE id = 11");
  assert.deepEqual(cardsToLook(m, readHeld(m)).map((c) => c.name).sort(), ["Crawford vs Kavaliauskas", "Crawfurd vs. Brook"], "a close spelling on one side is not enough when the other side does not fit");
});

test("round 226: a side that fits five or more held boxers is tried through the ones with a stored article title", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const m = db();
  m.exec(`INSERT INTO boxers VALUES (10,'b10','Abner Munoz',NULL,NULL,'Abner Munoz',10,0,0,0),(11,'b11','Bo Munoz',NULL,NULL,NULL,1,0,0,0),(12,'b12','Cy Munoz',NULL,NULL,NULL,1,0,0,0),
      (13,'b13','Di Munoz',NULL,NULL,NULL,1,0,0,0),(14,'b14','Ed Munoz',NULL,NULL,NULL,1,0,0,0),(15,'b15','Flo Munoz',NULL,NULL,NULL,1,0,0,0);
    INSERT INTO events VALUES (20,'e20','Crawford vs. Munoz','2020-06-01',NULL),(21,'e21','Munoz Night','2020-01-01',NULL);
    INSERT INTO bouts VALUES (110,'v110',20,3,4,'Welterweight',10,3,'UD',10,0,NULL),(111,'v111',21,10,11,'Welterweight',8,10,'UD',8,0,NULL),(112,'v112',21,12,13,'Welterweight',8,12,'UD',8,1,NULL),(113,'v113',21,14,15,'Welterweight',8,14,'UD',8,2,NULL);`);
  const dir = fs.mkdtempSync(`${os.tmpdir()}/wf-`);
  const TABLE = (rows: string) => `==Professional boxing record==\n{|class="wikitable"\n|-\n!No.\n!Result\n!Record\n!Opponent\n!Type\n!Round, time\n!Date\n!Location\n!Notes\n${rows}\n|}\n`;
  const ROW = (res: string, opp: string, type: string, round: string, date: string) => `|-\n|1\n|${res}\n|1–0\n|${opp}\n|${type}\n|${round}\n|${date}\n|Arena\n|`;
  const page = (title: string, rows: string) => fs.writeFileSync(`${dir}/${title.replace(/[^A-Za-z0-9_-]/g, "_")}.json`, JSON.stringify({ page: title.replace(/ /g, "_"), revision: "1", wikitext: TABLE(rows) }));
  page("Abner Munoz", ROW("Loss", "Terence Crawford", "TKO", "5 (12)", "1 Jun 2020"));
  page("Terence Crawford", ROW("Win", "Somebody Else", "UD", "12", "1 Jan 2019"));
  const r = await fightsSource.run!({ main: m, fetch: { cacheDir: dir }, log: () => {} } as never);
  const mine = r.changes.filter((c) => c.targetKey.includes("|e20|"));
  assert.equal(mine.length, 1, "the one Munoz with an article that has the row");
  assert.equal((mine[0].new as { winner: string }).winner, "Terence Crawford");
});

test("round 227: a card whose named opponent did not fight, when the article's only row that night names another held boxer", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const m = db();
  // "Crawford vs. Porter": Porter fought Lopez on the card instead (held); Crawford's article has Khan that night (a held boxer, the replacement)
  m.exec(`INSERT INTO boxers VALUES (16,'b16','Shawn Porter',NULL,NULL,'Shawn Porter',31,3,1,0);
    INSERT INTO events VALUES (22,'e22','Crawford vs. Porter','2020-11-20',NULL);
    INSERT INTO bouts VALUES (114,'v114',22,16,3,'Welterweight',10,16,'UD',10,0,NULL),(115,'v115',22,1,16,'Welterweight',12,NULL,NULL,NULL,1,'cancelled');`);
  const dir = fs.mkdtempSync(`${os.tmpdir()}/wf-`);
  const TABLE = (rows: string) => `==Professional boxing record==\n{|class="wikitable"\n|-\n!No.\n!Result\n!Record\n!Opponent\n!Type\n!Round, time\n!Date\n!Location\n!Notes\n${rows}\n|}\n`;
  const ROW = (res: string, opp: string, type: string, round: string, date: string) => `|-\n|1\n|${res}\n|1–0\n|${opp}\n|${type}\n|${round}\n|${date}\n|Arena\n|`;
  const page = (title: string, rows: string) => fs.writeFileSync(`${dir}/${title.replace(/[^A-Za-z0-9_-]/g, "_")}.json`, JSON.stringify({ page: title.replace(/ /g, "_"), revision: "1", wikitext: TABLE(rows) }));
  page("Terence Crawford", ROW("Win", "Amir Khan", "TKO", "6 (12)", "20 Nov 2020"));
  page("Shawn Porter", ROW("Win", "Teofimo Lopez", "UD", "10", "20 Nov 2020"));
  page("Amir Khan", ROW("Loss", "Terence Crawford", "TKO", "6 (12)", "20 Nov 2020"));
  let r = await fightsSource.run!({ main: m, fetch: { cacheDir: dir }, log: () => {} } as never);
  const mine = r.changes.filter((c) => c.targetKey.includes("|e22|"));
  assert.equal(mine.length, 1, "Porter's own fight that night is held, so only Crawford's row is a replacement");
  assert.match(mine[0].label, /card's name gives "Porter"; both fighters' articles give Amir Khan/);
  assert.equal((mine[0].evidence as { corroboration: string }).corroboration, "both fighters' articles agree");
  // Khan's article tells it differently: nothing
  page("Amir Khan", ROW("Loss", "Terence Crawford", "UD", "12", "20 Nov 2020"));
  r = await fightsSource.run!({ main: m, fetch: { cacheDir: dir }, log: () => {} } as never);
  assert.equal(r.changes.filter((c) => c.targetKey.includes("|e22|")).length, 0, "two articles that disagree propose nothing");
  // two rows that night in Crawford's article: nothing
  page("Amir Khan", "");
  page("Terence Crawford", ROW("Win", "Amir Khan", "TKO", "6 (12)", "20 Nov 2020") + "\n" + ROW("Win", "Ray Robinson", "KO", "1 (4)", "21 Nov 2020"));
  r = await fightsSource.run!({ main: m, fetch: { cacheDir: dir }, log: () => {} } as never);
  assert.equal(r.changes.filter((c) => c.targetKey.includes("|e22|")).length, 0, "the article's only row within a day, or nothing");
});

test("round 228: a disambiguation page leads on to the boxer's own entry, not another person's", () => {
  const b = { id: 1, ext: "b1", name: "Jorge Silva", aliases: [], nickname: null, title: null };
  const dab = `'''Jorge Silva''' may refer to:\n* [[Jorge Silva (footballer)]]\n* [[Jorge Silva (Brazilian boxer)|Jorge Silva]] (born 1990)\n* [[Jorge Silva (Mexican boxer)]]\n* [[Jorge Luis Silva (boxer)]]\n* [[Mickey Walker (boxer)]]\n{{hndis|Silva, Jorge}}`;
  assert.deepEqual(boxerSenses(dab, b), ["Jorge_Silva_(Brazilian_boxer)", "Jorge_Silva_(Mexican_boxer)", "Jorge_Luis_Silva_(boxer)"], "one middle name more is the same name (round 222)");
  assert.deepEqual(boxerSenses("'''Jorge Silva''' is a boxer. [[Jorge Silva (Mexican boxer)]]", b), [], "only on a disambiguation page");
});

test("round 229: a search result is the boxer's article only by name, with at most a boxing note", () => {
  const b = { id: 1, ext: "b1", name: "Jose Perez", aliases: ["Pepe Perez"], nickname: null, title: null };
  assert.ok(searchFits("José_Pérez_(boxer)", b));
  assert.ok(searchFits("Jose_Perez_(Mexican_boxer)", b));
  assert.ok(searchFits("Pepe_Pérez", b), "an alias");
  assert.ok(!searchFits("José_Pérez_(footballer)", b));
  assert.ok(!searchFits("José_Pérez_Jr.", b));
  assert.ok(!searchFits("José_Luis_Pérez", b));
});

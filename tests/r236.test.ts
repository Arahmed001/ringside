import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { historySource, wikiDuplicates, dropWikiDuplicates, applyHistory } from "../lib/watch/history";

/** Round 236. */

function world() {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, birth_year INT, weight_class TEXT, rating REAL DEFAULT 1500);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);
    INSERT INTO boxers (id, external_id, name, wikipedia_title, birth_year, weight_class) VALUES (1,'b1','Oleksandr Usyk','Oleksandr Usyk',1987,'Cruiserweight'),(2,'b2','Epifanio Mendoza',NULL,1976,'Cruiserweight');
    INSERT INTO events VALUES (10,'e10','Vendor card','2013-12-14',NULL,NULL,NULL,NULL);
    INSERT INTO bouts VALUES (100,'v100',10,1,2,'Cruiserweight',10,1,'TKO',4,0,NULL);`);
  return d;
}
const table = (rows: string[]) => `==Professional boxing record==\n{| class="wikitable"\n! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes\n${rows.map((x) => `|-\n| ${x}`).join("\n")}\n|}`;

test("historic fights: a fight the vendor holds under another date (same pair and winner within 120 days) is not proposed; a rematch with another winner is", async () => {
  const d = world();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r236-"));
  fs.writeFileSync(path.join(dir, "Oleksandr_Usyk.json"), JSON.stringify({ page: "Oleksandr_Usyk", revision: "1", wikitext: table([
    "5 || Win || 5–0 || Epifanio Mendoza || TKO || 4 (10) || Dec 7, 2013 || Brovary, Ukraine ||",
    "9 || Loss || 8–1 || Epifanio Mendoza || UD || 10 || Feb 1, 2014 || Kyiv, Ukraine ||",
  ]) }));
  const r = await historySource.run!({ main: d, fetch: { cacheDir: dir }, log: () => {} });
  assert.match(r.refused.find((x) => /2013-12-07/.test(x.scope))!.reason, /vendor holds this fight on 2013-12-14/);
  assert.deepEqual(r.changes.map((c) => c.label.slice(0, 45)), ["Oleksandr Usyk v Epifanio Mendoza, 2014-02-01"], "a rematch the other way round is its own fight");
});

test("an approved fight the vendor now holds under another date is listed, removed with --remove, and not written again by a replay", () => {
  const d = world();
  d.exec(`INSERT INTO events VALUES (11,'wikipedia:event:2013-12-07:b1:b2','Oleksandr Usyk vs. Epifanio Mendoza','2013-12-07',NULL,NULL,NULL,NULL);
    INSERT INTO bouts VALUES (101,'wikipedia:2013-12-07:b1:b2',11,1,2,'Cruiserweight',10,1,'TKO',4,0,NULL);
    INSERT INTO events VALUES (12,'wikipedia:event:2013-03-01:b1:b2','Oleksandr Usyk vs. Epifanio Mendoza','2013-03-01',NULL,NULL,NULL,NULL);
    INSERT INTO bouts VALUES (102,'wikipedia:2013-03-01:b1:b2',12,1,2,'Cruiserweight',10,2,'UD',10,0,NULL);`);
  assert.deepEqual(wikiDuplicates(d).map((x) => [x.id, x.wikiDate, x.vendorDate]), [[101, "2013-12-07", "2013-12-14"]], "the earlier fight with the other winner is not a double");
  assert.equal(dropWikiDuplicates(d), 1);
  assert.equal(d.prepare("SELECT COUNT(*) n FROM events WHERE id = 11").get()!.n, 0, "its empty card goes too");
  const proposal = { kind: "fight_added", targetKey: "history|2013-12-07|b1|b2", old: null, new: {},
    evidence: { apply: { eventExternalId: "wikipedia:event:2013-12-07:b1:b2", redExternalId: "b1", blueExternalId: "b2", winnerExternalId: "b1", method: "TKO", endRound: 4, rounds: 10, weightClass: "Cruiserweight",
      newCard: { externalId: "wikipedia:event:2013-12-07:b1:b2", name: "Oleksandr Usyk vs. Epifanio Mendoza", date: "2013-12-07" } } } };
  assert.deepEqual(applyHistory(d, proposal), { ok: false, error: "stale" });
  assert.equal(d.prepare("SELECT COUNT(*) n FROM events WHERE id > 10 AND date = '2013-12-07'").get()!.n, 0, "no card left behind");
});

test("new fighters: a held namesake with no birth year is the same person only if their fights fit the candidate's age", async () => {
  const { maySamePerson } = await import("../lib/watch/new-boxers");
  assert.equal(maySamePerson({ y: null, first: "2026-01-29", last: "2026-06-01" }, 1942), false, "the Muhammad Ali we hold fights in 2026");
  assert.equal(maySamePerson({ y: null, first: "1995-03-01", last: "2008-05-01" }, 1975), true, "fights at 20 to 33");
  assert.equal(maySamePerson({ y: 1980, first: null, last: null }, 1980), true);
  assert.equal(maySamePerson({ y: 1996, first: "2020-02-22", last: "2020-02-22" }, 1942), false, "both years known and far apart");
  assert.equal(maySamePerson({ y: null, first: null, last: null }, 1942), true, "no fights held: treated as possibly the same, to be safe");
  assert.equal(maySamePerson({ y: 1990, first: null, last: null }, null), true, "the candidate's year unknown: to be safe");
});

test("jobs: a second run of the same job is refused while the first holds the lock; a lock left by a process that died is taken over", async () => {
  const { holdLock } = await import("../lib/jobs");
  const { spawnSync } = await import("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r236-lock-"));
  const file = path.join(dir, "watch.lock");
  fs.writeFileSync(file, JSON.stringify({ pid: process.ppid, since: "2026-12-22T00:00:00Z" })); // a live process (our parent)
  const busy = holdLock("watch", dir);
  assert.equal(busy.ok, false);
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid!; // finished, so no longer alive
  fs.writeFileSync(file, JSON.stringify({ pid: dead, since: "2026-12-22T00:00:00Z" }));
  const mine = holdLock("watch", dir);
  assert.equal(mine.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).pid, process.pid);
  if (mine.ok) mine.release();
  assert.equal(fs.existsSync(file), false);
});

test("round 236: a division from a Wikipedia article: several-line weight lists, weight_class, kilograms, a boxer's categories, never a trainer's text", async () => {
  const { divisionFromArticle } = await import("../lib/watch/new-boxers");
  const box = (field: string, rest = "") => `{{Infobox boxer\n| name = X\n${field}\n| height = 1\n}}\n${rest}`;
  assert.equal(divisionFromArticle(box("| weight = {{plainlist|\n* [[Middleweight]]\n* [[Heavyweight]]\n}}"))?.division, "Heavyweight");
  assert.equal(divisionFromArticle(box("| weight_class = [[Lightweight]]"))?.division, "Lightweight");
  assert.equal(divisionFromArticle(box("| weight = 63.5 kg (140 lbs)"))?.division, "Super Lightweight");
  assert.equal(divisionFromArticle(box("| weight = ", "X was a boxer.\n[[Category:Light-heavyweight boxers]]"))?.division, "Light Heavyweight");
  assert.equal(divisionFromArticle(box("| weight = ", "X was an English heavyweight prizefighter.\n== Career ==\nfought a middleweight"))?.division, "Heavyweight");
  assert.equal(divisionFromArticle("{{Infobox person\n| name = Cus\n}}\nCus trained heavyweight champion Mike Tyson.\n[[Category:Heavyweight boxers]]"), null);
  assert.equal(divisionFromArticle(box("| weight = ", "An English bare-knuckle fighter.")), null);
});

test("round 237: career articles give the person; a namesake we hold is linked; roles outside the ring from occupations", async () => {
  const { careerSubject } = await import("../lib/importers/wikipedia-champions");
  const { applyBoxerLink, attachCareerReigns, rolesFromOccupations } = await import("../lib/watch/new-boxers");
  assert.equal(careerSubject("Boxing career of Muhammad Ali"), "Muhammad Ali");
  assert.equal(careerSubject("Muhammad Ali"), null);
  assert.deepEqual(rolesFromOccupations(["coach", "boxer", "boxing trainer", "boxing manager"]), ["trainer", "manager"]);
  assert.deepEqual(rolesFromOccupations(["writer", "historian", "boxer", "journalist"]), ["writer"]);
  assert.deepEqual(rolesFromOccupations(["boxer"]), []);
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, wikidata_id TEXT, wikipedia_title TEXT, birth_date TEXT, birth_year INT, death_date TEXT);
    CREATE TABLE title_reigns (id INTEGER PRIMARY KEY, wiki_title TEXT, wikidata_id TEXT, boxer_id INT);
    CREATE TABLE wikidata_boxers (qid TEXT, matched_boxer_id INT, match_method TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT); CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INT, red_id INT, blue_id INT);
    INSERT INTO boxers VALUES (1, 'wikidata:Q36107', 'Muhammad Ali', 'Q36107', 'Muhammad Ali', NULL, 1942, NULL), (2, 'v2', 'Humberto Soto', NULL, NULL, NULL, 1980, NULL);
    INSERT INTO title_reigns VALUES (1, 'Boxing career of Muhammad Ali', 'Q108559710', NULL), (2, NULL, 'Q3110247', NULL);
    INSERT INTO events VALUES (1, '2020-01-01'); INSERT INTO bouts VALUES (1, 1, 2, 99);`);
  assert.equal(attachCareerReigns(d), 1);
  assert.deepEqual({ ...d.prepare("SELECT boxer_id b, wikidata_id q FROM title_reigns WHERE id = 1").get() }, { b: 1, q: "Q36107" });
  const link = (death: string | null) => ({ kind: "boxer_linked", targetKey: "link|v2|Q3110247", old: null, new: null, evidence: { apply: { qid: "Q3110247", ext: "v2", birthDate: "1980-05-11", birthYear: 1980, wikipediaTitle: "Humberto Soto", deathDate: death } } });
  assert.deepEqual(applyBoxerLink(d, link("2019-01-01")), { ok: true, changed: true });
  assert.deepEqual({ ...d.prepare("SELECT wikidata_id q, birth_date bd, death_date dd, wikipedia_title t FROM boxers WHERE id = 2").get() }, { q: "Q3110247", bd: "1980-05-11", dd: null, t: "Humberto Soto" }, "a death before a fight we hold is not written");
  assert.equal((d.prepare("SELECT boxer_id b FROM title_reigns WHERE id = 2").get() as { b: number }).b, 2);
  assert.deepEqual(applyBoxerLink(d, link(null)), { ok: true, changed: false });
});

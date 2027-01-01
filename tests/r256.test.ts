import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Round 256: fights we do not hold, from their own article (1); titles on the line (2); judges' scores (3); venue and city (4); how far the fetching has
 * got (5).
 */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r256-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
const page = (dir: string, title: string, wikitext: string) => fs.writeFileSync(path.join(dir, `${title.replace(/ /g, "_").replace(/[^A-Za-z0-9_-]/g, "_")}.json`), JSON.stringify({ page: title.replace(/ /g, "_"), revision: "1", wikitext }));
const box = (fields: Record<string, string>) => `{{Infobox boxing match\n${Object.entries(fields).map(([k, v]) => `| ${k} = ${v}`).join("\n")}\n}}\n`;
const schema = `CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT, external_id TEXT, aliases TEXT, nickname TEXT, birth_year INTEGER, weight_class TEXT, rating REAL, slug TEXT);
  CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, date TEXT, name TEXT, venue TEXT, city TEXT, country TEXT);
  CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, winner_id INTEGER, method TEXT, end_round INTEGER, rounds INTEGER, status TEXT, title TEXT, weight_class TEXT, vendor_scores TEXT);`;

test("1. a fight we do not hold, from its own article and a fighter's record, into the Wikipedia-records queue", async () => {
  const { fightArticleChanges, FIGHT_ARTICLE_CORROBORATION } = await import("../lib/watch/fight-articles");
  const { forgetFightIndex } = await import("../lib/rtd-check");
  const db = new DatabaseSync(":memory:");
  db.exec(schema + `INSERT INTO boxers (id, name, wikipedia_title, external_id, weight_class) VALUES (1, 'Jermain Taylor', 'Jermain_Taylor', 'T', 'Middleweight'), (2, 'Bernard Hopkins', 'Bernard_Hopkins', 'H', 'Middleweight');
    INSERT INTO events VALUES (1, 'e1', '2006-06-17', 'another night', NULL, NULL, NULL);
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, winner_id, method, end_round, rounds, weight_class) VALUES (1, 'x', 1, 1, 2, NULL, 'UD', 12, 12, 'Middleweight');`);
  const dir = path.join(tmp, "c1"); fs.mkdirSync(dir);
  page(dir, "Bernard Hopkins vs. Jermain Taylor", box({ "fight date": "July 16, 2005", fighter1: "[[Bernard Hopkins]]", fighter2: "[[Jermain Taylor]]", result: "Taylor wins via split decision", location: "MGM Grand Garden Arena, Paradise, Nevada" }));
  page(dir, "Jermain Taylor", `==Professional boxing record==\n{| class="wikitable"\n! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes\n|-\n| 1 || Win || 1–0 || [[Bernard Hopkins]] || SD || 12 || Jul 16, 2005 || MGM Grand Garden Arena, Paradise, Nevada, US || Won middleweight titles\n|}\n`);
  forgetFightIndex(dir);
  const run = fightArticleChanges(db, null, dir, new Date("2026-12-24T00:00:00Z"));
  assert.equal(run.changes.length, 1, JSON.stringify(run.refused));
  const c = run.changes[0];
  assert.equal(c.kind, "fight_added");
  assert.equal(c.targetKey, "history|2005-07-16|H|T", "the records reader's key: never proposed twice");
  assert.deepEqual({ w: (c.new as { winner: string }).winner, m: (c.new as { method: string }).method, r: (c.new as { rounds: number }).rounds }, { w: "Jermain Taylor", m: "SD", r: 12 });
  const ev = c.evidence as { corroboration: string; apply: { newCard: { city: string; country: string } } };
  assert.equal(ev.corroboration, FIGHT_ARTICLE_CORROBORATION);
  assert.equal(ev.apply.newCard.country, "United States", "the record's place, which ends with a country (the box's ends with a state)");
  // the same fight held already: nothing
  db.exec(`INSERT INTO events VALUES (2, 'e2', '2005-07-16', 'held', NULL, NULL, NULL); INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, winner_id, method, end_round, rounds) VALUES (2, 'y', 2, 2, 1, 1, 'SD', 12, 12);`);
  assert.equal(fightArticleChanges(db, null, dir, new Date("2026-12-24T00:00:00Z")).changes.length, 0);
  // a box and a record that name different winners: not proposed
  db.exec("DELETE FROM bouts WHERE id = 2");
  page(dir, "Bernard Hopkins vs. Jermain Taylor", box({ "fight date": "July 16, 2005", fighter1: "[[Bernard Hopkins]]", fighter2: "[[Jermain Taylor]]", result: "Hopkins wins via split decision" }));
  forgetFightIndex(dir);
  const r2 = fightArticleChanges(db, null, dir, new Date("2026-12-24T00:00:00Z"));
  assert.equal(r2.changes.length, 0);
  assert.match(r2.refused[0].reason, /different winners/);
  assert.match(src("lib/watch/group-key.ts"), /"fight\.fight_article"/);
  assert.match(src("scripts/rtd-check.ts"), /proposeFightArticles\(accountsDb\(\), fa\)/);
});

test("2. titles on the line: listed when the site holds none, or one the box does not name", async () => {
  const { bodiesOf, checkStoppages } = await import("../lib/stoppage-check");
  const { forgetFightIndex } = await import("../lib/rtd-check");
  assert.deepEqual(bodiesOf("[[WBC]], [[WBO]] and ''[[The Ring (magazine)|The Ring]]'' lightweight titles"), ["The Ring", "WBC", "WBO"]);
  assert.deepEqual(bodiesOf("WBA Super World Lightweight Champion"), ["WBA"]);
  const db = new DatabaseSync(":memory:");
  db.exec(schema + `INSERT INTO boxers (id, name, external_id, wikipedia_title) VALUES (1, 'Andre Berto', 'B', 'Andre_Berto'), (2, 'Steve Forbes', 'F', NULL), (3, 'Vernon Forrest', 'V', 'Vernon_Forrest'), (4, 'Shane Mosley', 'M', NULL), (5, 'Ricky Hatton', 'R', NULL), (6, 'Paulie Malignaggi', 'P', NULL);
    INSERT INTO events VALUES (1, 'e1', '2008-09-27', 'a', NULL, 'Carson', 'United States'), (2, 'e2', '2002-01-26', 'b', NULL, 'New York', 'United States'), (3, 'e3', '2008-11-22', 'c', NULL, 'Las Vegas', 'United States');
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, winner_id, method, end_round, rounds, title) VALUES
      (1, 'a', 1, 1, 2, 1, 'UD', 12, 12, 'WBC World Welterweight Champion'), (2, 'b', 2, 3, 4, 3, 'UD', 12, 12, 'WBC World Welterweight Champion'), (3, 'c', 3, 5, 6, 5, 'TKO', 11, 12, NULL);`);
  const dir = path.join(tmp, "c2"); fs.mkdirSync(dir);
  page(dir, "Andre Berto vs. Steve Forbes", box({ fighter1: "Andre Berto", fighter2: "Steve Forbes", "fight date": "September 27, 2008", titles: "[[WBA]] welterweight title" }));
  page(dir, "Shane Mosley vs. Vernon Forrest", box({ fighter1: "Shane Mosley", fighter2: "Vernon Forrest", "fight date": "January 26, 2002", titles: "WBC and The Ring welterweight titles" }));
  page(dir, "Ricky Hatton vs. Paulie Malignaggi", box({ fighter1: "Ricky Hatton", fighter2: "Paulie Malignaggi", "fight date": "November 22, 2008", titles: "IBO and The Ring light welterweight titles", location: "MGM Grand Garden Arena, Paradise, Nevada, US" }));
  forgetFightIndex(dir);
  const t = checkStoppages(db, dir).titles!;
  assert.equal(t.withText, 3);
  assert.deepEqual(t.differ.map((f) => [f.boutId, f.held, f.says]).sort(), [[1, "WBC", "WBA"], [3, "—", "IBO, The Ring"]], "Forrest v Mosley: WBC is one of the box's two, so it agrees");
});

test("3. judges' scores: three that fit the rounds and the decision, red's first, compared whichever way round", async () => {
  const { scoresIn, readScores, scoreChanges, applyScores, SCORES_SOURCE_ID } = await import("../lib/watch/fight-scores");
  const { forgetFightIndex } = await import("../lib/rtd-check");
  assert.deepEqual(scoresIn("Pacquiao gained one-sided verdicts from all three judges – 119–108, 120–108 and 120–107.", 12, "UD"), [[119, 108], [120, 108], [120, 107]]);
  assert.equal(scoresIn("The three judges scored the fight 100–90, 99–91, and 98–92 in his favour.", 12, "UD"), null, "ten rounds' scores for a twelve-round fight");
  assert.deepEqual(scoresIn("Taylor was awarded a majority decision victory with scores of 115–113, 117–112 and an even 114–114.", 12, "MD"), [[115, 113], [117, 112], [114, 114]]);
  assert.equal(scoresIn("Smith was awarded a unanimous decision victory, with scores of 119–110, 116–112 and 115–113.", 12, "MD"), null, "the sentence names another kind of decision");
  assert.equal(scoresIn("Their first fight was a draw: 118–110, 115–113 and 114–114.", 12, "MD"), null, "another of their fights");
  assert.equal(scoresIn("Scores were 115–113, 113–115 and 116–112.", 12, "UD"), null, "scores both ways round");
  const db = new DatabaseSync(":memory:");
  db.exec(schema + `INSERT INTO boxers (id, name, external_id) VALUES (1, 'Manny Pacquiao', 'P'), (2, 'Shane Mosley', 'M'), (3, 'Marcos Maidana', 'A'), (4, 'Adrien Broner', 'B');
    INSERT INTO events VALUES (1, 'e1', '2011-05-07', 'a', NULL, NULL, NULL), (2, 'e2', '2013-12-14', 'b', NULL, NULL, NULL);
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, winner_id, method, end_round, rounds, vendor_scores) VALUES
      (1, 'a', 1, 2, 1, 1, 'UD', 12, 12, NULL), (2, 'b', 2, 3, 4, 3, 'UD', 12, 12, '["109-117","109-116","110-115"]');`);
  const dir = path.join(tmp, "c3"); fs.mkdirSync(dir);
  page(dir, "Manny Pacquiao vs. Shane Mosley", box({ "fight date": "May 7, 2011" }) + "Pacquiao gained one-sided verdicts from all three judges – 119–108, 120–108 and 120–107.");
  page(dir, "Adrien Broner vs. Marcos Maidana", box({ "fight date": "December 14, 2013" }) + "The judges scored the fight 115–110, 116–109, and 117–109 in favour of Maidana.");
  forgetFightIndex(dir);
  const run = readScores(db, dir);
  assert.equal(run.missing.length, 1);
  assert.deepEqual(run.missing[0].scores, ["108-119", "108-120", "107-120"], "Mosley is red: red's score first");
  assert.equal(run.agree.length, 1, "Maidana v Broner held loser-first: the same scores");
  const c = scoreChanges(run).changes[0];
  assert.equal(c.kind, "scores_added");
  assert.deepEqual(applyScores(db, c), { ok: true, changed: true });
  assert.deepEqual((JSON.parse((db.prepare("SELECT wiki_scores s FROM bouts WHERE id = 1").get() as { s: string }).s) as { scores: string[] }).scores, ["108-119", "108-120", "107-120"], "round 346: kept apart from the supplier's");
  assert.deepEqual(applyScores(db, c), { ok: true, changed: false }, "twice is harmless");
  db.exec(`UPDATE bouts SET vendor_scores = '["110-118","110-118","110-118"]' WHERE id = 1`);
  assert.deepEqual(applyScores(db, c), { ok: false, error: "stale" }, "the vendor's own, once they come, are kept");
  assert.equal(SCORES_SOURCE_ID, "wikipedia:scores");
  assert.match(src("lib/watch/run.ts"), /webPhotosSource, scoresSource[\],]/);
  assert.match(src("lib/ingest.ts"), /replayScores\(db, acc\)/);
  assert.match(src("lib/ingest.ts"), /vendor_scores=COALESCE\(excluded\.vendor_scores, bouts\.vendor_scores\)/, "an update keeps approved scores where it brings none");
});

test("4. venue and city: listed when the card has none, or its city is nowhere in the box (Las Vegas is Paradise)", async () => {
  const { checkStoppages } = await import("../lib/stoppage-check");
  const { forgetFightIndex } = await import("../lib/rtd-check");
  const { placeOf } = await import("../lib/place");
  assert.deepEqual(placeOf("Las Vegas Hilton, Winchester, Nevada, US"), { venue: "Las Vegas Hilton", city: "Winchester, Nevada", country: "United States" });
  const db = new DatabaseSync(":memory:");
  db.exec(schema + `INSERT INTO boxers (id, name, external_id) VALUES (1, 'Manny Pacquiao', 'P'), (2, 'Miguel Cotto', 'C'), (3, 'Kell Brook', 'K'), (4, 'Michael Jennings', 'J'), (5, 'Oleksandr Usyk', 'U'), (6, 'Daniel Dubois', 'D');
    INSERT INTO events VALUES (1, 'e1', '2009-11-14', 'a', 'MGM Grand', 'Las Vegas', 'United States'), (2, 'e2', '2010-09-18', 'b', 'LG Arena', 'Birmingham', 'England'), (3, 'e3', '2023-08-26', 'c', 'Tarczynski Arena', 'Wroclaw', 'Poland');
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, winner_id, method, end_round, rounds) VALUES (1, 'a', 1, 1, 2, 1, 'TKO', 12, 12), (2, 'b', 2, 3, 4, 3, 'TKO', 5, 12), (3, 'c', 3, 5, 6, 5, 'KO', 9, 12);`);
  const dir = path.join(tmp, "c4"); fs.mkdirSync(dir);
  page(dir, "Manny Pacquiao vs. Miguel Cotto", box({ fighter1: "Manny Pacquiao", fighter2: "Miguel Cotto", "fight date": "November 14, 2009", location: "[[MGM Grand Garden Arena]], [[Paradise, Nevada]], United States" }));
  page(dir, "Kell Brook vs. Michael Jennings", box({ fighter1: "Kell Brook", fighter2: "Michael Jennings", "fight date": "September 18, 2010", location: "LG Arena, Solihull, West Midlands" }));
  page(dir, "Oleksandr Usyk vs. Daniel Dubois", box({ fighter1: "Oleksandr Usyk", fighter2: "Daniel Dubois", "fight date": "August 26, 2023", location: "Stadion Wrocław, Wrocław, Poland" }));
  forgetFightIndex(dir);
  const p = checkStoppages(db, dir).place!;
  assert.equal(p.withText, 3);
  assert.deepEqual(p.differ.map((f) => f.boutId), [2], "Birmingham is not Solihull; Wroclaw is Wrocław");
});

test("5. how far the fetching has got, on the page and in the notice; the listed parts on the Retirement rounds page", async () => {
  const { fightArticlesToFetch, linkedFightTitles, forgetFightIndex } = await import("../lib/rtd-check");
  const db = new DatabaseSync(":memory:");
  db.exec(schema + `INSERT INTO boxers (id, name, external_id) VALUES (1, 'Aaron Pryor', 'P'), (2, 'Alexis Arguello', 'A'), (3, 'Nobody Known', 'N');`);
  const dir = path.join(tmp, "c5"); fs.mkdirSync(dir);
  page(dir, "Aaron Pryor", "He beat [[Aaron Pryor vs. Alexis Argüello|Argüello]] twice, and [[Unknown Man vs. Other Man]].");
  forgetFightIndex(dir);
  assert.equal(linkedFightTitles(dir).length, 2);
  const counts = { linked: 0 };
  const todo = fightArticlesToFetch(db, dir, new Set(), 100, counts);
  assert.deepEqual(todo, ["Aaron Pryor vs. Alexis Argüello"], "a fight the site lacks between two fighters it holds is fetched; one between strangers is not");
  assert.equal(counts.linked, 1);
  assert.match(src("scripts/rtd-check.ts"), /articles = \{ cached: fightIndex\(cacheDir\)\.size, linkedLeft: left\.linked, guessedLeft: leftAll\.length - left\.linked[ ,]/);
  const page_ = src("components/RetirementCheck.tsx");
  for (const part of ["titles", "place", "scores"]) assert.match(page_, new RegExp(`data\\.stoppage\\?\\.${part} && listSection`));
  assert.match(page_, /r\.articles && <p/);
  assert.match(src("components/RetirementNotice.tsx"), /k\?\.titles\?\.differ\.length/);
});

import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Round 255: a sentence's date must fit the fight (1), a disqualification in a fight article names both (2), fight articles found by their links and by
 * surnames, fetched within a limit (3), the box's winner and round (4), and where each answer came from with a filter (5).
 */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r255-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
const box = (result: string, date: string, more = "") => `{{Infobox boxing match\n| Fight Name = A vs. B\n| fight date = ${date}\n| result = ${result}\n}}\n${more}`;
const page = (dir: string, title: string, wikitext: string) => fs.writeFileSync(path.join(dir, `${title.replace(/ /g, "_").replace(/[^A-Za-z0-9_-]/g, "_")}.json`), JSON.stringify({ page: title.replace(/ /g, "_"), revision: "1", wikitext }));
const schema = `CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT, external_id TEXT);
  CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT, name TEXT);
  CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, winner_id INTEGER, method TEXT, end_round INTEGER, rounds INTEGER, status TEXT, title TEXT);`;

test("1. the date must fit: production's five misreadings, and what still reads", async () => {
  const { dateFits } = await import("../lib/rtd-check");
  assert.equal(dateFits("When Harry Wills was stripped of the title after losing by disqualification to Jack Sharkey on October 12, 1926, Godfrey defeated Larry Gains on November 8, 1926.", "1926-09-21"), false, "Godfrey v Sharkey");
  assert.equal(dateFits("On June 19, 1934, Paul defeated Miller due to a second round disqualification for a low-blow.", "1934-08-03"), false, "Miller v Paul");
  assert.equal(dateFits("Norris also lost the April, 1995, rematch by disqualification.", "1995-08-19"), false, "Norris v Santana");
  assert.equal(dateFits("In 1997 Jones had his first professional loss, a disqualification against Montell Griffin.", "1997-08-07", 2), false, "Jones v Griffin: two fights that year");
  assert.equal(dateFits("Velázquez captured the WBC light welterweight title in 1976 with a disqualification win over Saensak Muangsurin.", "1976-10-29", 2), false, "Velásquez v Muangsurin");
  assert.equal(dateFits("In 1997 Jones had his first professional loss, a disqualification against Montell Griffin.", "1997-03-21", 1), true, "one fight that year: the year is enough");
  assert.equal(dateFits("On May 7, 2005, Corrales defeated Castillo via TKO in the tenth round.", "2005-05-07"), true);
  assert.equal(dateFits("On 3 November 2007 Maccarinelli defended against Azzaoui.", "2007-11-03"), true, "day-month-year too");
  assert.equal(dateFits("He began 2018 with a KO in March and a TKO over Sebire in May.", "2018-05-19", 2), true, "the month named");
  const { checkRetirements } = await import("../lib/rtd-check");
  assert.match(src("lib/rtd-check.ts"), /if \(!dateFits\(s, b\.date, b\.pairs\)\) continue;/);
  assert.match(src("lib/stoppage-check.ts"), /if \(!src\.any && !dateFits\(s, b\.date, b\.pairs\)\) continue;/);
  assert.equal(typeof checkRetirements, "function");
});

test("2. a disqualification in the fight's own article names both fighters (Holyfield v Moorer II was read from Tyson's)", async () => {
  const { checkStoppages } = await import("../lib/stoppage-check");
  const db = new DatabaseSync(":memory:");
  db.exec(schema + `INSERT INTO boxers VALUES (1, 'Evander Holyfield', NULL, 'H'), (2, 'Michael Moorer', NULL, 'M'), (3, 'Mike Tyson', NULL, 'T');
    INSERT INTO events VALUES (1, '1994-04-22', 'a'), (2, '1997-11-08', 'b');
    INSERT INTO bouts VALUES (1, 'a', 1, 1, 2, 2, 'MD', NULL, 12, NULL, NULL), (2, 'b', 2, 1, 2, 1, 'RTD', 8, 12, NULL, NULL);`);
  const dir = path.join(tmp, "c2"); fs.mkdirSync(dir);
  page(dir, "Evander Holyfield vs. Michael Moorer II", "It was held in 1997. He would then successfully defend the title in a rematch with Tyson after Tyson was disqualified in the third round for biting Holyfield's ears.");
  assert.equal(checkStoppages(db, dir).dq!.withText, 0);
});

test("3. fight articles: by surnames (Wikipedia's spelling), linked titles fetched first, at most the limit", async () => {
  const { titleKey, fightKey, fightArticleFiles, fightArticlesToFetch, linkedFightTitles, forgetFightIndex, FETCH_MAX } = await import("../lib/rtd-check");
  assert.equal(titleKey("Floyd Mayweather Jr. vs. Manny Pacquiao"), fightKey("Manny Pacquiao", "Floyd Mayweather", 1));
  assert.equal(titleKey("Canelo Álvarez vs. Gennady Golovkin III"), fightKey("Saul Alvarez", "Gennady Golovkin", 3), "accents folded, a rematch numbered");
  assert.equal(titleKey("Dillian_Whyte_vs_Alexander_Povetkin"), fightKey("Alexander Povetkin", "Dillian Whyte", 1), "\"vs\" without the dot");
  assert.equal(FETCH_MAX, 500);
  const dir = path.join(tmp, "c3"); fs.mkdirSync(dir);
  page(dir, "Floyd Mayweather Jr. vs. Manny Pacquiao", box("Mayweather wins via unanimous decision", "May 2, 2015"));
  page(dir, "Manny Pacquiao", "He fought [[Floyd Mayweather Jr. vs. Manny Pacquiao|Mayweather]] and [[Manny Pacquiao vs. Juan Manuel Márquez IV|Márquez]] and [[Some Other vs. Nobody]].");
  forgetFightIndex(dir);
  assert.deepEqual(fightArticleFiles(dir, "Floyd Mayweather", "Manny Pacquiao", 1).map((x) => x.article), ["Floyd_Mayweather_Jr._vs._Manny_Pacquiao"]);
  assert.deepEqual(linkedFightTitles(dir).sort(), ["Floyd Mayweather Jr. vs. Manny Pacquiao", "Manny Pacquiao vs. Juan Manuel Márquez IV", "Some Other vs. Nobody"]);
  const db = new DatabaseSync(":memory:");
  db.exec(schema + `INSERT INTO boxers VALUES (1, 'Manny Pacquiao', 'Manny Pacquiao', 'P'), (2, 'Juan Manuel Marquez', 'Juan Manuel Márquez', 'M'), (3, 'Floyd Mayweather', 'Floyd Mayweather Jr.', 'F');
    INSERT INTO events VALUES (1, '2004-05-08', 'a'), (2, '2008-03-15', 'b'), (3, '2011-11-12', 'c'), (4, '2012-12-08', 'd'), (5, '2015-05-02', 'e');
    INSERT INTO bouts VALUES (1, 'a', 1, 1, 2, NULL, 'SD', NULL, 12, NULL, 'x'), (2, 'b', 2, 1, 2, 1, 'SD', NULL, 12, NULL, 'x'), (3, 'c', 3, 1, 2, 1, 'MD', NULL, 12, NULL, 'x'), (4, 'd', 4, 2, 1, 2, 'KO', 6, 12, NULL, 'x'), (5, 'e', 5, 3, 1, 3, 'UD', NULL, 12, NULL, 'x');`);
  const todo = fightArticlesToFetch(db, dir, new Set(["Juan Manuel Marquez vs. Manny Pacquiao III"]), 4);
  assert.equal(todo[0], "Manny Pacquiao vs. Juan Manuel Márquez IV", "the linked title first (the fourth fight held); the unknown pair's link is not");
  assert.ok(!todo.includes("Some Other vs. Nobody") && !todo.some((t) => /Mayweather/.test(t)), "already cached");
  assert.ok(!todo.includes("Juan Manuel Marquez vs. Manny Pacquiao III"), "remembered as missing");
  assert.equal(todo.length, 4, "at most the limit");
  assert.match(src("scripts/rtd-check.ts"), /--fetch-max takes a whole number/);
});

test("4. the box's winner and round: read only when the box's date fits; a differing winner becomes a correction of the result", async () => {
  const { checkStoppages } = await import("../lib/stoppage-check");
  const { forgetFightIndex } = await import("../lib/rtd-check");
  const db = new DatabaseSync(":memory:");
  db.exec(schema + `INSERT INTO boxers VALUES (1, 'Carl Froch', NULL, 'F'), (2, 'Mikkel Kessler', NULL, 'K'), (3, 'Artur Beterbiev', NULL, 'B'), (4, 'Callum Smith', NULL, 'S'), (5, 'Diego Corrales', NULL, 'C'), (6, 'Jose Luis Castillo', NULL, 'L');
    INSERT INTO events VALUES (1, '2013-05-25', 'a'), (2, '2024-01-13', 'b'), (3, '2005-05-07', 'c');
    INSERT INTO bouts VALUES (1, 'a', 1, 1, 2, 1, 'UD', NULL, 12, NULL, NULL), (2, 'b', 2, 3, 4, 3, 'TKO', 7, 12, NULL, NULL), (3, 'c', 3, 5, 6, 6, 'TKO', 9, 12, NULL, NULL);`);
  const dir = path.join(tmp, "c4"); fs.mkdirSync(dir);
  page(dir, "Carl Froch vs. Mikkel Kessler", box("Kessler defeated Froch via unanimous decision", "April 24, 2010", "The rematch came in 2013."));
  page(dir, "Artur Beterbiev vs. Joe Smith Jr.", box("Beterbiev defeats Smith Jr. by 2nd round TKO", "June 18, 2022", "In 2024 Beterbiev fought Callum Smith."));
  page(dir, "Diego Corrales vs. José Luis Castillo", box("Corrales wins via 10th round TKO", "May 7, 2005"));
  forgetFightIndex(dir);
  const r = checkStoppages(db, dir).box!;
  assert.equal(r.withText, 1, "the 2010 first fight and Joe Smith Jr. are not this fight");
  assert.deepEqual(r.differ.map((f) => [f.boutId, f.held, f.says, (f as never as { fix: unknown }).fix]), [[3, "Jose Luis Castillo, round 9", "Diego Corrales, round 10", { result: "red", endRound: 10 }]]);
  const { bulkBody } = await import("../components/RetirementCheck");
  const b = bulkBody(r.differ[0], "box");
  assert.deepEqual([b.result, b.endRound, b.method, b.quote], ["red", 10, undefined, "Corrales wins via 10th round TKO"]);
  assert.match(src("components/RetirementNotice.tsx"), /k\?\.box\?\.differ\.length/);
  assert.match(src("lib/nightly.ts"), /; boxes \$\{w\[1\]\}\/\$\{w\[2\]\}/);
});

test("5. each section says where its answers came from, and the page can show the summary boxes' rows only", () => {
  const c = src("components/RetirementCheck.tsx");
  assert.match(c, /From: summary boxes \{b\}, fights' own articles \{g\}, fighters' articles \{f\}, title-history lists \{l\}\./);
  assert.match(c, /const keep = <T extends \{ origin: Origin \}>\(rows: T\[\]\) => \(onlyBox \? rows\.filter\(\(x\) => x\.origin === "box"\) : rows\)/);
  assert.match(c, /checked=\{onlyBox\}/);
});

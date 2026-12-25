import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Round 258: production's check read the main event's summary box for undercard fights whose title is a redirect to it (1), and corrections may already
 * have been made from those boxes (2); disqualification sentences that do not say this fight ended so (3); the press's and an undercard's scores (4);
 * the same place under another name (5).
 */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r258-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
const page = (dir: string, title: string, wikitext: string) => fs.writeFileSync(path.join(dir, `${title.replace(/ /g, "_").replace(/[^A-Za-z0-9_-]/g, "_")}.json`), JSON.stringify({ page: title.replace(/ /g, "_"), revision: "1", wikitext }));
const box = (fields: Record<string, string>) => `{{Infobox boxing match\n${Object.entries(fields).map(([k, v]) => `| ${k} = ${v}`).join("\n")}\n}}\n`;
const schema = `CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT, external_id TEXT);
  CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, date TEXT, name TEXT, venue TEXT, city TEXT, country TEXT);
  CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, winner_id INTEGER, method TEXT, end_round INTEGER, rounds INTEGER, status TEXT, title TEXT, vendor_scores TEXT);`;

test("1. an undercard fight is not read from the main event's box, whichever reader", async () => {
  const { boxNamesOthers, boxResult } = await import("../lib/fight-infobox");
  const { aboutThisFight, forgetFightIndex } = await import("../lib/rtd-check");
  const { checkStoppages } = await import("../lib/stoppage-check");
  const tyson = box({ "fight date": "May 30, 1987", fighter1: "[[Mike Tyson]]", fighter2: "[[Pinklon Thomas]]", result: "Tyson wins via 6th-round TKO" });
  assert.equal(boxNamesOthers(tyson, "Tony Tucker", "Buster Douglas"), true);
  assert.equal(boxNamesOthers(tyson, "Pinklon Thomas", "Mike Tyson"), false);
  assert.equal(boxNamesOthers(box({ result: "Tyson wins" }), "Tony Tucker", "Buster Douglas"), false, "a box without the fighters is not judged by them");
  assert.equal(aboutThisFight(tyson, "1987-05-30", "Tony Tucker", "Buster Douglas"), false);
  assert.equal(aboutThisFight(tyson, "1987-05-30"), true, "without names, as before");
  // a result line naming a winner who is neither fighter gives nothing, even with no fighters in the box
  assert.equal(boxResult(box({ result: "Tyson wins via 1st-round disqualification" }), "Julian Jackson", "Quincy Taylor"), null);
  assert.equal(boxResult(box({ result: "Álvarez wins via 6th-round KO" }), "Canelo Alvarez", "Amir Khan")?.method, "KO", "compared without accents");
  const db = new DatabaseSync(":memory:");
  db.exec(schema + `INSERT INTO boxers VALUES (1, 'Tony Tucker', 'Tony_Tucker', 'T'), (2, 'Buster Douglas', 'Buster_Douglas', 'D');
    INSERT INTO events VALUES (1, 'e', '1987-05-30', 'c', 'Las Vegas Hilton', 'Winchester', 'United States');
    INSERT INTO bouts VALUES (1, 'b', 1, 1, 2, 1, 'TKO', 10, 15, NULL, NULL, NULL);`);
  const dir = path.join(tmp, "u"); fs.mkdirSync(dir);
  page(dir, "Tony Tucker vs. Buster Douglas", tyson + "Tyson knocked Thomas down and the referee stopped the fight.");
  forgetFightIndex(dir);
  const s = checkStoppages(db, dir);
  assert.equal(s.box!.differ.length + s.box!.agreed.length, 0, "no winner-and-round row from Tyson's box");
  assert.equal(s.differ.length + s.agreed.length, 0, "no KO or TKO row either");
  for (const f of ["lib/watch/fight-scores.ts", "lib/watch/fight-referee.ts", "lib/stoppage-check.ts"]) assert.match(src(f), /aboutThisFight\((?:w|p\.text), b\.date, b\.red, b\.blue[,)]/, f);
  assert.equal((src("lib/rtd-check.ts").match(/aboutThisFight\(page\.text, b\.date, b\.red, b\.blue[,)]/g) ?? []).length, 2);
});

test("2. corrections already made from another fight's box are listed to look at again", async () => {
  const { boxCorrectionsToRecheck, otherWinner } = await import("../lib/correction-audit");
  assert.equal(otherWinner("result: Tyson wins via 6th-round TKO", "Tony Tucker", "Buster Douglas"), "Tyson");
  assert.equal(otherWinner("result: Tucker wins via 10th-round TKO", "Tony Tucker", "Buster Douglas"), null);
  assert.equal(otherWinner("result: Mayweather Jr. wins via 8th-round technical knockout", "Floyd Mayweather", "Henry Bruseles"), null);
  const main = new DatabaseSync(":memory:");
  main.exec(schema + `INSERT INTO boxers VALUES (1, 'Tony Tucker', NULL, 'T'), (2, 'Buster Douglas', NULL, 'D'), (3, 'Lennox Lewis', NULL, 'L'), (4, 'Tommy Morrison', NULL, 'M');
    INSERT INTO events VALUES (1, 'e1', '1987-05-30', 'c', NULL, NULL, NULL), (2, 'e2', '1995-10-07', 'd', NULL, NULL, NULL);
    INSERT INTO bouts VALUES (1, 'tucker', 1, 1, 2, 1, 'TKO', 6, 15, NULL, NULL, NULL), (2, 'lewis', 2, 3, 4, 3, 'TKO', 6, 12, NULL, NULL, NULL);`);
  const acc = new DatabaseSync(":memory:");
  acc.exec(`CREATE TABLE reports (id INTEGER PRIMARY KEY, status TEXT, state TEXT, target_type TEXT, target_ext TEXT, field TEXT, proposed_value TEXT, quote TEXT, source_url TEXT);
    INSERT INTO reports VALUES (1, 'accepted', 'active', 'bout', 'tucker', 'end_round', '6', 'result: Tyson wins via 6th-round TKO', 'https://en.wikipedia.org/wiki/Tony_Tucker_vs._Buster_Douglas'),
      (2, 'accepted', 'active', 'bout', 'lewis', 'method', 'TKO', 'result: Lewis wins via 6th round technical knockout', 'https://en.wikipedia.org/wiki/Lennox_Lewis_vs._Tommy_Morrison'),
      (3, 'accepted', 'retired', 'bout', 'tucker', 'method', 'KO', 'result: Tyson wins via KO', NULL);`);
  const dir = path.join(tmp, "a"); fs.mkdirSync(dir);
  const rows = boxCorrectionsToRecheck(main, acc, dir);
  assert.deepEqual(rows.map((x) => [x.id, x.boutId, x.why]), [[1, 1, "the quoted result names Tyson, neither fighter"]], "Lewis v Morrison's own box is fine; a retired correction is not listed");
  assert.match(src("scripts/rtd-check.ts"), /boxCorrectionsToRecheck\(db, accForRecheck, cacheDir\)/);
  assert.match(src("components/RetirementCheck.tsx"), /Corrections to look at again/);
});

test("3. a disqualification is read only where the sentence says this fight ended so", async () => {
  const { dqNear } = await import("../lib/stoppage-check");
  assert.equal(dqNear("Referee Arthur Mercante Jr. warned Norris after the round that he would be disqualified should he commit a foul like that again.", "Leonard"), null);
  assert.equal(dqNear("Velázquez later on fought Pacquiao's brother, Bobby, and won via disqualification.", "Pacquiao"), null);
  assert.equal(dqNear("Hopkins later decided to seek a change from a no-contest to a disqualification of Dawson.", "Dawson"), null);
  assert.equal(dqNear("Jones initially thought he had won, but referee Tony Perez disqualified Jones for the illegal blows and Griffin was awarded the victory.", "Griffin"), null);
  assert.equal(dqNear("Holyfield won by disqualification after Tyson bit both of his ears in the third round.", "Tyson")?.method, "DQ");
});

test("4. judges' scores: not the press's, not an undercard's, and a sentence naming one of the two", async () => {
  const { scoresIn, readScores } = await import("../lib/watch/fight-scores");
  const { forgetFightIndex } = await import("../lib/rtd-check");
  assert.equal(scoresIn("Sports: 114–113, Ward. Harold Lederman, HBO Sports: 116–111, Kovalev. Thomas Hauser, The Sweet Science: 115–113, Kovalev.", 12, "UD"), null);
  const db = new DatabaseSync(":memory:");
  db.exec(schema + `INSERT INTO boxers VALUES (1, 'Anthony Joshua', 'Anthony_Joshua', 'J'), (2, 'Joseph Parker', 'Joseph_Parker', 'P'), (3, 'Jaime Munguia', NULL, 'M'), (4, 'Liam Smith', NULL, 'S');
    INSERT INTO events VALUES (1, 'e1', '2018-03-31', 'a', NULL, 'Cardiff', 'Wales'), (2, 'e2', '2018-07-21', 'b', NULL, 'Corpus Christi', 'United States');
    INSERT INTO bouts VALUES (1, 'a', 1, 1, 2, 1, 'UD', 12, 12, NULL, NULL, NULL), (2, 'b', 2, 3, 4, 3, 'UD', 12, 12, NULL, NULL, NULL);`);
  const dir = path.join(tmp, "s"); fs.mkdirSync(dir);
  page(dir, "Anthony Joshua vs. Joseph Parker", box({ "fight date": "March 31, 2018", fighter1: "[[Anthony Joshua]]", fighter2: "[[Joseph Parker]]" }) + "In 2018 on the undercard, the three judges scored the fight 120–108, 120–108 and 116–112 in favour of Burnett.\n\nThe judges scorecards read 119–107, 116–110 and 118–108.");
  page(dir, "Jaime Munguia vs. Liam Smith", box({ "fight date": "July 21, 2018", fighter1: "[[Jaime Munguía]]", fighter2: "[[Liam Smith]]" }) + "In 2018 Munguía cruised to a unanimous decision, with scores of 119–108, 117–110 and 116–111.");
  forgetFightIndex(dir);
  const r = readScores(db, dir);
  assert.deepEqual(r.missing.map((f) => [f.boutId, f.says]), [[2, "119-108, 117-110, 116-111"]], "Burnett's cards and the nameless sentence are not Joshua v Parker's; Munguía is Munguia");
  assert.doesNotMatch(src("scripts/rtd-check.ts"), /set: \{ scores: f\.says \}/, "the scores that differ carry no correction");
  assert.match(src("components/RetirementCheck.tsx"), /key !== "scores" && part\.differ\.every/);
});

test("5. the same place under another name: Winchester, Paradise and Las Vegas; New York City and New York; the venue", async () => {
  const { samePlace } = await import("../lib/stoppage-check");
  assert.equal(samePlace("Winchester", "Las Vegas Convention Center", "Las Vegas Convention Center, Las Vegas, Nevada"), true);
  assert.equal(samePlace("Paradise", null, "Caesar's Palace Hotel, Las Vegas, Nevada"), true);
  assert.equal(samePlace("New York City", "Madison Square Garden", "Madison Square Garden, New York, New York, United States"), true);
  assert.equal(samePlace("Bronx, New York City, New York", "Yankee Stadium", "Yankee Stadium, New York City, New York, United States"), true);
  assert.equal(samePlace("Var", "Saint-Tropez", "Parking du Nouveau Port, Saint-Tropez, France"), true, "the venue named");
  assert.equal(samePlace("Birmingham", "LG Arena", "LG Arena, Solihull, West Midlands"), false, "the box's venue says nothing of the city");
  assert.equal(samePlace("Greenwich", "O2 Arena", "The O2 Arena, London, England"), true, "a London district");
  assert.equal(samePlace("Nuremberg", null, "Arena Nürnberger Versicherung, Nürnberg, Bavaria, Germany"), true);
  assert.equal(samePlace("Kreuzburg", "O2 World Arena", "O2 World, Kreuzberg, Germany"), true, "round 260: a spelling one letter off is the same place");
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Round 268: a corner retirement names the fighter who lost (the Klitschko v Charr fix); fights proposed from their own article when its words give the
 * distance (1); corner retirements backed by record tables and other languages (2); the site right for a whole venue (3); KO or TKO wording apart (4); the
 * belt's division checked before a title is ticked (5).
 */
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r268-"));
const TABLE = (rows: string) => `Intro.\n\n==Professional boxing record==\n{|class="wikitable" style="text-align:center"\n|-\n!{{abbr|No.|Number}}\n!Result\n!Record\n!Opponent\n!Type\n!Round, time\n!Date\n!Location\n!Notes\n${rows}\n|}\n\n==References==\n`;
const ROW = (n: number, res: string, opp: string, type: string, round: string, date: string) => `|-\n|${n}\n|${res}\n|1–0\n|align=left|${opp}\n|${type}\n|{{small|${round}}}\n|{{small|${date}}}\n|align=left|{{small|[[Arena]], Town}}\n|`;
const schema = `CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT, external_id TEXT);
  CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT, name TEXT);
  CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, winner_id INTEGER, method TEXT, end_round INTEGER, rounds INTEGER, status TEXT);`;

test("the fix: a corner retirement must name the fighter who lost; a sentence about the winner's other fight is not read", async () => {
  const { checkStoppages } = await import("../lib/stoppage-check");
  const db = new DatabaseSync(":memory:");
  db.exec(`${schema}
    INSERT INTO boxers VALUES (1, 'Vitali Klitschko', NULL, 'K'), (2, 'Manuel Charr', NULL, 'C'), (3, 'Floyd Mayweather', NULL, 'M'), (4, 'Arturo Gatti', 'Arturo Gatti', 'G');
    INSERT INTO events VALUES (1, '2012-09-08', 'Moscow'), (2, '2005-06-25', 'Atlantic City');
    INSERT INTO bouts VALUES (47256, 'a', 1, 1, 2, 1, 'TKO', 4, 12, NULL), (563, 'b', 2, 3, 4, 3, 'KO', 6, 12, NULL);`);
  const cache = path.join(tmp, "c0"); fs.mkdirSync(cache);
  fs.writeFileSync(path.join(cache, "Vitali_Klitschko_vs._Manuel_Charr.json"), JSON.stringify({ wikitext: "Vitali Klitschko fought Manuel Charr on September 8, 2012. In 2000, after the ninth round, Klitschko notified his corner that he had a shoulder pain and threw in the towel, awarding Byrd the win by RTD. Klitschko won when the fight was stopped on a cut in round four." }));
  fs.writeFileSync(path.join(cache, "Arturo_Gatti.json"), JSON.stringify({ wikitext: "On June 25, 2005, Gatti lost to Mayweather when his trainer and cornerman Buddy McGirt stopped the fight following the sixth round." }));
  const r = checkStoppages(db, cache);
  assert.deepEqual(r.differ.filter((d) => d.says === "RTD").map((d) => d.boutId), [563], "Charr is not named in the Byrd sentence: not read; Gatti's own article still is");
  assert.match(src("lib/stoppage-check.ts"), /loser \? s\.includes\(surname\(loser\)\) \|\| \(!src\.any && src\.title === loserTitle\)/);
});

test("1. the distance from the article's own words: the box's full-distance decision, or one 'scheduled for' / 'N-round bout' number", async () => {
  const { scheduledFromText, boxDivision, FIGHT_ARTICLE_ONLY } = await import("../lib/watch/fight-articles");
  assert.equal(scheduledFromText("'''Bradley''' wins via 12-round '''[[split decision]]''' (113–115)", ""), 12);
  assert.equal(scheduledFromText("Holyfield wins via 8-round technical split decision", "Holyfield won in the 8th round."), null, "a technical decision ended early: no distance");
  assert.equal(scheduledFromText("Tszyu wins via 3rd-round TKO", "The bout was scheduled for twelve rounds."), 12);
  assert.equal(scheduledFromText("Lewis wins", "McCall stopped Lewis in the second round of a 12-round title fight."), 12);
  assert.equal(scheduledFromText("Cotto wins via 5th-round RTD", "Gómez retired after five rounds."), null, "words saying when it ended are not the distance");
  assert.equal(scheduledFromText("x", "a 10-round bout on the undercard; the 12-round title fight"), null, "two distances: none");
  const box = (t: string, w1: string, w2: string) => `{{Infobox boxing match\n| titles = ${t}\n| weight1 = ${w1}\n| weight2 = ${w2}\n}}`;
  assert.deepEqual(boxDivision(box("[[World Boxing Association|WBA]] Heavyweight Championship", "319 lb", "228+1/4 lb")), { division: "Heavyweight", from: "the article's box (titles)" });
  assert.equal(boxDivision(box("", "170 lb", "169+1/2 lb"))?.division, "Light Heavyweight");
  assert.equal(boxDivision(box("", "147 lb", "154 lb")), null, "two divisions' bands: not settled");
  const s = src("lib/watch/fight-articles.ts");
  assert.match(s, /json_extract\(evidence_json, '\$\.corroboration'\) IN \(\?, \?\)"\)\.all\(HISTORY_SOURCE_ID, \.\.\.OWN\)/, "its own waiting proposals, either kind, are read again");
  assert.match(FIGHT_ARTICLE_ONLY, /own article only/);
});

test("2. a corner retirement read in the words shows the fighters' record tables, and is asked of other languages as a round", async () => {
  const { checkStoppages } = await import("../lib/stoppage-check");
  const db = new DatabaseSync(":memory:");
  db.exec(`${schema}
    INSERT INTO boxers VALUES (1, 'Floyd Mayweather', 'Floyd Mayweather Jr.', 'M'), (2, 'Arturo Gatti', 'Arturo Gatti', 'G');
    INSERT INTO events VALUES (1, '2005-06-25', 'Atlantic City');
    INSERT INTO bouts VALUES (563, 'a', 1, 1, 2, 1, 'KO', 6, 12, NULL);`);
  const cache = path.join(tmp, "c2"); fs.mkdirSync(cache);
  fs.writeFileSync(path.join(cache, "Arturo_Gatti.json"), JSON.stringify({ wikitext: "On June 25, 2005, Gatti lost to Mayweather when his trainer and cornerman Buddy McGirt stopped the fight following the sixth round." }));
  fs.writeFileSync(path.join(cache, "Floyd_Mayweather_Jr_.json"), JSON.stringify({ wikitext: TABLE(ROW(36, "{{yes2|Win}}", "[[Arturo Gatti]]", "RTD", "6 (12), 3:00", "Jun 25, 2005")) }));
  const r = checkStoppages(db, cache);
  const f = r.differ.find((d) => d.boutId === 563)!;
  assert.deepEqual([f.says, f.round], ["RTD", 6]);
  assert.deepEqual(f.records, [{ article: "Floyd_Mayweather_Jr.", says: "RTD 6", agrees: true }]);
  const s = src("scripts/rtd-check.ts");
  assert.match(s, /cornerRows\.map\(\(f\) => \(\{ article: f\.article, kind: "rtd" as const, says: f\.round!/);
  assert.ok(s.indexOf("...cornerRows.map((f) => ({ f, kind: `RTD ${f.round}`") > 0, "the votes land on the same rows, in the same order");
  assert.match(src("components/RetirementCheck.tsx"), /t\("\{article\}'s record table: \{says\}"/);
});

test("3. the site is right for a whole venue: one decision leaves out every card held so where the box says the same", async () => {
  const { venueKey, venueSays, SITE_RIGHT_QUESTIONS } = await import("../lib/site-right");
  assert.ok((SITE_RIGHT_QUESTIONS as readonly string[]).includes("place-venue"));
  const held = "AT & T Stadium, Dallas, United States", says = "AT&T Stadium, Arlington, United States";
  assert.equal(venueKey(held, says), venueKey(` ${held}`, says.toUpperCase()));
  assert.notEqual(venueKey(held, says), venueKey(held, "AT&T Stadium, Dallas, United States"), "the box says something else: listed again");
  assert.equal(venueSays(held, says), `${held} → ${says}`);
  const s = src("scripts/rtd-check.ts");
  assert.match(s, /f\.placeKind === "town" && keptVenues\.has\(venueKey\(f\.held, f\.says\)\)/, "only rows where only the town differs");
  const c = src("components/RetirementCheck.tsx");
  assert.match(c, /question: "place-venue", says: venueSays\(f\.held, f\.says\)/);
  assert.match(c, /t\("Right for every card at this venue"\)/);
});

test("4. KO against TKO only is listed apart from rows where more differs", async () => {
  const { isWordingOnly } = await import("../components/RetirementCheck");
  assert.equal(isWordingOnly({ held: "KO", says: "TKO" }), true);
  assert.equal(isWordingOnly({ held: "TKO", says: "KO" }), true);
  assert.equal(isWordingOnly({ held: "KO", says: "RTD" }), false, "a corner retirement: more than the wording");
  assert.equal(isWordingOnly({ held: "TKO", says: "DQ" }), false);
  assert.match(src("components/RetirementCheck.tsx"), /const wording = key === "stop" \? differ\.filter\(\(f\) => isWordingOnly\(f\)\)/);
});

test("5. the belt's division against the fight's: a title of another division is shown and not ticked for you", async () => {
  const { noteDivision } = await import("../lib/watch/fights");
  const nd = (q: string) => noteDivision({ quote: q } as Parameters<typeof noteDivision>[0]);
  assert.equal(nd("WBC, WBO and The Ring lightweight titles"), "Lightweight");
  assert.equal(nd("WBA Heavyweight Championship"), "Heavyweight");
  assert.equal(nd("The Ring, WBA, WBC"), null, "no division named: nothing to check");
  const s = src("lib/stoppage-check.ts");
  assert.match(s, /division = named && named !== "none" \? \{ box: named, fight: b\.wc, match: !b\.wc \|\| b\.wc === named \}/);
  assert.match(src("components/RetirementCheck.tsx"), /f\.division\?\.match !== false && !done/);
});

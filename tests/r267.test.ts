import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Round 267: Ring-only titles listed apart (1); a place where only the town differs, and the site's place broken (2); place rows keep their filled-in
 * correction (3); other Wikipedias split among themselves (4); the local caches outside the worktrees (5); a corner retirement told in the words (6).
 */
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r267-"));

test("1. the site holding no title where the box names only The Ring is its own kind, listed apart and left out of the ticks for the shown", async () => {
  const { titleKind, TITLE_KINDS } = await import("../components/RetirementCheck");
  assert.equal(titleKind("—", "The Ring"), "ring");
  assert.equal(titleKind("—", "The Ring, WBA"), "none", "another body named too: a gap worth filling");
  assert.equal(titleKind("—"), "none", "round 261's callers unchanged");
  assert.equal(titleKind("WBA", "The Ring"), "other");
  assert.equal(TITLE_KINDS.at(-1), "ring", "listed last");
  const c = src("components/RetirementCheck.tsx");
  assert.match(c, /!apart\(f\) && !done/, "not in the ticks for the shown");
  assert.match(c, /t\("Only The Ring, where the site holds no title \(\{n\}\)"/);
  const s = src("scripts/rtd-check.ts");
  assert.match(s, /of them only The Ring, where the site holds no title/);
  assert.ok(s.indexOf("titleDiffer.filter((f) => !ringOnly(f))") > 0, "the real differences printed first");
});

test("2. a place row: the same venue under another town, or the site's own place broken", async () => {
  const { placeKind, samePlace } = await import("../lib/stoppage-check");
  assert.equal(placeKind("AT & T Stadium", "Dallas", "AT&T Stadium"), "town");
  assert.equal(placeKind("Dignity Health Sports Park", "Los Angeles", "Dignity Health Sports Park"), "town");
  assert.equal(placeKind("LG Arena", "Birmingham", "LG Arena"), "town");
  assert.equal(placeKind("The Bubble", "The Bubble", "MGM Grand Conference Center"), "broken", "the city repeats the venue");
  assert.equal(placeKind("Mandalay Bay Hotel & Casino", "Mandalay Bay Resort & Casino", "Mandalay Bay Events Center"), "broken", "the city is a building");
  assert.equal(placeKind("Zenith de Paris la Villette", "Paris XIX", "Accor Arena"), undefined, "another venue: a real difference");
  assert.equal(placeKind("Nassau Coliseum", "Garden City", "x"), undefined, "Garden City is a town");
  assert.equal(placeKind("x", "Rockville Centre", "y"), undefined);
  assert.equal(samePlace("Dallas", "AT & T Stadium", "AT&T Stadium, Arlington, Texas"), false, "still listed: the card and the box differ");
  const { placeOrder } = await import("../components/RetirementCheck");
  assert.deepEqual([{ placeKind: "town" }, {}, { placeKind: "broken" }].sort((a, b) => placeOrder(a) - placeOrder(b)).map((f) => f.placeKind ?? "-"), ["broken", "-", "town"]);
  assert.match(src("lib/stoppage-check.ts"), /const k = placeKind\(b\.venue, b\.city, p\.venue\)/);
  assert.match(src("components/RetirementCheck.tsx"), /t\("The site's place looks broken"\)/);
});

test("3. a place row still opens the correction form filled in with the box's venue, town and country", async () => {
  const { listLink } = await import("../components/RetirementCheck");
  const f = { boutId: 5592, date: "2022-04-17", red: "Errol Spence Jr.", blue: "Yordenis Ugás", held: "AT & T Stadium, Dallas, United States", says: "AT&T Stadium, Arlington, United States", sentence: "location: AT&T Stadium, Arlington, Texas, U.S.", article: "Errol_Spence_Jr._vs._Yordenis_Ug%C3%A1s", url: "https://en.wikipedia.org/wiki/x", origin: "box" as const, set: { venue: "AT&T Stadium", city: "Arlington", country: "United States" }, placeKind: "town" as const };
  const u = new URL(listLink(f), "https://ringsidedb.app");
  assert.equal(u.pathname, "/bouts/5592");
  assert.deepEqual([u.searchParams.get("correct"), u.searchParams.get("venue"), u.searchParams.get("city"), u.searchParams.get("country")], ["1", "AT&T Stadium", "Arlington", "United States"]);
  assert.equal(u.hash, "#correct");
});

test("4. other Wikipedias giving different answers among themselves count neither way", async () => {
  const { splitVotes, countedAgreeing, heldBacked } = await import("../lib/other-wikis");
  const v = (lang: string, says: string | null, agrees = false) => ({ lang, title: "x", url: "u", says, agrees, from: "opening" as const }) as Parameters<typeof splitVotes>[0] extends (infer A)[] | undefined ? A : never;
  const aliForeman = [v("de", "WBA"), v("es", "The Ring"), v("fr", "WBA, WBC"), v("it", "WBA, WBC")];
  assert.equal(splitVotes(aliForeman), true);
  assert.equal(heldBacked(aliForeman, "WBA, WBC"), 0, "two give the held value, but the others differ");
  const frazier = [v("de", "WBA, WBC", true), v("fr", "WBA, WBC"), v("it", "WBA, WBC", true)];
  assert.equal(splitVotes(frazier), true, "agreeing with the English is one answer, the French another");
  assert.equal(countedAgreeing(frazier), 0);
  const klitschko = [v("de", "KO"), v("fr", "KO"), v("it", "KO"), v("pt", "KO")];
  assert.equal(splitVotes(klitschko), false);
  assert.equal(heldBacked(klitschko, "KO"), 4, "round 264's rule unchanged");
  assert.equal(countedAgreeing([v("es", "TKO", true), v("it", "TKO", true)]), 2);
  assert.equal(splitVotes([v("es", null), v("it", "TKO", true)]), false, "a page giving nothing is no answer");
  assert.match(src("scripts/rtd-check.ts"), /the other Wikipedias are split \(counted neither way\)/);
  assert.match(src("components/RetirementCheck.tsx"), /t\("The other Wikipedias are split: counted neither way"\)/);
});

test("5. the local caches live outside the worktrees, linked in (documented)", () => {
  const plan = src("PLAN.md");
  assert.match(plan, /~\/ringside-real\/caches\/wikipedia-cache/);
  assert.match(plan, /ln -s/);
});

test("6. a corner retirement told in the words is read as RTD with the round just finished, not as the stoppage the sentence also names", async () => {
  const { cornerRetirement, checkStoppages } = await import("../lib/stoppage-check");
  const gatti = "After losing all six rounds on the scorecards, Gatti's trainer and cornerman Buddy McGirt stopped the fight following the sixth round, giving Mayweather an automatic technical knockout victory.";
  assert.equal(cornerRetirement(gatti), 6);
  assert.equal(cornerRetirement("The referee stopped the fight following the sixth round after a cut."), null, "no corner: a stoppage between rounds by the referee or doctor");
  assert.equal(cornerRetirement("Smith's corner threw in the towel at the end of the 8th round."), 8);
  const { finishedRound } = await import("../lib/rtd-check");
  assert.equal(finishedRound("His corner pulled him out after the ninth round.")?.round, 9);
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT, external_id TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT, name TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, winner_id INTEGER, method TEXT, end_round INTEGER, rounds INTEGER, status TEXT);
    INSERT INTO boxers VALUES (1, 'Floyd Mayweather', NULL, 'M'), (2, 'Arturo Gatti', 'Arturo Gatti', 'G');
    INSERT INTO events VALUES (1, '2005-06-25', 'Atlantic City');
    INSERT INTO bouts VALUES (563, 'a', 1, 1, 2, 1, 'KO', 6, 12, NULL);`);
  const cache = path.join(tmp, "c6"); fs.mkdirSync(cache);
  fs.writeFileSync(path.join(cache, "Arturo_Gatti.json"), JSON.stringify({ wikitext: "On June 25, 2005, Gatti lost to Mayweather when his trainer and cornerman Buddy McGirt stopped the fight following the sixth round, an automatic technical knockout. He returned in 2006." }));
  const r = checkStoppages(db, cache);
  assert.deepEqual(r.differ.map((d) => [d.boutId, d.held, d.says, d.round]), [[563, "KO", "RTD", 6]]);
  const { stopCorrectLink, bulkBody } = await import("../components/RetirementCheck");
  const u = new URL(stopCorrectLink(r.differ[0]), "https://ringsidedb.app");
  assert.deepEqual([u.searchParams.get("method"), u.searchParams.get("endRound")], ["RTD", "6"]);
  assert.deepEqual([bulkBody(r.differ[0], "method").method, bulkBody(r.differ[0], "method").endRound], ["RTD", 6]);
  assert.match(src("scripts/rtd-check.ts"), /\.filter\(\(f\) => f\.says !== "RTD"\)/, "not asked of other languages as a method");
});

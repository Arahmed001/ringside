import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Round 260: the KO or TKO rows a summary box gives ticked together (1); held judges' cards likely wrong, first and correctable (2); one place by another
 * name (3); the referees from a summary box approved as a group (4); the fetch order and a larger run (5).
 */
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

test("1. the KO or TKO and disqualification rows a summary box gives are ticked together; the box section and prose rows are not", () => {
  const c = src("components/RetirementCheck.tsx");
  assert.match(c, /const boxKeys = key === "box" \? \[\] : differ\.filter\(\(f\) => f\.origin === "box"/);
  assert.match(c, /t\("Tick the \{n\} a summary box gives"/);
  assert.match(c, /new Set\(\[\.\.\.cur, \.\.\.boxKeys\]\)/);
});

test("2. held cards likely wrong: they give another result, or the article's are much wider; the rest stay listed only", async () => {
  const { heldLikelyWrong } = await import("../lib/watch/fight-scores");
  assert.equal(heldLikelyWrong(["112-114", "113-114", "112-114"], ["107-120", "110-119", "111-117"], "UD"), "the article's cards are much wider than the held ones", "Camacho v Chávez 1992");
  assert.equal(heldLikelyWrong(["115-113", "113-115", "115-113"], ["116-112", "115-113", "115-113"], "UD"), "the held cards do not give this result", "a unanimous decision held with a card the other way");
  assert.equal(heldLikelyWrong(["115-113", "115-113", "115-113"], ["116-112", "115-113", "115-113"], "UD"), null, "Mosley v De La Hoya: held right");
  assert.equal(heldLikelyWrong(["116-111", "119-108", "119-110"], ["119-108", "117-110", "116-111"], "UD"), null, "Munguía v Smith");
  assert.equal(heldLikelyWrong(["114-114", "115-113", "116-112"], ["116-112", "115-114", "114-114"], "MD"), null, "a majority decision");
  assert.equal(heldLikelyWrong(["110-118", "111-117", "112-116"], ["118-110", "117-111", "116-112"], "UD"), null, "the other way round is the same cards");
  assert.equal(heldLikelyWrong(["115-113", "115-113"], ["120-108", "120-108", "119-109"], "UD"), null, "not three cards: no word");
  assert.match(src("lib/watch/fight-scores.ts"), /likely: why, set: \{ scores: scores\.join\(", "\) \}/);
  assert.match(src("scripts/rtd-check.ts"), /THE SITE'S CARDS LOOK WRONG/); // round 269 (option 5): whose cards
  const c = src("components/RetirementCheck.tsx");
  assert.match(c, /listRows\("scores", settable\(data\.stoppage\?\.scores\?\.differ\)\)/, "a likely-wrong row can be ticked and corrected");
  assert.match(c, /t\("Held cards likely wrong \(\{n\}\)"/);
});

test("3. one place by another name: a township, a hamlet, a spelling one letter off, a line break; the state alone is not enough", async () => {
  const { samePlace } = await import("../lib/stoppage-check");
  assert.equal(samePlace("Richfield, Ohio", "Coliseum", "Richfield Coliseum, Richfield Township, Ohio"), true);
  assert.equal(samePlace("Kreuzburg", "O2 World Arena", "O2 World, Kreuzberg, Germany"), true, "one letter off");
  assert.equal(samePlace("Hempstead, New York", null, "Nassau Coliseum, Uniondale, United States"), true);
  assert.equal(samePlace("Mashantucket, Connecticut", null, "Foxwoods Resort Casino, Ledyard, United States"), true);
  assert.equal(samePlace("Cubao, Quezon City, Metro Manila", null, "Araneta Coliseum, Quezon City, Philippines"), true, "a part of the held city");
  assert.equal(samePlace("Hempstead, New York", null, "Buffalo Memorial Auditorium, Buffalo, New York"), false, "the state alone");
  assert.equal(samePlace("Dallas", null, "AT&T Stadium, Arlington, United States"), false, "a real difference stays listed");
  assert.equal(samePlace("Boston", null, "TD Garden, Brighton, England"), false);
  assert.equal(samePlace("Houston", null, "Toyota Center, Hudson, United States"), false, "short names are not spelled loosely");
  const { boxField } = await import("../lib/fight-infobox");
  assert.equal(boxField("{{Infobox boxing match\n| location = [[Mechanics' Pavilion]]<br>[[San Francisco]], California US\n}}", "location"), "Mechanics' Pavilion, San Francisco, California US");
});

test("4. referees from a summary box are a group of their own, apart from those read in a sentence", async () => {
  const { groupOf } = await import("../lib/watch/group-key");
  assert.equal(groupOf("referee_added", "referee|1", { quote: "referee: Mark Nelson" }), "referee.box");
  assert.equal(groupOf("referee_added", "referee|2", JSON.stringify({ quote: "Referee Joe Cortez stopped it in the fifth." })), "referee.prose");
  assert.equal(groupOf("referee_added", "referee|3", null), "referee.prose");
  const g = src("components/UpdateGroups.tsx");
  assert.match(g, /field === "referee\.box" \?/);
  assert.match(g, /field === "referee\.prose" \?/);
});

test("5. the fetch order: title fights with a question, decisions without cards, stoppages, fights with no referee; at most 2,000 a run", async () => {
  const { fightArticlesToFetch, FETCH_CAP, forgetFightIndex } = await import("../lib/rtd-check");
  assert.equal(FETCH_CAP, 2000);
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INTEGER, red_id INTEGER, blue_id INTEGER, method TEXT, end_round INTEGER, rounds INTEGER, status TEXT, title TEXT, vendor_scores TEXT);
    CREATE TABLE officials (bout_id INTEGER, role TEXT, person_id INTEGER, seat INTEGER);
    INSERT INTO boxers VALUES (1, 'Al Able', 'Al_Able'), (2, 'Bo Baker', 'Bo_Baker'), (3, 'Cy Cole', 'Cy_Cole'), (4, 'Di Dunn', 'Di_Dunn'), (5, 'Ed Eade', 'Ed_Eade'), (6, 'Fi Ford', 'Fi_Ford'), (7, 'Gus Gale', 'Gus_Gale'), (8, 'Hal Hart', 'Hal_Hart'), (9, 'Ike Ives', 'Ike_Ives'), (10, 'Jo Jade', 'Jo_Jade');
    INSERT INTO events VALUES (1, '2010-01-01');
    INSERT INTO bouts VALUES (1, 1, 1, 2, 'UD', 12, 12, NULL, NULL, '["115-113"]'), (2, 1, 3, 4, 'KO', 3, 12, NULL, NULL, NULL), (3, 1, 5, 6, 'UD', 12, 12, NULL, NULL, NULL),
      (4, 1, 7, 8, 'TKO', 5, 12, NULL, 'WBC', NULL), (5, 1, 9, 10, 'UD', 12, 12, NULL, NULL, '["116-112"]');
    INSERT INTO officials VALUES (5, 'referee', 1, NULL);`);
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "r260-"));
  forgetFightIndex(dir);
  const order = fightArticlesToFetch(db, dir, new Set(), 100).map((t) => t.replace(/_/g, " "));
  const first = (a: string) => order.findIndex((t) => t.includes(a));
  assert.ok(first("Gus Gale") < first("Ed Eade"), "a title fight with a question before a decision without cards");
  assert.ok(first("Ed Eade") < first("Cy Cole"), "a decision without cards before a stoppage");
  assert.ok(first("Cy Cole") < first("Al Able"), "a stoppage before a fight with no referee");
  assert.ok(first("Al Able") < first("Ike Ives"), "a fight with no referee before one that has its referee");
  assert.match(src("scripts/rtd-check.ts"), /if \(max > FETCH_CAP\)/);
  fs.rmSync(dir, { recursive: true, force: true });
});

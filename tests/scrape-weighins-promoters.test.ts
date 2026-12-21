import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { claimsFromPage, notOfficial, pageDate, parseWeighLines, readStone, titleDate, weekdayDates } from "../lib/scrape/weighins";
import { numberStated, WEIGHT_TOLERANCE } from "../lib/research/text";
import { SITES, WEIGH_IN_URL } from "../lib/scrape/sites";

// round 230: the promoters' own weigh-in pages (Matchroom, Queensberry, Top Rank)

test("round 230: weights after the names with no brackets, in pounds or in stones", () => {
  const lines = parseWeighLines([
    "• Artur Beterbiev 175 lbs. vs. Dmitry Bivol 174.1 lbs",
    "• Joseph Parker 267  lbs vs. Martin Bakole",
    "SOULEYMANE CISSOKHO 156.8 lbs v WLADIMIR HERNANDEZ 162 lbs",
    "MARK HEFFRON 11st 12lbs 4oz V LEWIS TAYLOR 11st",
    "Raza Hamza 9st 14oz vs Johnson Tellez 8st 13lbs 12oz",
    "Ryan Hatton 12st 8lbs 5oz vs Przemyslaw Binienda (weigh-in on the day)",
    "12 X 3 Minute Rounds at 9st 9lbs (135lbs)",
    "The show begins at 6.30pm with Anthony Joshua (16st 12lbs) facing Matt Legg (16st 3lbs 9oz)",
  ].join("\n"));
  const got = lines.map((l) => [l.a.name, l.a.lb, l.b.name, l.b.lb]);
  assert.deepEqual(got, [
    ["Artur Beterbiev", 175, "Dmitry Bivol", 174.1],
    ["Joseph Parker", 267, "Martin Bakole", null],
    ["SOULEYMANE CISSOKHO", 156.8, "WLADIMIR HERNANDEZ", 162],
    ["MARK HEFFRON", 166.25, "LEWIS TAYLOR", 154],
    ["Raza Hamza", 126.875, "Johnson Tellez", 125.75],
    ["Ryan Hatton", 176.3125, "Przemyslaw Binienda", null],
  ], "a rounds line and prose are not weigh-in lines");
  assert.equal(readStone("10st 13.5lbs"), 153.5);
  assert.equal(readStone("9st 14lbs"), null, "14 lb is a stone: not a weight as written");
  assert.equal(readStone("146 lbs"), null);
});

test("round 230: the check reads a weight in stones as its pounds", () => {
  assert.ok(numberStated(166.25, "MARK HEFFRON 11st 12lbs 4oz V LEWIS TAYLOR 11st", WEIGHT_TOLERANCE));
  assert.ok(numberStated(154, "MARK HEFFRON 11st 12lbs 4oz V LEWIS TAYLOR 11st", WEIGHT_TOLERANCE));
  assert.ok(numberStated(126.875, "Raza Hamza 9st 14oz vs Johnson Tellez", WEIGHT_TOLERANCE));
  assert.ok(!numberStated(167, "MARK HEFFRON 11st 12lbs 4oz", WEIGHT_TOLERANCE));
});

test("round 230: a date with a weekday and no year means the years that day fell on that weekday", () => {
  assert.deepEqual(weekdayDates("Friday, February 21\nWeigh-In Results", "2026-12-21"), ["2014-02-21", "2020-02-21", "2025-02-21"]);
  assert.deepEqual(weekdayDates("Saturday, March 7, 2020", "2026-12-21"), [], "a date with its year is not this");
  assert.deepEqual(weekdayDates("Monday, February 30", "2026-12-21"), []);
  assert.deepEqual(weekdayDates("no date here", "2026-12-21"), []);
});

function db() {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INT, red_id INT, blue_id INT, status TEXT);
    INSERT INTO boxers VALUES (1,'Artur Beterbiev'),(2,'Dmitry Bivol'),(3,'Shakur Stevenson'),(4,'Josh Padley'),(5,'Liam Smith'),(6,'Liam Williams'),(7,'Mark Heffron'),(8,'Lewis Taylor');
    INSERT INTO events VALUES (1,'2024-10-12'),(2,'2025-02-22'),(3,'2019-04-13'),(4,'2017-11-11');
    INSERT INTO bouts VALUES (1,1,1,2,NULL),(2,2,1,2,NULL),(3,2,3,4,NULL),(4,3,5,6,NULL),(5,4,5,6,NULL),(6,4,7,8,NULL);`);
  return d;
}

test("round 230: Top Rank's page, dated only 'Friday, February 21', is dated by its bouts: the 2025 rematch, not the 2024 fight", () => {
  const text = "Friday, February 21\nWeigh-In Results: Artur Beterbiev vs. Dmitry Bivol II\n• Artur Beterbiev 175 lbs. vs. Dmitry Bivol 174.1 lbs\n• Shakur Stevenson 134.1 lbs vs. Josh Padley 134 lbs";
  const r = claimsFromPage(db(), { url: "https://www.toprank.com/news/weigh-in-results-artur-beterbiev-vs-dmitry-bivol-ii", html: "<html><head><meta property=\"og:title\" content=\"Weigh-In Results\"></head></html>", text, site: "Top Rank", accessedAt: "2026-12-21" });
  assert.equal(r.claims.length, 4);
  assert.ok(r.claims.every((c) => c.event!.date === "2025-02-22"));
  assert.match(r.claims[0].note!, /dated 2025-02-21 by its bouts and the page's weekday date/);
});

test("round 230: a Queensberry page's own date is ignored; its card is the date most of its bouts share, and a lone rematch dates nothing", () => {
  const html = `<html><head><meta property="article:published_time" content="2024-10-22T10:00:00Z"><meta property="og:title" content="Smith V Williams 2 Weights And Running Order"></head></html>`;
  const page = { url: "https://queensberry.co.uk/blogs/queensberry-promotions-blog/smith-v-williams-2-weights-and-running-order", html, site: "Queensberry", accessedAt: "2026-12-21", undated: true };
  const both = claimsFromPage(db(), { ...page, text: "MARK HEFFRON 11st 12lbs 4oz V LEWIS TAYLOR 11st\nLIAM SMITH 11st V LIAM WILLIAMS 10st 13.5lbs" });
  assert.deepEqual(both.claims.map((c) => [c.fighter, c.event!.date, c.values.officialLb]), [["Mark Heffron", "2017-11-11", 166.25], ["Lewis Taylor", "2017-11-11", 154], ["Liam Smith", "2017-11-11", 154], ["Liam Williams", "2017-11-11", 153.5]],
    "Smith and Williams met twice; Heffron's bout says which");
  assert.match(both.claims[0].note!, /card dated 2017-11-11 by its bouts/);
  const alone = claimsFromPage(db(), { ...page, text: "LIAM SMITH 11st V LIAM WILLIAMS 10st 13.5lbs" });
  assert.equal(alone.claims.length, 0);
  assert.match(alone.skipped ?? "", /no single card date/);
  assert.equal(pageDate(db(), parseWeighLines("MARK HEFFRON 11st 12lbs 4oz V LEWIS TAYLOR 11st"), null), "2017-11-11");
});

test("round 230: the promoters are read, and their weigh-in addresses are recognised", () => {
  assert.ok(SITES.matchroom && SITES.queensberry?.undated && SITES.toprank?.flat);
  assert.ok(SITES.goldenboy?.sheets, "round 231: Golden Boy is read from its PDF bout sheets, not its pictures");
  for (const p of ["/news/joshua-vs-ruiz-jr-weights-and-running-order/", "/blogs/queensberry-promotions-blog/manchester-velodrome-official-weights", "/news/weigh-in-results-abdullah-mason-vs-albert-bell"]) assert.ok(WEIGH_IN_URL.test(p), p);
});

test("round 230: Queensberry's one boxer to a line with V between, and the pounds again in brackets", () => {
  const lines = parseWeighLines(["4 X 3 Minute Rounds International Super-Bantamweight Contest", "JAKE PETTITT - 9st 9oz", "V", "ELVIS GUILLEN", "Fight # 3",
    "MICKEY BURKE JNR -10st 7lbs 4oz", "V", "MICHAEL WILLIAMS - 10st 5lbs 6oz", "FRANK BUGLIONI 12st (168lb) vs. LEE MARKHAM 11st 13lb 5oz (167lbs)"].join("\n"));
  assert.deepEqual(lines.map((l) => [l.line, l.a.lb, l.b.lb]), [
    ["JAKE PETTITT - 9st 9oz V ELVIS GUILLEN", 126.5625, null],
    ["MICKEY BURKE JNR -10st 7lbs 4oz V MICHAEL WILLIAMS - 10st 5lbs 6oz", 147.25, 145.375],
    ["FRANK BUGLIONI 12st (168lb) vs. LEE MARKHAM 11st 13lb 5oz (167lbs)", 168, 167.3125],
  ]);
});

test("round 230: 'official weigh-in results and fight night running order' is the official weigh-in; fight-night weights still are not", () => {
  assert.equal(notOfficial("WOOD-WARRINGTON II OFFICIAL WEIGH-IN RESULTS AND FIGHT NIGHT RUNNING ORDER CONFIRMED"), false);
  assert.equal(notOfficial("MANCHESTER FIGHT NIGHT: OFFICIAL WEIGH-IN RESULTS AND CO-OP LIVE RUNNING ORDER CONFIRMED"), false);
  assert.equal(notOfficial("https://www.matchroomboxing.com/news/official-weigh-in-results-and-aug-12-fight-night-running-order-as-teremoana-and-savage-square-off/"), false);
  assert.equal(notOfficial("Fight night weights: Garcia vs Benn"), true);
  assert.equal(notOfficial("Brook Five Pounds Heavier Than Ggg At Wbc Seven-day Weigh-in"), true);
  assert.equal(notOfficial("official weigh-in results and the 30-day check weights"), true, "the exception only covers the running order");
});

test("round 230: a prose report with no date is dated by the one bout its title names", () => {
  const d = db();
  d.exec("INSERT INTO boxers VALUES (9,'Tyson Fury'),(10,'Dillian Whyte'); INSERT INTO events VALUES (5,'2022-04-23'); INSERT INTO bouts VALUES (7,5,9,10,NULL);");
  assert.equal(titleDate(d, "Fury-Whyte: It's On! Weigh-In Report & Weights"), "2022-04-23");
  assert.equal(titleDate(d, "Smith V Williams 2 Weights And Running Order"), null, "they met twice");
  assert.equal(titleDate(d, "Weights From The Copper Box Arena"), null);
});

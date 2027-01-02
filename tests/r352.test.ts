import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { makeBoxer, miniFeed, providerOf, tempDb } from "./helpers";
import type { World } from "../lib/world";

/** Round 352: Wikipedia's lists of women champions, and a champion stripped on the scales. */
const cleanupDb = tempDb("r352");
after(() => cleanupDb());
const PAGE = `
==Atomweight==
===Light minimumweight===
{| class="wikitable"
!No.
!Name
!Duration of reign
!Defences
|-
|1
|align=left|{{flagicon|MEX}} [[Ana Alfa|Ana Alfa]] – {{small|[[Interim championship|Interim]] champion promoted}}
|Sep 15, 2006 – Jan 4, 2009 {{small|(died in a vehicular accident)}}
|2
|-
|2
|align=left|{{flagicon|JPN}} [[Bea Beta]] {{small|(def. [[Ana Alfa]])}}
|style="background:#7CB9E8;" width=5px|17 September 2011 — Jul, 2012<sup>r</sup>
|0
|-
|3
|align=left|{{flagicon|MEX}} Bea Beta (2)
|Apr 27 2024 – 2025<sup>s</sup>
|0
|}
`;
let db: DatabaseSync, w: World, L: typeof import("../lib/lineage");
const WBC = "WBC World Flyweight Champion", ext = new Map<number, string>();
before(async () => {
  const feed = miniFeed();
  feed.boxers = ["A", "B", "C", "M", "N"].map((x) => ({ ...makeBoxer(x), sex: "ABC".includes(x) ? "female" as const : "male" as const })); feed.events = []; feed.bouts = [];
  feed.orgs.push({ externalId: "WBC", name: "World Boxing Council", kind: "sanctioning_body" });
  ([["2022-06-10", "A", "B"], ["2024-04-27", "C", "A"], ["2022-07-10", "M", "N"]] as const).forEach(([date, win, lose], i) => {
    feed.events.push({ externalId: `e${i}`, name: `Card ${i}`, date, venue: "Arena", city: "Reno", country: "United States" });
    feed.bouts.push({ externalId: `b${i}`, eventExternalId: `e${i}`, redExternalId: win, blueExternalId: lose, weightClass: "Flyweight", rounds: 10, winnerExternalId: win, method: "UD", endRound: 10, title: WBC, titleOrgExternalId: "WBC", position: 0 });
  });
  db = await (await import("../lib/db")).getDb();
  await (await import("../lib/ingest")).ingest(db, providerOf(feed));
  const id = (x: string) => db.prepare("SELECT id, name FROM boxers WHERE external_id = ?").get(x) as { id: number; name: string };
  for (const x of ["A", "B", "C", "M", "N"]) ext.set(id(x).id, x);
  const ins = db.prepare("INSERT INTO title_reigns (org, division, category, seq, name, boxer_id, start_date, end_date, current, end_note, source) VALUES ('WBC','Flyweight','',?,?,?,?,?,?,?,?)");
  ins.run(1, id("A").name, id("A").id, "2021-06-19", "2024-04-26", 0, "Stripped of the title.", "List_of_WBC_female_world_champions");
  ins.run(2, id("C").name, id("C").id, "2024-04-27", "2024-11-02", 0, null, "List_of_WBC_female_world_champions");
  ins.run(1, id("M").name, id("M").id, "2020-01-01", "2023-03-03", 0, "Vacated the title.", "List_of_WBC_world_champions");
  w = await (await import("../lib/world")).getWorld();
  L = await import("../lib/lineage");
});

test("a women's list is read: its headers, its small notes, its letters, and a later reign without a link", async () => {
  const { parseChampionList } = await import("../lib/importers/wikipedia-champions");
  const notes = { rowsSkipped: 0, divisionUnknown: 0, datesUnread: 0 };
  const r = parseChampionList(PAGE, "WBA", notes as never, true);
  assert.deepEqual(r.map((x) => [x.division, x.name, x.wikiTitle, x.start, x.end, x.endNote]), [
    ["Atomweight", "Ana Alfa", "Ana Alfa", "2006-09-15", "2009-01-04", "Died in a vehicular accident."],
    ["Atomweight", "Bea Beta", "Bea Beta", "2011-09-17", "2012-07", "Relinquished the title."],
    ["Atomweight", "Bea Beta", "Bea Beta", "2024-04-27", "2025", "Stripped of the title."],
  ]);
  assert.match(r[0].wonNote ?? "", /Interim champion promoted/);
  assert.equal(notes.datesUnread, 0);
  assert.equal(parseChampionList(PAGE, "WBA").length, 0, "the men's reader leaves such a table alone");
});

test("the women's champions stand on the women's line only, and the men's on the men's", () => {
  const line = (sex: string) => L.belts(w).find((b) => b.sex === sex && b.title === WBC)!.reigns.map((r) => [ext.get(r.boxerId), r.start, r.end, r.endedBy]);
  assert.deepEqual(line("female"), [["A", "2021-06-19", "2024-04-26", "stripped"], ["C", "2024-04-27", "2024-11-02", "elsewhere"]], "stripped on the scales: the fight did not cost A the title");
  assert.deepEqual(line("male").map((r) => r[0]), ["M"]);
  const c = L.belts(w).find((b) => b.sex === "female" && b.title === WBC)!.reigns[1];
  assert.equal(c.how, "vacant");
});

test("102 lb titles are a line of their own, whatever the body calls them", async () => {
  const { rankedIn, titleDivision } = await import("../lib/divisions");
  for (const x of ["Atomweight", "Light Minimumweight", "Junior Mini Flyweight"]) assert.equal(titleDivision(x), "Atomweight");
  assert.equal(titleDivision("Mini Flyweight"), "Minimumweight");
  assert.equal(rankedIn("Atomweight"), "Minimumweight");
  const { titlesOfQuote } = await import("../lib/record-titles");
  assert.deepEqual(titlesOfQuote("x | Won vacant WBA female light minimumweight title"), ["WBA World Atomweight Champion"]);
  assert.deepEqual(titlesOfQuote("x | Won vacant WBA female minimumweight title"), ["WBA World Minimumweight Champion"]);
});

test("the bodies' pages are the men's: a woman champion is not compared with them", async () => {
  const { compareChampions } = await import("../lib/titles/bodies-check");
  db.prepare("INSERT INTO title_reigns (org, division, category, seq, name, start_date, current, source) VALUES ('WBC','Flyweight','',9,'Some Woman','2024-11-02',1,'List_of_WBC_female_world_champions')").run();
  const r = compareChampions(db, [{ org: "WBC", division: "Flyweight", name: null, title: "World", page: "https://x.test" }] as never);
  assert.deepEqual(r.rows[0].ours, []);
  const keys = (await import("../lib/divisions"));
  assert.equal(keys.listKey("WBC", "Flyweight", "female") === keys.listKey("WBC", "Flyweight", "male"), false);
});

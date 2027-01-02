import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { makeBoxer, miniFeed, providerOf, tempDb } from "./helpers";

/** Round 353: list rows linked by name and the day of the fight, champions Wikidata does not call boxers, and an interim champion moved up the day after. */
const cleanupDb = tempDb("r353");
after(() => cleanupDb());
const FULL = "WBA World Cruiserweight Champion", INTERIM = "WBA Interim World Cruiserweight Champion", W = "List_of_WBA_female_world_champions", M = "List_of_WBA_world_champions";
let db: DatabaseSync;
const id = (x: string) => (db.prepare("SELECT id FROM boxers WHERE external_id = ?").get(x) as { id: number }).id;
let seq = 0;
const reign = (name: string, q: string | null, t: string | null, start: string, end: string | null, source: string) =>
  Number(db.prepare("INSERT INTO title_reigns (org, division, category, seq, name, wikidata_id, wiki_title, start_date, end_date, current, source) VALUES ('WBA','Cruiserweight','secondary champion lineage',?,?,?,?,?,?,0,?)").run(++seq, name, q, t, start, end, source).lastInsertRowid);
const linked = (r: number) => (db.prepare("SELECT boxer_id b FROM title_reigns WHERE id = ?").get(r) as { b: number | null }).b;
before(async () => {
  const feed = miniFeed();
  const named: Record<string, string> = { A: "Chantelle Cameron", B: "Cecilia Braekhus", S: "Beibut Shumenov", K: "Kal Kalenga", D: "Yuniel Dorticos", X: "Sam Smith", Y: "Sam Smith" };
  feed.boxers = Object.keys(named).map((x) => ({ ...makeBoxer(x), name: named[x], sex: "AB".includes(x) ? "female" as const : "male" as const })); feed.events = []; feed.bouts = [];
  feed.orgs.push({ externalId: "WBA", name: "World Boxing Association", kind: "sanctioning_body" });
  ([["2020-10-04", "A", "B", null], ["2015-07-25", "S", "K", INTERIM], ["2016-05-20", "D", "K", INTERIM], ["2017-09-23", "D", "K", FULL], ["2018-01-01", "X", "K", null], ["2018-06-01", "Y", "K", null]] as const).forEach(([date, win, lose, title], i) => {
    feed.events.push({ externalId: `e${i}`, name: `Card ${i}`, date, venue: "Arena", city: "Reno", country: "United States" });
    feed.bouts.push({ externalId: `b${i}`, eventExternalId: `e${i}`, redExternalId: win, blueExternalId: lose, weightClass: "Cruiserweight", rounds: 10, winnerExternalId: win, method: "UD", endRound: 10, position: 0, title, titleOrgExternalId: title ? "WBA" : null } as never);
  });
  db = await (await import("../lib/db")).getDb();
  await (await import("../lib/ingest")).ingest(db, providerOf(feed));
  (await import("../lib/importers/wikipedia-champions")).ensureReignTable(db);
});

test("a row is linked by the name and a fight won that day, and the person's other rows and plain repeats follow; a name alone is not enough", async () => {
  const { linkReigns } = await import("../lib/importers/wikipedia-champions");
  const won = reign("Chantelle Cameron", "Q9", "Chantelle Cameron", "2020-10-04", "2023-11-25", W), other = reign("Chantelle Cameron", "Q9", "Chantelle Cameron", "2026-08-29", null, W);
  const plain = reign("Chantelle Cameron", null, null, "2021-10", "2023-11-25", W), far = reign("Chantelle Cameron", null, null, "1999-01-01", null, W);
  const mens = reign("Chantelle Cameron", null, null, "2020-10-04", null, M), lost = reign("Cecilia Brækhus", "Q8", "Cecilia Brækhus", "2020-10-04", null, W);
  const two = reign("Sam Smith", null, null, "2019-01-01", null, M), day = reign("Sam Smith", null, null, "2018-06-02", null, M);
  const n = linkReigns(db);
  assert.deepEqual([won, other, plain].map(linked), [id("A"), id("A"), id("A")]);
  assert.equal(linked(far), null, "twenty years from any fight of theirs");
  assert.equal(linked(mens), null, "a woman is not put on the men's list");
  assert.equal(linked(lost), null, "they lost that day");
  assert.equal(linked(day), id("Y"), "two of that name: the one who won that day");
  assert.equal(linked(two), id("Y"), "the plain repeat goes with the only one linked");
  assert.equal(n, 5);
  db.prepare("UPDATE boxers SET wikidata_id = 'Q777' WHERE id = ?").run(id("A"));
  linkReigns(db);
  assert.equal(linked(won), null, "our fighter is known to be another person");
  db.prepare("UPDATE boxers SET wikidata_id = NULL WHERE id = ?").run(id("A"));
  linkReigns(db);
});

test("the champions Wikidata does not list as boxers are staged, and a fighter of ours linked by the day is proposed as that person, not as a new one", async () => {
  const { championsNotStaged } = await import("../lib/importers/wikidata");
  assert.deepEqual(championsNotStaged(db), ["Q8", "Q9"]);
  db.exec(`INSERT INTO wikidata_boxers (qid, name, birth_year, enwiki) VALUES ('Q9', 'Q9', 1991, 'Chantelle Cameron'), ('Q8', 'Cecilia Brækhus', 1981, 'Cecilia Brækhus'), ('Q7', 'Ann Marie Saccurato', 1977, 'Ann Saccurato')`);
  assert.deepEqual(championsNotStaged(db), ["Q9"], "one staged under its bare number is read again for its name");
  reign("Ann Saccurato", "Q7", "Ann Saccurato", "2006-11-04", "2007-05-01", W);
  const { newBoxerChanges } = await import("../lib/watch/new-boxers");
  const fetchRows = async (q: string) => q.includes("P21") ? [{ b: { value: "http://www.wikidata.org/entity/Q7" }, s: { value: "http://www.wikidata.org/entity/Q6581072" } }] : [];
  const r = await newBoxerChanges(db, { fetchRows: fetchRows as never });
  assert.deepEqual(r.changes.filter((c) => c.kind === "boxer_linked").map((c) => c.targetKey), ["link|A|Q9"]);
  const added = r.changes.filter((c) => c.kind === "boxer_added").map((c) => c.new as { name: string; aliases: string[] });
  assert.deepEqual(added.map((a) => [a.name, a.aliases]), [["Ann Saccurato", ["Ann Marie Saccurato"]]], "the article's name, the other kept for the search");
});

test("an interim champion made full champion the day after the interim title was fought for is on the full title's line", async () => {
  reign("Beibut Shumenov", null, null, "2016-05-21", "2017-06-20", M); reign("Yuniel Dorticos", null, null, "2017-06-20", "2018-02-01", M);
  (await import("../lib/importers/wikipedia-champions")).linkReigns(db);
  const wm = await import("../lib/world");
  wm.invalidateWorld();
  const w = await wm.getWorld(), { belts } = await import("../lib/lineage");
  const line = (t: string) => belts(w).find((b) => b.title === t)!.reigns.map((x) => [w.byId.get(x.boxerId)!.name, x.start, x.end, x.how, x.endedBy]);
  assert.deepEqual(line(INTERIM), [["Beibut Shumenov", "2015-07-25", "2016-05-20", "first", "raised"], ["Yuniel Dorticos", "2016-05-20", "2017-06-20", "vacant", "raised"]]);
  assert.deepEqual(line(FULL).slice(0, 2).map((x) => x.slice(0, 2)), [["Beibut Shumenov", "2016-05-21"], ["Yuniel Dorticos", "2017-06-20"]]);
});

test("an age counts the birthday when the day is known", async () => {
  const { ageOn } = await import("../lib/world");
  assert.deepEqual([ageOn("1977-12-30", 1977, "2027-01-02"), ageOn("1977-12-30", 1977, "2027-12-30"), ageOn("1977-01-02", 1977, "2027-01-02"), ageOn(null, 1977, "2027-01-02"), ageOn("1976-12-30", 1977, "2027-01-02")], [49, 50, 50, 50, 50]);
});

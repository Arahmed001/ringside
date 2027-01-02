import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { makeBoxer, miniFeed, providerOf, tempDb } from "./helpers";

/** Round 354: a state or a town is not a country, and a champion whose name is a letter or two off ours is proposed as a link, not as a second profile. */
const cleanupDb = tempDb("r354");
after(() => cleanupDb());
let db: DatabaseSync;
before(async () => {
  const feed = miniFeed();
  const named: Record<string, string> = { L: "Yuliahn Luna", N: "Nanako Suzuki", O: "Olga Petrova" };
  const born: Record<string, number> = { L: 1994, N: 1999, O: 1990 };
  feed.boxers = Object.keys(named).map((x) => ({ ...makeBoxer(x), name: named[x], sex: "female" as const, birthYear: born[x], country: x === "L" ? "Mexico" : "Japan" })); feed.events = []; feed.bouts = [];
  const cards: [string, string | null, string, string | null][] = [
    ["wikipedia:event:2009-03-06:a:b", "MGM Grand", "Las Vegas", "Nevada"], ["wikipedia:event:2017-07-14:a:b", null, "Buffalo Run Casino", "Miami"],
    ["wikipedia:event:2015-05-22:a:b", null, "Government Complex", "Lusaka"], ["wikipedia:event:1970-01-01:a:b", "Dynamo", "Moscow", "Soviet Union"], ["supplier", "Hall", "Reno", "Nevada"]];
  cards.push(...[1, 2, 3, 4, 5].map((i): [string, string, string, string] => [`miami${i}`, "Arena", "Miami", "United States"]));
  cards.forEach(([x, venue, city, country], i) => {
    feed.events.push({ externalId: x, name: x, date: `${2008 + i}-03-06`, venue, city, country } as never);
    feed.bouts.push({ externalId: `b${i}`, eventExternalId: x, redExternalId: "L", blueExternalId: "O", weightClass: "Bantamweight", rounds: 10, winnerExternalId: "L", method: "UD", endRound: 10, position: 0, title: null, titleOrgExternalId: null } as never);
  });
  db = await (await import("../lib/db")).getDb();
  await (await import("../lib/ingest")).ingest(db, providerOf(feed));
});

test("a place ending with a state or a town is not read as a country", async () => {
  const { placeOf, isCountry } = await import("../lib/place");
  assert.deepEqual(placeOf("MGM Grand, Las Vegas, Nevada"), { venue: "MGM Grand", city: "Las Vegas, Nevada", country: "United States" });
  assert.deepEqual(placeOf("Orlando, Florida"), { venue: null, city: "Orlando, Florida", country: "United States" });
  assert.deepEqual(placeOf("Gerry Weber Stadium, Halle, Nordrhein-Westfalen"), { venue: "Gerry Weber Stadium", city: "Halle, Nordrhein-Westfalen", country: "Germany" });
  assert.deepEqual(placeOf("Kyuden Gym, Fukuoka"), { venue: "Kyuden Gym", city: "Fukuoka", country: "Japan" });
  assert.deepEqual(placeOf("Government Complex, Lusaka"), { venue: "Government Complex", city: "Lusaka", country: null }, "a town is not a country");
  assert.deepEqual(placeOf("Naucalpan, México"), { venue: null, city: "Naucalpan", country: "Mexico" });
  for (const c of ["England", "Wales", "Puerto Rico", "Soviet Union", "Georgia", "West Germany"]) { assert.ok(isCountry(c), c); assert.deepEqual(placeOf(`Arena, Town, ${c}`), { venue: "Arena", city: "Town", country: c }); }
  for (const c of ["Nevada", "Lusaka", "Nordrhein-Westfalen", "Bethlehem"]) assert.ok(!isCountry(c), c);
});

test("cards stored with a state or a town for a country are read again after a load; a real country and the supplier's cards are left", async () => {
  const at = (x: string) => ({ ...(db.prepare("SELECT venue, city, country FROM events WHERE external_id = ?").get(x) as object) });
  assert.deepEqual(at("wikipedia:event:2009-03-06:a:b"), { venue: "MGM Grand", city: "Las Vegas, Nevada", country: "United States" });
  assert.deepEqual(at("wikipedia:event:2017-07-14:a:b"), { venue: "Buffalo Run Casino", city: "Miami", country: "United States" }, "the country the town's other cards name");
  assert.deepEqual(at("wikipedia:event:2015-05-22:a:b"), { venue: "Government Complex", city: "Lusaka", country: null }, "no other card in Lusaka: not guessed");
  assert.deepEqual(at("wikipedia:event:1970-01-01:a:b"), { venue: "Dynamo", city: "Moscow", country: "Soviet Union" });
  assert.deepEqual(at("supplier"), { venue: "Hall", city: "Reno", country: "Nevada" });
  const { rereadWikiPlaces } = await import("../lib/card-places");
  assert.equal(rereadWikiPlaces(db).length, 0, "done once");
});

test("a name a letter or two off is near; a first name of another woman is not", async () => {
  const { nearName, nearTwin } = await import("../lib/watch/new-boxers");
  assert.ok(nearName("Yulihan Luna", "Yuliahn Luna") && nearName("Sumire Yamanaka", "Sumira Yamanaka"));
  for (const [a, b] of [["Mako Yamada", "Mao Kamada"], ["Mari Ando", "Maki Ando"], ["Catherine Phiri", "Esther Phiri"], ["Luna", "Lunaa"]]) assert.ok(!nearName(a, b), `${a} / ${b}`);
  const h = { y: 1994, sex: "female", country: "Mexico" };
  assert.ok(nearTwin(h, { born: 1994, sex: "female", country: null }));
  assert.ok(!nearTwin(h, { born: 1995, sex: "female", country: null }) && !nearTwin(h, { born: 1994, sex: "male", country: null }) && !nearTwin(h, { born: 1994, sex: "female", country: "Japan" }) && !nearTwin({ ...h, y: null }, { born: null, sex: "female", country: null }));
});

test("the near champion is proposed as a link; one of another year stays a new fighter", async () => {
  const { ensureReignTable } = await import("../lib/importers/wikipedia-champions");
  ensureReignTable(db);
  db.exec("CREATE TABLE IF NOT EXISTS wikidata_boxers (qid TEXT PRIMARY KEY, name TEXT, birth_date TEXT, birth_year INT, country TEXT, height_cm INT, weight_kg REAL, ibhof_id TEXT, enwiki TEXT, nickname TEXT, death_date TEXT, matched_boxer_id INT, match_method TEXT)");
  const put = db.prepare("INSERT INTO wikidata_boxers (qid, name, birth_year, enwiki) VALUES (?, ?, ?, ?)");
  put.run("Q1", "Yulihan Luna", 1994, "Yulihan Luna"); put.run("Q2", "Nanaki Suzuki", 1992, "Nanaki Suzuki");
  const reign = db.prepare("INSERT INTO title_reigns (org, division, category, seq, name, wikidata_id, wiki_title, start_date, current, source) VALUES ('WBC','Bantamweight','',?,?,?,?,'2021-01-01',0,'List_of_WBC_female_world_champions')");
  reign.run(1, "Yulihan Luna", "Q1", "Yulihan Luna"); reign.run(2, "Nanaki Suzuki", "Q2", "Nanaki Suzuki");
  const { newBoxerChanges } = await import("../lib/watch/new-boxers");
  const r = await newBoxerChanges(db, { fetchRows: async (q: string) => (q.includes("wdt:P21 ") ? ["Q1", "Q2"].map((x) => ({ b: { value: `http://www.wikidata.org/entity/${x}` }, s: { value: "http://www.wikidata.org/entity/Q6581072" } })) : []) as never });
  assert.deepEqual(r.changes.map((c) => [c.kind, c.targetKey]), [["boxer_added", "boxer|Q2"], ["boxer_linked", "link|L|Q1"]]);
});

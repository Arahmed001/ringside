import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { cardTwins } from "../lib/card-twins";
import { correctionsStatus } from "../lib/corrections-status";
import { applyFightCorrections, type FightCorrection } from "../lib/fight-corrections";

/** Round 314: cards held twice (cards:twins), the Spence-Garcia and Oceanside fixes, and a merged card's own entries in corrections:status. */

function world() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, wikidata_id TEXT, country TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INT, red_id INT, blue_id INT, winner_id INT, method TEXT, end_round INT, round_time TEXT, status TEXT);
    INSERT INTO boxers (id, external_id, name) VALUES (1,'f1','Ann Able'),(2,'f2','Bea Bold'),(3,'f3','Cat Cool'),(4,'f4','Dee Dash'),(5,'f5','Eve Even'),(6,'f6','Fay Fine'),(7,'f7','Gus Good');
    INSERT INTO events VALUES (1,'main','Able vs Bold','2020-12-05',NULL,'Arlington','United States'),
      (2,'under','Able vs. Bold','2020-12-05',NULL,'Arlington','United States'),
      (3,'uk-a','Kelly vs Bastida','2022-07-30',NULL,'Vertu Motors Arena','United Kingdom'),
      (4,'uk-b','North East Takeover: Kelly vs. Bastida','2022-07-30',NULL,'Newcastle','England'),
      (5,'far-a','Fight Night','2023-05-13',NULL,'Blackpool','England'),
      (6,'far-b','Allen vs. Zivkovic','2023-05-13',NULL,'Canning Town','England'),
      (7,'other','Able vs. Cool','2021-01-01',NULL,'Dallas','United States');
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, winner_id, status) VALUES
      (1,'b1',1,1,2,1,NULL),(2,'b2',2,3,4,3,NULL),(3,'b3',2,3,5,NULL,'cancelled'),(4,'b4',1,3,6,3,NULL),
      (5,'b5',3,5,6,5,NULL),(6,'b6',4,5,7,5,NULL),
      (7,'b7',5,7,2,7,NULL),(8,'b8',6,7,4,7,NULL),
      (9,'b9',7,1,3,1,NULL);`);
  return db;
}

test("round 314: cards:twins pairs cards of one date with a fighter in common, by place", () => {
  const out = cardTwins(world());
  assert.equal(out.length, 3);
  const [spence, uk, far] = out;
  assert.deepEqual([spence.a.ext, spence.b.ext, spence.place], ["main", "under", "same city"]);
  assert.deepEqual(spence.shared, [{ name: "Cat Cool", copy: false }], "a fighter on both cards against different opponents (a cancelled fight counts)");
  assert.equal(spence.b.fights, 2);
  assert.equal(uk.place, "same name", "a venue held as the city, England and the United Kingdom, Kelly and Bastida in both names");
  assert.equal(far.place, "elsewhere", "one fighter on two cards in two towns under unlike names");
});

test("round 314: the same fight on both cards is marked a copy", () => {
  const db = world();
  db.exec("INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, winner_id) VALUES (10,'b10',2,1,2,1)");
  const spence = cardTwins(db).find((x) => x.a.ext === "main")!;
  assert.deepEqual(spence.shared.map((s) => [s.name, s.copy]), [["Ann Able", true], ["Bea Bold", true], ["Cat Cool", false]]);
});

test("round 314: a card merged into its twin by a moveCard reads applied for its date entry, not nothing to do", () => {
  const db = world();
  db.exec("UPDATE events SET date = '2020-12-06' WHERE external_id = 'under'");
  const fights: FightCorrection[] = [
    { cardDate: "under", from: "2020-12-06", to: "2020-12-05", source: "https://example.com/a", reason: "r", decided: "owner" },
    { moveCard: { from: "under", to: "main" }, reason: "r", decided: "owner" },
    { cardDate: "gone", from: "2021-01-02", to: "2021-01-01", source: "https://example.com/b", reason: "r", decided: "owner" },
  ];
  applyFightCorrections(db, fights);
  assert.equal((db.prepare("SELECT count(*) n FROM bouts WHERE event_id = 1").get() as { n: number }).n, 4, "the fights moved to the main card");
  const st = correctionsStatus(db, { fights, fighters: [] });
  assert.deepEqual(st.map((x) => x.state), ["applied", "applied", "nothing to do"]);
  assert.match(st[0].detail, /merged into \/events\/1/);
});

test("round 314: the committed entries: the Spence-Garcia card, the Oceanside copy and card, and Garcia Perez's two profiles", () => {
  const read = (f: string) => JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "corrections", f), "utf8")) as Record<string, unknown>[];
  const mine = read("fights.json").filter((e) => String(e.decided).includes("round 314"));
  assert.deepEqual(mine.map((e) => Object.keys(e)[0]), ["moveCard", "drop", "moveCard"]);
  assert.deepEqual(mine[0].moveCard, { from: "bda-e-696fb4a6112ecc42c354c5e5", to: "bda-e-671ab48736de0e5f41678aaa" });
  assert.equal(mine[1].keep, "bda-b-67e5e75d8704b8cb807b22dc", "the split decision The Ring reports stays");
  assert.deepEqual(mine[2].moveCard, { from: "bda-e-67e5e74c8704b8cb807b22cd", to: "bda-e-69722721e5457f28754d2758" });
  const merge = read("fighters.json").filter((e) => String(e.decided).includes("round 314"));
  assert.deepEqual(merge.map((e) => [e.merge, e.into]), [["bda-f-68286026698ae58c729b398e", "bda-f-682a0c269912d4416a13bfcf"]]);
});

import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { parseBn24, parseBbc, readDetail, editDistance, fixtureChanges, applyFixture, dropOnlineFixtures, venueOf, fixturesSource } from "../lib/watch/fixtures";
import { groupOf } from "../lib/watch/group-key";

/** Round 238: coming fights from the online schedules. */

function world() {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, birth_year INT, weight_class TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);
    INSERT INTO boxers (id, external_id, name, weight_class) VALUES (1,'b1','Chantelle Cameron','Super Welterweight'),(2,'b2','Mikaela Mayer','Super Welterweight'),
      (3,'b3','Vasyl Lomachenko','Lightweight'),(4,'b4','Charly Suarez','Super Featherweight'),(5,'b5','Jake Paul','Cruiserweight'),(6,'b6','Old Namesake','Heavyweight'),(7,'b7','Kamil Kuzdzien','Featherweight'),(8,'b8','Jose Luis Navarro Jr.','Featherweight');
    INSERT INTO events VALUES (10,'e10','Vendor card','2025-06-01',NULL,NULL,NULL,NULL),(11,'e11','Old card','2001-01-01',NULL,NULL,NULL,NULL);
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, weight_class, rounds, winner_id, method, position) VALUES
      (100,'v1',10,1,2,'Super Welterweight',10,1,'UD',0),(101,'v2',10,3,4,'Lightweight',12,3,'UD',1),(102,'v3',10,5,7,'Cruiserweight',8,5,'KO',2),(103,'v4',10,8,7,'Featherweight',10,8,'UD',3),(104,'v5',11,6,7,'Heavyweight',10,6,'UD',0);`);
  return d;
}

const BN24 = `<article class="rs-card"><div class="rs-top"><time datetime="2026-12-24">Thursday</time></div><h3><a href="x">Jake Paul vs. Cedric Doumbe</a></h3>
  <p class="rs-venue"><span>Coca-Cola Arena, Dubai, United Arab Emirates</span></p><p class="rs-main-detail">8-round bout, cruiserweights</p>
  <details class="rsd-undercard"><summary>Undercard</summary><ul><li><h4>Chantelle Cameron vs. Mikaela Mayer</h4><p>rematch, 10-round bout, WBO/WBA women&#8217;s junior middleweight championship</p></li>
  <li><h4>Kamil Kuzdzien vs. TBA</h4><p>8-round bout</p></li></ul></details></article>
  <article class="rs-card"><time datetime="2027-02-13">Sat</time><h3>Vasiliy Lomachenko vs. Charly Suarez</h3><p class="rs-venue"><span>TBA</span></p><p class="rs-main-detail">12-round bout, junior lightweights</p></article>`;

const BBC = `<span class="visually-hidden ssrcss-x">Sunday 10 January</span><div>Sun</div><ul role="list" spacing="2" data-tournament-id="urn:bbc:sportsdata:boxing:tournament:navarro-jr-vs-kuzdzien" data-event-id="e1" class="s">
  <li class="ssrcss-y0bl59-EventName e1">Jose Luis Navarro Jr.-Kamil Kuzdzien</li><li class="ssrcss-ox5z7d-VenueName e1">Mad Fight Stadium, Spain</li><li class="ssrcss-3nzar0-Secondary e1">02:00</li><li class="ssrcss-3nzar0-Secondary e1">Navarro Jr. vs. Kuzdzien: EBU</li></ul>
  <span class="visually-hidden ssrcss-x">Saturday 16 January</span><ul role="list" data-tournament-id="urn:t:other" class="s"><li class="ssrcss-a-EventName e">A B-C D</li><li class="ssrcss-a-Secondary e">Cancelled</li></ul>`;

test("the schedules are read: Boxing News 24 cards with rounds and division; the BBC's hyphenated names kept as every split, a fight before 08:00 UK placed the night before, a cancelled one skipped", () => {
  const bn = parseBn24(BN24);
  assert.deepEqual(bn.map((f) => [f.a, f.b, f.date, f.rounds, f.division, f.card]), [
    ["Jake Paul", "Cedric Doumbe", "2026-12-24", 8, "Cruiserweight", "Jake Paul vs. Cedric Doumbe"],
    ["Chantelle Cameron", "Mikaela Mayer", "2026-12-24", 10, "Super Welterweight", "Jake Paul vs. Cedric Doumbe"],
    ["Kamil Kuzdzien", "TBA", "2026-12-24", 8, null, "Jake Paul vs. Cedric Doumbe"],
    ["Vasiliy Lomachenko", "Charly Suarez", "2027-02-13", 12, "Super Featherweight", "Vasiliy Lomachenko vs. Charly Suarez"],
  ]);
  assert.deepEqual(bn.map((f) => f.order), [0, 1, 2, 0]);
  const bbc = parseBbc(BBC, "2027-01");
  assert.equal(bbc.length, 1);
  assert.equal(bbc[0].date, "2027-01-09");
  assert.equal(bbc[0].a, "Jose Luis Navarro Jr.|Kamil Kuzdzien");
  assert.equal(bbc[0].detail, "EBU");
  assert.deepEqual(readDetail("junior welterweights"), { rounds: null, division: "Super Lightweight" });
  assert.equal(editDistance("vasiliy", "vasyl"), 3);
  assert.deepEqual(venueOf("Mad Fight Stadium, Spain"), { venue: "Mad Fight Stadium", city: null, country: "Spain" });
});

test("proposals: only two held, active boxers; a close spelling only against an exact opponent; no rounds, an unnamed opponent and a past date are refused", () => {
  const d = world();
  const r = fixtureChanges(d, [...parseBn24(BN24), ...parseBbc(BBC, "2027-01")], "2026-12-22");
  // round 242: Jake Paul v Cedric Doumbe (no Cedric Doumbe held, of any era) now comes with a profile for him, in a group of its own
  assert.deepEqual(r.changes.map((c) => c.label).sort(), [
    "Chantelle Cameron v Mikaela Mayer, 2026-12-24 (Jake Paul vs. Cedric Doumbe)",
    "Jake Paul v Cedric Doumbe, 2026-12-24 (Jake Paul vs. Cedric Doumbe)",
    "Vasyl Lomachenko v Charly Suarez, 2027-02-13 (Vasiliy Lomachenko vs. Charly Suarez)",
  ]);
  const by = (who: string) => r.changes.find((c) => c.label.startsWith(who))!;
  assert.deepEqual((by("Vasyl").evidence as { spelled: string[] }).spelled, ['"Vasiliy Lomachenko" read as Vasyl Lomachenko']);
  assert.equal(groupOf("fight_scheduled", by("Vasyl").targetKey, by("Vasyl").evidence), "scheduled.spelled");
  assert.equal(groupOf("fight_scheduled", by("Chantelle").targetKey, by("Chantelle").evidence), "scheduled.one");
  assert.equal(groupOf("fight_scheduled", by("Jake").targetKey, by("Jake").evidence), "scheduled.new");
  const why = r.refused.map((x) => x.reason).join("; ");
  assert.match(why, /an opponent still to be named/);
  assert.match(why, /no scheduled rounds given yet/); // the BBC's Navarro Jr. v Kuzdzien
  assert.equal(fixtureChanges(d, parseBn24(BN24), "2026-12-24").changes.length, 1, "a fight on or before today is not proposed");
});

test("an approved coming fight writes its card and the fight as scheduled, billed as the schedule bills it; the vendor's copy or three days past its date take it away", () => {
  const d = world();
  const r = fixtureChanges(d, parseBn24(BN24), "2026-12-22");
  for (const c of r.changes) assert.deepEqual(applyFixture(d, c, "2026-12-22"), { ok: true, changed: true });
  assert.deepEqual(applyFixture(d, r.changes[0], "2026-12-22"), { ok: true, changed: false }, "twice is once");
  assert.deepEqual({ ...d.prepare("SELECT name, date, venue, city, country, status FROM events WHERE external_id LIKE 'online:event:2026-12-24%'").get() },
    { name: "Jake Paul vs. Cedric Doumbe", date: "2026-12-24", venue: "Coca-Cola Arena", city: "Dubai", country: "United Arab Emirates", status: "scheduled" });
  assert.deepEqual({ ...d.prepare("SELECT rounds, weight_class, status, position, method FROM bouts WHERE external_id LIKE 'online:bout:2026-12-24%' AND weight_class = 'Super Welterweight'").get() },
    { rounds: 10, weight_class: "Super Welterweight", status: "scheduled", position: 99, method: null });
  assert.equal(fixtureChanges(d, parseBn24(BN24), "2026-12-22").changes.length, 0, "written already: not proposed again");
  // the vendor brings Cameron v Mayer a day later
  d.exec(`INSERT INTO events VALUES (20,'e20','Paul vs. Doumbe','2026-12-25',NULL,NULL,NULL,NULL); INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, rounds, position) VALUES (200,'v20',20,2,1,10,0);`);
  assert.deepEqual(dropOnlineFixtures(d, "2026-12-23"), { vendor: 1, past: 0 });
  assert.equal((d.prepare("SELECT COUNT(*) n FROM boxers WHERE external_id LIKE 'online:boxer:%'").get() as { n: number }).n, 1, "Cedric Doumbe's profile, made with his fight");
  assert.deepEqual(dropOnlineFixtures(d, "2027-02-17"), { vendor: 0, past: 2 }, "Paul v Doumbe and Lomachenko v Suarez, days gone with no result");
  assert.equal((d.prepare("SELECT COUNT(*) n FROM events WHERE external_id LIKE 'online:%'").get() as { n: number }).n, 0, "its cards, left empty, go too");
  assert.equal((d.prepare("SELECT COUNT(*) n FROM boxers WHERE external_id LIKE 'online:boxer:%'").get() as { n: number }).n, 0, "and a profile left with no fight");
  assert.deepEqual(applyFixture(d, r.changes.find((c) => c.label.startsWith("Chantelle"))!, "2027-02-17"), { ok: false, error: "stale" }, "a past fight is not written back by a replay");
});

test("a schedule page that cannot be read leaves pending fights alone; a fight whose date has passed is retired either way", async () => {
  const d = world();
  const r = await fixturesSource.run!({ main: d, fetch: {}, log: () => {}, fetchText: async (u: string) => { if (u.includes("bbc")) throw new Error("answered 403"); return BN24; }, today: "2026-12-22" } as never);
  assert.deepEqual(r.scope, []);
  assert.equal(r.changes.length, 3, "Cameron v Mayer, Lomachenko v Suarez, and (round 242) Paul v Doumbe with a profile for Doumbe");
  assert.equal(r.retire!("sched|2026-12-22|b1|b2"), true);
  assert.equal(r.retire!("sched|2026-12-24|b1|b2"), false);
  assert.match(r.refused.map((x) => x.reason).join(" "), /BBC Sport 2026-12: answered 403/);
});

import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { makeBoxer, miniFeed, providerOf, tempDb } from "./helpers";
import { fillRecordTitles, titlesInNote, titlesOfQuote } from "../lib/record-titles";

/** Round 334: a fight added from a Wikipedia record gets the titles its own note names. */
const cleanupDb = tempDb("r334");
after(() => cleanupDb());
const read = (note: string) => { const t = titlesOfQuote(`1 | Win | A | UD | 12 | ${note}`); return t === "unclear" ? t : t.map((x) => x.replace(" Champion", "")); };

test("the world titles a note names, with their kind and division", () => {
  assert.deepEqual(read("Retained WBC, IBF, IBO, and The Ring heavyweight titles"), ["WBC World Heavyweight", "IBF World Heavyweight", "The Ring Heavyweight"]);
  assert.deepEqual(read("Retained WBA (Super) super-middleweight title; Won WBC and vacant The Ring super-middleweight titles"), ["WBA Super World Super Middleweight", "WBC World Super Middleweight", "The Ring Super Middleweight"]);
  assert.deepEqual(read("Won WBA (Regular) light welterweight title"), ["WBA World Super Lightweight"]);
  assert.deepEqual(read("For vacant WBO junior middleweight interim title"), ["WBO Interim World Junior Middleweight"]);
  assert.deepEqual(read("Won WBA interim and WBC Silver light-heavyweight titles"), ["WBA Interim World Light Heavyweight"]);
  assert.deepEqual(read("Retained WBA (Unified), WBC, The Ring welterweight titles; and WBC light middleweight titles"), ["WBA Super World Welterweight", "WBC World Welterweight", "The Ring Welterweight", "WBC World Super Welterweight"]);
});

test("regional and lesser belts are not world titles", () => {
  for (const n of ["Won vacant WBO Inter-Continental heavyweight title", "Retained WBA and WBO International heavyweight titles", "Won vacant WBC–ABCO Continental light middleweight title", "Retained IBF–USBA heavyweight title",
    "Retained Asian WBC featherweight title", "For the WBC super-featherweight International title", "For Commonwealth and inaugural WBA (Gold) heavyweight titles", "Won WBC bridgerweight title", "Won vacant IBF and WBO Inter-Continental heavyweight titles",
    "Witherspoon disqualified after his corner entered the ring", "Won vacant NABF heavyweight title", ""]) assert.deepEqual(read(n), [], n);
});

test("a note that is not plain gives no title", () => {
  for (const n of ["WBA super lightweight title at stake only for Theophane after Broner missed weight", "WBC light-heavyweight title eliminator", "Won WBA (Regular) heavyweight title; Browne was later stripped of the title",
    "WBA heavyweight title at stake; Originally a UD win for Toney, later ruled an NC"]) assert.equal(titlesInNote(n), "unclear", n);
});

let db: DatabaseSync;
const acc = new DatabaseSync(":memory:");
const title = (ext: string) => { const r = db.prepare("SELECT title t, more_titles m, weight_class w, (SELECT name FROM orgs WHERE id = title_org_id) o FROM bouts WHERE external_id = ?").get(ext) as Record<string, string | null>; return { ...r }; };
before(async () => {
  const feed = miniFeed();
  feed.boxers.push(makeBoxer("C"));
  feed.orgs.push({ externalId: "WBC", name: "World Boxing Council", kind: "sanctioning_body" });
  feed.events.push({ externalId: "S1", name: "Supplier card", date: "2001-05-05", venue: "Arena", city: "Reno", country: "United States" });
  feed.bouts.push({ externalId: "S1-b", eventExternalId: "S1", redExternalId: "C", blueExternalId: "B", weightClass: "Lightweight", rounds: 12, winnerExternalId: "B", method: "UD", endRound: 12, title: null, position: 0 });
  db = await (await import("../lib/db")).getDb();
  await (await import("../lib/ingest")).ingest(db, providerOf(feed));
  acc.exec("CREATE TABLE proposals (id INTEGER PRIMARY KEY, label TEXT, kind TEXT, status TEXT, evidence_json TEXT)");
});

const evidence = (date: string, red: string, blue: string, note: string) => ({
  quote: `10 | Win | X | UD | 12 | ${date} | Arena | ${note}`,
  apply: { eventExternalId: `wikipedia:event:${date}:${red}:${blue}`, newCard: { externalId: `wikipedia:event:${date}:${red}:${blue}`, name: `${red} vs. ${blue}`, date, venue: null, city: null, country: null }, redExternalId: red, blueExternalId: blue, winnerExternalId: red, method: "UD", endRound: 12, rounds: 12, weightClass: "Welterweight" },
});
const keep = (label: string, ev: unknown, status = "approved") => acc.prepare("INSERT INTO proposals (label, kind, status, evidence_json) VALUES (?, 'fight_added', ?, ?)").run(label, status, JSON.stringify(ev));

test("an approved fight is written with its titles; one already there gets them in the run; a second run changes nothing", async () => {
  const { applyHistory } = await import("../lib/watch/history");
  const ev = evidence("1999-03-03", "A", "C", "Won WBC welterweight title"), ext = "wikipedia:wikipedia:event:1999-03-03:A:C:A:C";
  assert.deepEqual(applyHistory(db, { kind: "fight_added", targetKey: "x", old: null, new: null, evidence: ev }).ok, true);
  const want = { t: "WBC World Welterweight Champion", m: null, w: "Welterweight", o: "World Boxing Council" };
  assert.deepEqual(title(ext), want);
  db.prepare("UPDATE bouts SET title = NULL, title_org_id = NULL WHERE external_id = ?").run(ext); // as stored before this round
  keep("A v C, 1999-03-03 (Reno)", ev);
  assert.deepEqual(fillRecordTitles(db, acc), { set: 1, unclear: [] });
  assert.deepEqual(title(ext), want);
  assert.equal(fillRecordTitles(db, acc).set, 0);
});

test("the supplier's copy of the fight gets them, unless it has a correction of its own; a waiting proposal gives nothing", () => {
  const ev = evidence("2001-05-04", "B", "C", "Retained WBC welterweight title"); // a day off the supplier's date
  keep("B v C, 2001-05-04 (Reno)", ev, "pending");
  assert.equal(fillRecordTitles(db, acc).set, 0);
  acc.exec("UPDATE proposals SET status = 'approved'");
  assert.equal(fillRecordTitles(db, acc, new Set(["S1-b"])).set, 0);
  assert.equal(fillRecordTitles(db, acc).set, 1);
  assert.deepEqual(title("S1-b"), { t: "WBC World Welterweight Champion", m: null, w: "Welterweight", o: "World Boxing Council" });
  assert.equal(fillRecordTitles(db, null).set, 0);
});

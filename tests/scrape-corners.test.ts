import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { cornerChanges } from "../lib/scrape/corners";
import { applyDatedTeam } from "../lib/watch/news-team";

const boxers: Record<string, string> = { "Ryan Garcia": "g", "Anthony Joshua": "j", "Canelo Alvarez": "c" };
const isBoxer = (words: string) => { const hit = Object.keys(boxers).filter((n) => words.includes(n)); return hit.length === 1 ? boxers[hit[0]] : null; };
const read = (s: string) => cornerChanges(s, isBoxer).map((c) => [c.fighter, c.trainer, c.action]);

test("trainer changes: hired, linked up with, split with; rumours and other people are not read", () => {
  assert.deepEqual(read("Ryan Garcia has hired Derrick James as his new trainer ahead of the rematch."), [["g", "Derrick James", "start"]]);
  assert.deepEqual(read("Anthony Joshua has linked up with trainer Ben Davison for his next fight."), [["j", "Ben Davison", "start"]]);
  assert.deepEqual(read("Canelo Alvarez has split with long-time trainer Eddy Reynoso."), [["c", "Eddy Reynoso", "end"]]);
  assert.deepEqual(read("Ryan Garcia could hire Derrick James as his new trainer."), [], "a rumour");
  assert.deepEqual(read("Ryan Garcia has hired Derrick James, a promoter."), [], "not called trainer or coach next to the name");
  assert.deepEqual(read("Teofimo Lopez has hired Derrick James as his new trainer."), [], "not a boxer we hold");
  assert.deepEqual(read("Ryan Garcia and Anthony Joshua have hired Derrick James as their trainer."), [], "two boxers: neither");
});

test("an approved trainer change fills a missing date, adds a stint, never overwrites a date", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT); CREATE TABLE people (id INTEGER PRIMARY KEY, external_id TEXT, slug TEXT, name TEXT);
    CREATE TABLE team_stints (id INTEGER PRIMARY KEY, boxer_id INT, role TEXT, person_id INT, org_id INT, start_date TEXT, end_date TEXT, source TEXT, source_url TEXT, note TEXT);
    INSERT INTO boxers VALUES (1, 'g', 'Ryan Garcia'); INSERT INTO people VALUES (1, 'wikipedia:derrick james', 'derrick-james', 'Derrick James');
    INSERT INTO team_stints VALUES (1, 1, 'head_trainer', 1, NULL, NULL, NULL, 'Wikipedia', NULL, 'named');`);
  const p = (action: string, date: string, trainer = "Derrick James") => ({ kind: action === "start" ? "team_dated" : "team_ended", targetKey: "k", old: null, new: null, evidence: { quote: "q", apply: { boxerExternalId: "g", trainer, action, date, url: "https://x.com/a", site: "X" } } });
  assert.deepEqual(applyDatedTeam(db, p("start", "2023-05-01")), { ok: true, changed: true });
  assert.equal((db.prepare("SELECT start_date s FROM team_stints WHERE id = 1").get() as { s: string }).s, "2023-05-01", "the undated stint got its start");
  assert.deepEqual(applyDatedTeam(db, p("start", "2023-05-01")), { ok: true, changed: false }, "twice is once");
  applyDatedTeam(db, p("start", "2024-02-01"));
  assert.equal((db.prepare("SELECT COUNT(*) n FROM team_stints").get() as { n: number }).n, 2, "a second spell is a new stint, the first date stays");
  applyDatedTeam(db, p("start", "2025-01-01", "Joe Goossen"));
  assert.ok(db.prepare("SELECT 1 FROM people WHERE name = 'Joe Goossen'").get(), "a trainer we did not hold is added");
  assert.equal(applyDatedTeam(db, { ...p("start", "2025"), evidence: { apply: { boxerExternalId: "g", trainer: "X Y", action: "start", date: "2025" } } }).ok, false);
});

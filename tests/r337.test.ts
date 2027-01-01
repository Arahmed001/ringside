import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { historySource, shownAsAnother } from "../lib/watch/history";
import { applyFightCorrections, correctionProblems, type FightCorrection } from "../lib/fight-corrections";
import type { RecordRow } from "../lib/watch/results";

/** Round 337: an article's cell that links one fighter and shows another's name; a card from Wikipedia under a corrected date; a fight taken away. */
const row = (opponent: string): RecordRow => ({ date: "1915-08-10", result: "win", opponent, method: "KO", round: 8, scheduled: 12, quote: "" });
const b = (name: string, aliases: string[] = [], nickname: string | null = null, title: string | null = name) => ({ name, aliases, nickname, title });
test("a cell showing another person's name is told from a nickname or a spelling", () => {
  assert.equal(shownAsAnother(row("Sandy Ferguson"), b("Sam Langford")), true);
  for (const [shown, x] of [["Kenny Norton", b("Ken Norton")], ["Prince Naseem", b("Naseem Hamed")], ["Cassius Clay", b("Muhammad Ali", ["Cassius Clay"])], ["Ted 'Kid' Lewis", b("Ted \"Kid\" Lewis")], ["Derevyenchenko", b("Sergiy Derevyanchenko")], ["Dwight Braxton", b("Dwight Muhammad Qawi")]] as const) assert.equal(shownAsAnother(row(shown), x), false, shown);
});

const page = (r: string[]) => `==Professional boxing record==\n{| class="wikitable"\n! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes\n|-\n${r.join("\n|-\n")}\n|}`;
const line = (res: string, cell: string, date: string) => `| 1 || ${res} || 1–0 || align=left|${cell} || KO || 8 (12) || ${date} || align=left|Boston, Massachusetts, US ||`;
function world() {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, birth_year INT, weight_class TEXT, rating REAL DEFAULT 1500);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);
    INSERT INTO boxers (id, external_id, slug, name, wikipedia_title, birth_year, weight_class, rating) VALUES (1,'f1','sam-mcvey','Sam McVey','Sam McVey',1884,'Heavyweight',NULL),(2,'f2','sam-langford','Sam Langford','Sam Langford',1886,'Heavyweight',NULL);`);
  return d;
}
async function propose(d: DatabaseSync, mcvey: string[], langford: string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r337-"));
  for (const [p, t] of [["Sam_McVey", page(mcvey)], ["Sam_Langford", page(langford)]]) fs.writeFileSync(path.join(dir, `${p}.json`), JSON.stringify({ page: p, revision: "1", wikitext: t }));
  return historySource.run!({ main: d, log: () => {}, fetch: { gapMs: 0, cacheDir: dir } } as never);
}
const other = line("Win", "[[Joe Jeannette]]", "1 Jan 1914");
test("the slip is refused, unless the linked fighter's own article has the fight", async () => {
  const slip = line("Win", "[[Sam Langford|Sandy Ferguson]]", "Aug 10, 1915");
  const no = await propose(world(), [slip], [other]);
  assert.equal(no.changes.length, 0);
  assert.match(no.refused.map((r) => r.reason).join(), /shows Sandy Ferguson and links Sam Langford/);
  assert.equal((await propose(world(), [slip], [line("Loss", "[[Sam McVey]]", "Aug 10, 1915")])).changes.length, 1);
  assert.equal((await propose(world(), [line("Win", "[[Sam Langford]]", "Aug 10, 1915")], [other])).changes.length, 1, "a plain link stays enough");
});

const ID = (d: string) => `wikipedia:event:${d}:f1:f2`, BOUT = (d: string) => `wikipedia:${ID(d)}:f1:f2`;
const put = (d: DatabaseSync, id: number, date: string) => { d.prepare("INSERT INTO events (id, external_id, name, date) VALUES (?,?,'A vs. B',?)").run(id, ID(date), date); d.prepare("INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, winner_id, method) VALUES (?,?,?,1,2,1,'KO')").run(id, BOUT(date), id); };
const by = { reason: "a slip in the article", decided: "owner, 2027-01-01", source: "https://example.org/" };
test("two wrong dates: one copy goes with its card, the other's card is dated right, and neither article brings the fight back", async () => {
  const d = world(); put(d, 1, "1915-08-10"); put(d, 2, "1915-08-20");
  const list: FightCorrection[] = [{ drop: BOUT("1915-08-20"), keep: BOUT("1915-08-10"), ...by }, { cardDate: ID("1915-08-10"), from: "1915-08-10", to: "1915-08-02", ...by }];
  for (const c of list) assert.deepEqual(correctionProblems(c), []);
  const r = applyFightCorrections(d, list);
  assert.deepEqual([r.dropped, r.cardsRedated, r.waiting], [1, 1, []]);
  assert.deepEqual(d.prepare("SELECT date FROM events").all().map((e) => e.date), ["1915-08-02"]);
  const again = await propose(d, [line("Win", "[[Sam Langford]]", "Aug 10, 1915")], [line("Loss", "[[Sam McVey]]", "Aug 20, 1915")]);
  assert.deepEqual(again.changes.map((c) => c.label), []);
  assert.equal(applyFightCorrections(d, list).dropped, 0, "safe to run again");
});
test("a fight with the wrong fighter goes with its card; only Wikipedia's can", () => {
  const d = world(); put(d, 1, "1915-08-10"); put(d, 2, "1915-06-29");
  const c: FightCorrection = { remove: BOUT("1915-08-10"), ...by };
  assert.deepEqual(correctionProblems(c), []);
  assert.ok(correctionProblems({ ...c, remove: "bda-b-69dfb722d24bc2b53af9c7b4" }).length);
  assert.ok(correctionProblems({ ...c, source: undefined }).length);
  const r = applyFightCorrections(d, [c]);
  assert.deepEqual([r.removed, r.touched], [1, [1, 2]]);
  assert.deepEqual(d.prepare("SELECT id FROM events").all().map((e) => e.id), [2]);
});

import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tempDb } from "./helpers";

/**
 * Round 270: the fighters' own articles fetched first for the open rows (1, 4); the audit counts fights far from both fighters' divisions (2); a load marks
 * the ones it adds, listed first (3); a fight's page tells administrators (5). The test is one database-only part (lib/division-far.ts) all of them share.
 */
const cleanup = tempDb("r270");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r270-"));
after(() => { cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

/** Mayweather v Castillo I held at Light Heavyweight among their Lightweight fights; Al One v Bo Two at Lightweight like their others. */
function world() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT, weight_class TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT); CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INTEGER, red_id INTEGER, blue_id INTEGER, weight_class TEXT, status TEXT, external_id TEXT);
    CREATE TABLE ingest_runs (id INTEGER PRIMARY KEY, at TEXT); CREATE TABLE ingest_issues (run_id INTEGER, severity TEXT, code TEXT, entity TEXT, ref TEXT, message TEXT);
    INSERT INTO boxers VALUES (1, 'Floyd Mayweather', 'Floyd Mayweather Jr.', 'Welterweight'), (2, 'José Luis Castillo', 'José Luis Castillo', 'Welterweight'), (3, 'Al One', 'Al One', NULL), (4, 'Bo Two', NULL, NULL);`);
  const fight = (id: number, date: string, r: number, b: number, wc: string) => { db.prepare("INSERT INTO events VALUES (?, ?)").run(id, date); db.prepare("INSERT INTO bouts VALUES (?, ?, ?, ?, ?, NULL, ?)").run(id, id, r, b, wc, `x${id}`); };
  fight(1, "2002-04-20", 1, 2, "Light Heavyweight");
  let n = 10; for (const who of [1, 2]) for (const d of ["2001-05-01", "2001-11-01", "2003-01-01"]) fight(n++, d, who, who === 1 ? 3 : 4, "Lightweight");
  fight(2, "2002-06-01", 3, 4, "Lightweight");
  return db;
}

test("the shared test: every fight, a load's own fights, or one fight's page give the same answer", async () => {
  const { farDivisionFights, farDivisionOf } = await import("../lib/division-far");
  const db = world();
  assert.deepEqual(farDivisionFights(db).fights.map((f) => [f.id, f.wc, f.likely, f.ext]), [[1, "Light Heavyweight", "Lightweight", "x1"]]);
  assert.deepEqual(farDivisionFights(db, new Set([2])).fights, [], "only the ids given");
  assert.deepEqual(farDivisionOf(db, 1)?.usual, ["Lightweight", "Lightweight"]);
  assert.equal(farDivisionOf(db, 2), null);
  assert.equal(farDivisionOf(db, 999), null);
});

test("3. a load marks the fights it adds far from both fighters' divisions; the check lists those first", async () => {
  const { freshDivisionRefs, DIVISION_ISSUE } = await import("../lib/division-far");
  const { checkDivisions } = await import("../lib/division-check");
  const db = world();
  db.exec(`INSERT INTO ingest_runs VALUES (1, '2026-12-01'), (2, '2026-12-25'); INSERT INTO ingest_issues VALUES (1, 'warning', '${DIVISION_ISSUE}', 'bout', 'old', 'x'), (2, 'warning', '${DIVISION_ISSUE}', 'bout', 'x1', 'x');`);
  assert.deepEqual([...freshDivisionRefs(db)], ["x1"], "the last run's only");
  const r = checkDivisions(db, path.join(tmp, "none"));
  assert.deepEqual(r.listed.map((x) => [x.boutId, x.fresh]), [[1, true]]);
  const ing = src("lib/ingest.ts");
  assert.match(ing, /added = boutIds\.filter\(\(id\) => id > lastBout\)/, "a fight already held keeps its division: only the added ones");
  assert.match(ing, /farDivisionFights\(db, new Set\(added\)\)/);
  assert.match(ing, /severity: "warning", code: DIVISION_ISSUE, entity: "bout", ref: f\.ext/);
  assert.match(src("components/RetirementCheck.tsx"), /t\("New in the last load"\)/);
});

test("2. the audit counts fights held far from both fighters' divisions: a warning, never a failure", async () => {
  const { auditDatabase } = await import("../lib/vendor-audit");
  const main: DatabaseSync = await (await import("../lib/db")).getDb();
  const c = auditDatabase(main, "2026-12-25").find((x) => x.id === "fight-divisions");
  assert.ok(c && (c.level === "pass" || c.level === "warn"), JSON.stringify(c));
  assert.match(src("lib/vendor-audit.ts"), /add\("fight-divisions", far\.fights\.length \? "warn" : "pass"/);
});

test("1 and 4. the fighters' own articles to fetch: corner retirements, then titles, then divisions without a source; cached and missing left out", async () => {
  const { fighterArticlesToFetch } = await import("../lib/fighter-fetch");
  const db = world();
  const cache = path.join(tmp, "c1"); fs.mkdirSync(cache);
  fs.writeFileSync(path.join(cache, "Al_One.json"), "{}");
  const last = { differ: [{ boutId: 2, says: "RTD", round: 6 }], titles: { differ: [{ boutId: 1 }] }, divisions: { listed: [] } } as unknown as import("../lib/stoppage-check").StopReport;
  const r = fighterArticlesToFetch(db, cache, last, new Set(["José Luis Castillo"]));
  assert.deepEqual(r.titles, ["Floyd Mayweather Jr."], "Al One cached, Bo Two without a title, Castillo missing");
  assert.deepEqual(r.why, { corner: 0, titles: 1, division: 0 });
  const r2 = fighterArticlesToFetch(db, cache, null, new Set());
  assert.deepEqual(r2.titles, ["Floyd Mayweather Jr.", "José Luis Castillo"], "no last run: the divisions without a source");
  const s = src("scripts/rtd-check.ts");
  assert.ok(s.indexOf("fighterArticlesToFetch(db, cacheDir") < s.indexOf("const CHECK_REQUESTS = 300;"), "before the fight articles");
  assert.match(s, /fmax > FIGHTER_FETCH_CAP/);
});

test("5. a fight's page tells administrators when its division is likely wrong", () => {
  const n = src("components/DivisionNote.tsx");
  assert.match(n, /if \(me\?\.role !== "admin"\) return null;/);
  assert.match(src("app/[locale]/bouts/[id]/page.tsx"), /farDivisionOf\(db, b\.id\)/);
});

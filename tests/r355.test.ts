import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { makeBoxer, miniFeed, providerOf, tempDb } from "./helpers";

/** Round 355, found rehearsing the vendor's return: our own split profiles stopped the update, a card announced ahead hid the days nobody asked about, a blank gender made women men, and the gate asked whether to undo committed corrections. */
process.env.RINGSIDE_NO_SEED = "1";
const cleanupDb = tempDb("r355");
after(() => cleanupDb());
let db: DatabaseSync;
before(async () => {
  const feed = miniFeed();
  feed.boxers = [{ ...makeBoxer("W"), sex: "female" }, { ...makeBoxer("X"), sex: "female" }, makeBoxer("M")]; feed.events = []; feed.bouts = [];
  db = await (await import("../lib/db")).getDb();
  await (await import("../lib/ingest")).ingest(db, providerOf(feed));
});

test("the profiles our corrections and the online fixtures make do not stop the update; a stranger still does", async () => {
  const { foreignFighters } = await import("../lib/vendor-backfill");
  const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT); INSERT INTO boxers (external_id, name) VALUES ('bda-f-1','A'),('wikidata:Q1','B'),('split:david-torres-2012','C'),('online:boxer:d','D');");
  assert.deepEqual(foreignFighters(d), { total: 4, fromFeed: 4, foreign: 0, example: null });
  d.exec("INSERT INTO boxers (external_id, name) VALUES ('demo-1','Invented')");
  assert.deepEqual([foreignFighters(d).foreign, foreignFighters(d).example], [1, "Invented"]);
});

test("a card announced weeks ahead does not move the start past the last answer", async () => {
  const { updateSince, vendorHeldUntil } = await import("../lib/vendor-backfill");
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, date TEXT, status TEXT);
    INSERT INTO events (external_id, date) VALUES ('bda-e-1','2026-12-12'),('bda-e-2','2027-01-02'),('wikipedia:event:2027-01-03:a:b','2027-01-03');`);
  assert.equal(vendorHeldUntil(d, "2027-01-04"), "2027-01-02", "no record of a run: the vendor's newest past card, not Wikipedia's");
  d.exec(`CREATE TABLE ingest_runs (id INTEGER PRIMARY KEY, at TEXT, provider TEXT);
    INSERT INTO ingest_runs (at, provider) VALUES ('2026-12-19T03:33:45.393Z','boxing-data-api'),('2026-12-28T10:00:00.000Z','research');`);
  assert.equal(vendorHeldUntil(d, "2027-01-04"), "2026-12-18", "the day before it last answered: that day's fights had not finished");
  assert.equal(updateSince(d, "2027-01-04"), "2026-12-04");
  d.exec("INSERT INTO ingest_runs (at, provider) VALUES ('2027-01-04T03:40:00.000Z','boxing-data-api')");
  assert.equal(vendorHeldUntil(d, "2027-01-05"), "2027-01-02", "after an ordinary night the newest card counts again");
});

test("a blank gender keeps what is held, and a new fighter without one is a man until told", async () => {
  const { mapFighter } = await import("../lib/providers/boxing-data-api");
  const notes = new Proxy({} as Record<string, number>, { get: (t, k: string) => t[k] ?? 0 }) as never;
  const sex = (gender: string | null) => mapFighter({ id: "1", name: "Ann Example", gender } as never, notes)?.sex;
  assert.deepEqual([sex("f"), sex("Female"), sex("m"), sex(null), sex("")], ["female", "female", "male", undefined, undefined]);
  const feed = miniFeed(); feed.events = []; feed.bouts = [];
  feed.boxers = [{ ...makeBoxer("W"), sex: undefined }, { ...makeBoxer("X"), sex: "male" }, { ...makeBoxer("N"), sex: undefined }];
  await (await import("../lib/ingest")).ingest(db, providerOf(feed));
  const held = (ext: string) => (db.prepare("SELECT sex FROM boxers WHERE external_id = ?").get(ext) as { sex: string }).sex;
  assert.deepEqual([held("W"), held("X"), held("N")], ["female", "male", "male"], "a feed that does say is still followed");
});

test("what a committed correction decides is not asked; a value it never saw, and the rest, still are", async () => {
  const { decidedBy, dropDecided } = await import("../lib/watch/decided");
  const by = { reason: "", decided: "owner, 2027-01-02" };
  const d = decidedBy([{ female: ["bda-f-1 Ann"], ...by }, { born: "bda-f-2", to: "1988", ...by }, { country: "bda-f-3", to: "Mexico", instead: "Argentina", ...by }, { clear: "bda-f-4", fields: ["height_cm"], ...by }],
    [{ result: "bda-b-1", winner: "draw", method: "DRAW", ...by }, { cardDate: "bda-e-1", from: "2026-01-02", to: "2026-01-01", ...by }, { cardDate: "bda-e-2", from: "2026-01-02", to: "2026-01-01", ...by },
      { titles: "bda-b-2", held: ["WBC A"], is: [], ...by }, { titles: "bda-b-3", held: ["WBC A"], is: [], ...by }] as never);
  const f = (table: string, ext: string, column: string, old: unknown, now: unknown) => ({ table, ext, column, label: ext, old, new: now, kind: old == null ? "fill" : now == null ? "clear" : "replace" });
  const totals = f("boxers", "bda-f-9", "vendor_wins", 3, 4);
  const cs = {
    fields: [f("boxers", "bda-f-1", "sex", "female", "male"), f("boxers", "bda-f-2", "birth_year", 1988, 1990), f("boxers", "bda-f-3", "country", "Mexico", "Argentina"), f("boxers", "bda-f-4", "height_cm", null, 99),
      f("events", "bda-e-1", "date", "2026-01-01", "2026-01-02"), f("bouts", "bda-b-2", "title", null, "WBC A"), f("bouts", "bda-b-2", "title_org_id", null, 2),
      // still questions: another country, a third date, a title the entry never named (with its organisation), and a fighter no entry names
      f("boxers", "bda-f-3", "country", "Mexico", "Peru"), f("events", "bda-e-2", "date", "2026-01-01", "2026-03-01"), f("bouts", "bda-b-3", "title", null, "WBA B"), f("bouts", "bda-b-3", "title_org_id", null, 1), f("boxers", "bda-f-5", "sex", "female", "male")],
    folded: [totals], results: [{ ext: "bda-b-1", totals: [{ boxerExt: "bda-f-9" }] }, { ext: "bda-b-9", totals: [] }], lists: [], passes: {}, touched: {}, newRows: {}, rankings: {},
  };
  const r = dropDecided(cs as never, d);
  assert.equal(r.count, 8);
  assert.deepEqual(r.asked.fields.map((c) => `${c.ext} ${c.column} ${c.new}`), ["bda-f-3 country Peru", "bda-e-2 date 2026-03-01", "bda-b-3 title WBA B", "bda-b-3 title_org_id 1", "bda-f-5 sex male", "bda-f-9 vendor_wins 4"],
    "the career total that rode with the decided result is asked on its own");
  assert.deepEqual([r.asked.results.map((x) => x.ext), r.decided.results.map((x) => x.ext), r.asked.folded.length], [["bda-b-9"], ["bda-b-1"], 0]);
});

test("holding puts a decided value back without asking", async () => {
  const gate = await import("../lib/watch/vendor-gate"), { gateSettings } = await import("../lib/watch/vendor-policy"), { loadFighterCorrections } = await import("../lib/fighter-merge");
  const ext = loadFighterCorrections().flatMap((c) => c.female ?? [])[0].split(" ", 1)[0];
  const feed = miniFeed(); feed.events = []; feed.bouts = [];
  const woman = { ...makeBoxer("W"), externalId: ext, name: "Ann Example" };
  const { ingest } = await import("../lib/ingest");
  feed.boxers = [{ ...woman, sex: "female" }]; await ingest(db, providerOf(feed));
  const lines: string[] = [], hooks = gate.gateHooks({ mode: "hold", settings: gateSettings({}), log: (m) => lines.push(m), baseline: true });
  feed.boxers = [{ ...woman, sex: "male", stance: "Southpaw" }]; await ingest(db, { ...providerOf(feed), fetchOfficialRankings: async () => feed.officialRankings }, { gate: hooks });
  assert.equal((db.prepare("SELECT sex FROM boxers WHERE external_id = ?").get(ext) as { sex: string }).sex, "female");
  assert.match(lines.join("\n"), /1 change\(s\) not asked about/);
  assert.deepEqual(hooks.last()!.fields.map((g) => g.column), ["stance"]);
});

test("vendor:preflight says when the update would refuse to start, and which days a short plan may leave out", async () => {
  const { preflight } = await import("../lib/vendor-preflight");
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT); CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, date TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INTEGER, red_id INTEGER, blue_id INTEGER, method TEXT); CREATE TABLE ingest_runs (id INTEGER PRIMARY KEY, at TEXT, provider TEXT);
    INSERT INTO boxers (external_id, name) VALUES ('demo-1','Invented'); INSERT INTO events (external_id, date) VALUES ('bda-e-1','2026-12-19'); INSERT INTO ingest_runs (at, provider) VALUES ('2026-12-19T03:33:45.393Z','boxing-data-api');`);
  const p = preflight({ db: d, dbFile: "/nowhere/ringside.db", env: { NIGHTLY_SCHEDULE: "03:30" }, status: null, now: new Date("2027-01-02T18:00:00Z"), doctor: [], memory: null });
  assert.deepEqual(p.findings.filter((f) => ["foreign", "gap"].includes(f.id)).map((f) => [f.id, f.level]), [["foreign", "fail"], ["gap", "warn"]]);
  d.exec("INSERT INTO bouts (event_id) VALUES (1)");
  const { cardsByWeek } = await import("../lib/vendor-preflight");
  assert.deepEqual(cardsByWeek(d, "2027-01-04", 4).slice(1), ["2026-12-14: 1 card(s), 1", "2026-12-21: 0 card(s), 0", "2026-12-28: 0 card(s), 0", "2027-01-04: 0 card(s), 0"].map((x) => `  week of ${x} fight(s), 0 with a result`));
  assert.match(p.findings.find((f) => f.id === "gap")!.fix!, /--since 2026-12-19/);
});

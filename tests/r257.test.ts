import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tempDb } from "./helpers";

/**
 * Round 257: an administrator corrects the titles on the line (1), the card's place (2) and the judges' scores (3), from the fight's form or a ticked row of
 * the Retirement rounds check; the fetching asks first for the articles that could settle a question and stops guessing pairs that missed twice (4); the
 * referee from the fight's own article (5).
 */
const cleanup = tempDb("r257");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r257-"));
after(async () => { (await import("../lib/accounts/store")).closeAccountsDb(); cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
const page = (dir: string, title: string, wikitext: string) => fs.writeFileSync(path.join(dir, `${title.replace(/ /g, "_").replace(/[^A-Za-z0-9_-]/g, "_")}.json`), JSON.stringify({ page: title.replace(/ /g, "_"), revision: "1", wikitext }));
const box = (fields: Record<string, string>) => `{{Infobox boxing match\n${Object.entries(fields).map(([k, v]) => `| ${k} = ${v}`).join("\n")}\n}}\n`;
const SRC = "https://en.wikipedia.org/wiki/Some_fight";
const QUOTE = "titles: WBC and The Ring lightweight titles";
const WHY = "From the Retirement rounds check: the summary box.";

async function setup() {
  const main: DatabaseSync = await (await import("../lib/db")).getDb();
  const acc = (await import("../lib/accounts/store")).accountsDb();
  const users = await import("../lib/accounts/users");
  const r = await users.createUser("ada_admin", "a-long-passphrase-for-tests-1", acc);
  if ("error" in r) throw new Error(r.error);
  users.setRole("ada_admin", "admin", acc);
  return { main, acc, C: await import("../lib/accounts/corrections"), admin: { ...r.user, role: "admin" as const } };
}
let ctx: Awaited<ReturnType<typeof setup>> | undefined;
const get = async () => (ctx ??= await setup());
const pick = (main: DatabaseSync, method: string) => main.prepare(`SELECT b.external_id e, b.id, b.red_id r, b.winner_id w, b.title, b.vendor_scores s, b.event_id ev FROM bouts b WHERE b.method = ? AND b.winner_id IS NOT NULL AND b.rounds >= 10 ORDER BY b.id LIMIT 1`).get(method) as { e: string; id: number; r: number; w: number; title: string | null; s: string | null; ev: number };

test("1. titles: an administrator's correction writes the fight's title text, shown with its source, and survives the feed", async () => {
  const { main, acc, C, admin } = await get();
  const b = pick(main, "UD");
  const base = { boutExt: b.e, sourceUrl: SRC, quote: QUOTE, reason: WHY };
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, title: b.title ?? "" }, main, acc), { ok: false, error: "no_change" });
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, title: "x".repeat(161) }, main, acc), { ok: false, error: "value_invalid" });
  const r = C.adminCorrectBout(admin, { ...base, title: "WBC and The Ring lightweight titles" }, main, acc);
  assert.ok(r.ok && r.fields.join() === "title", JSON.stringify(r));
  C.applyCorrections(main, acc);
  assert.equal((main.prepare("SELECT title FROM bouts WHERE id = ?").get(b.id) as { title: string }).title, "WBC and The Ring lightweight titles");
  // the feed writes its own title again: the correction goes back in
  main.prepare("UPDATE bouts SET title = 'WBC World Lightweight Champion' WHERE id = ?").run(b.id);
  C.applyCorrections(main, acc);
  assert.equal((main.prepare("SELECT title FROM bouts WHERE id = ?").get(b.id) as { title: string }).title, "WBC and The Ring lightweight titles");
  assert.ok(C.boutPageNotes(main, b.id, acc).some((n) => n.field === "title" && n.reason === WHY));
  assert.deepEqual(C.FIELDS.bout.includes("title"), false, "not in the public report form");
});

test("2. place: the card's venue, city and country, one correction; a box ending in a state or county keeps the held country", async () => {
  const { main, acc, C, admin } = await get();
  const b = pick(main, "UD");
  const r = C.adminCorrectBout(admin, { boutExt: b.e, venue: "LG Arena", city: "Solihull", country: "England", sourceUrl: SRC, quote: "location: LG Arena, Solihull, West Midlands", reason: WHY }, main, acc);
  assert.ok(r.ok && r.fields.join() === "place", JSON.stringify(r));
  C.applyCorrections(main, acc);
  assert.deepEqual({ ...(main.prepare("SELECT venue, city, country FROM events WHERE id = ?").get(b.ev) as object) }, { venue: "LG Arena", city: "Solihull", country: "England" });
  assert.equal(C.currentValue(main, "bout", b.e, "place"), "LG Arena|Solihull|England");
  // only the city given: the rest as held
  assert.deepEqual(C.adminCorrectBout(admin, { boutExt: b.e, city: "Solihull", sourceUrl: SRC, quote: "location: LG Arena, Solihull", reason: WHY }, main, acc), { ok: false, error: "no_change" });
  // the check: a box ending in a county keeps the card's country; one whose fighters are another fight's is not read
  const { checkStoppages, boxIsThisFight } = await import("../lib/stoppage-check");
  const { forgetFightIndex } = await import("../lib/rtd-check");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT, external_id TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, date TEXT, name TEXT, venue TEXT, city TEXT, country TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, winner_id INTEGER, method TEXT, end_round INTEGER, rounds INTEGER, status TEXT, title TEXT, vendor_scores TEXT);
    INSERT INTO boxers VALUES (1, 'Kell Brook', 'Kell_Brook', 'K'), (2, 'Michael Jennings', NULL, 'J'), (3, 'Andre Berto', 'Andre_Berto', 'B'), (4, 'Steve Forbes', NULL, 'F');
    INSERT INTO events VALUES (1, 'e1', '2010-09-18', 'a', 'LG Arena', 'Birmingham', 'England'), (2, 'e2', '2008-09-27', 'b', NULL, 'Carson', 'United States');
    INSERT INTO bouts VALUES (1, 'a', 1, 1, 2, 1, 'TKO', 5, 12, NULL, NULL, NULL), (2, 'b', 2, 3, 4, 3, 'UD', 12, 12, NULL, 'WBC World Welterweight Champion', NULL);`);
  const dir = path.join(tmp, "p"); fs.mkdirSync(dir);
  page(dir, "Kell Brook vs. Michael Jennings", box({ "fight date": "September 18, 2010", fighter1: "[[Kell Brook]]", fighter2: "Michael Jennings", titles: "[[WBO]] Inter-Continental welterweight title|location=LG Arena", location: "LG Arena, Solihull, West Midlands" }));
  page(dir, "Andre Berto vs. Steve Forbes", box({ "fight date": "September 27, 2008", fighter1: "[[Shane Mosley]]", fighter2: "[[Ricardo Mayorga]]", titles: "WBA Inter-Continental light middleweight title" }));
  forgetFightIndex(dir);
  const s = checkStoppages(db, dir);
  assert.deepEqual(s.place!.differ.map((f) => f.set), [{ venue: "LG Arena", city: "Solihull", country: "England" }], "West Midlands is no country");
  assert.deepEqual(s.titles!.differ.map((f) => [f.boutId, f.set?.title]), [[1, "WBO Inter-Continental welterweight title"]], "the run-on field is cut; Berto v Forbes's box is the main event's");
  assert.equal(boxIsThisFight(box({ fighter1: "[[Shane Mosley]]", fighter2: "[[Ricardo Mayorga]]" }), "Andre Berto", "Steve Forbes"), false);
});

test("3. scores: red's first, written only on a decision, and the cards must tell the result held", async () => {
  const { main, acc, C, admin } = await get();
  const b = main.prepare("SELECT b.external_id e, b.id, b.red_id r, b.winner_id w FROM bouts b WHERE b.method = 'UD' AND b.winner_id IS NOT NULL AND b.rounds = 12 ORDER BY b.id DESC LIMIT 1").get() as { e: string; id: number; r: number; w: number };
  const base = { boutExt: b.e, sourceUrl: SRC, quote: "with scores of 116–112, 115–113 and 117–111", reason: WHY };
  const redWon = b.w === b.r;
  const right = redWon ? "116-112, 115-113, 117-111" : "112-116, 113-115, 111-117", wrong = redWon ? "112-116, 113-115, 111-117" : "116-112, 115-113, 117-111";
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, scores: wrong }, main, acc), { ok: false, error: "method_mismatch" }, "written the wrong way round");
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, scores: "116-112, 115" }, main, acc), { ok: false, error: "value_invalid" });
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, scores: "200-100, 115-113, 117-111" }, main, acc), { ok: false, error: "value_invalid" }, "more than ten a round");
  const r = C.adminCorrectBout(admin, { ...base, scores: right }, main, acc);
  assert.ok(r.ok && r.fields.join() === "scores", JSON.stringify(r));
  C.applyCorrections(main, acc);
  assert.deepEqual(JSON.parse((main.prepare("SELECT vendor_scores s FROM bouts WHERE id = ?").get(b.id) as { s: string }).s), right.split(", "));
  assert.deepEqual(C.parseScoreList("115–113; 116-112 / 114 : 114"), ["115-113", "116-112", "114-114"]);
  const stop = main.prepare("SELECT external_id e FROM bouts WHERE method = 'KO' LIMIT 1").get() as { e: string };
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, boutExt: stop.e, scores: "10-9, 10-9, 10-9" }, main, acc), { ok: false, error: "method_mismatch" }, "a knockout has no cards");
  // the check page ticks these rows and opens the form filled in; the form sends them only when changed
  const page_ = src("components/RetirementCheck.tsx"), form = src("components/FightCorrection.tsx");
  assert.match(page_, /listBody\(f, key/);
  assert.match(form, /v !== held\[k\]/);
  assert.match(src("app/api/review/correct/route.ts"), /scores: text\(b\.scores\)/);
});

test("4. fetching: open questions first, and a pair that missed twice is not guessed again", async () => {
  const { fightArticlesToFetch } = await import("../lib/rtd-check");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INTEGER, red_id INTEGER, blue_id INTEGER, method TEXT, end_round INTEGER, status TEXT, title TEXT, vendor_scores TEXT, rounds INTEGER);
    INSERT INTO boxers VALUES (1, 'Al Able', 'A'), (2, 'Bo Baker', 'B'), (3, 'Cy Cole', 'C'), (4, 'Di Dunn', 'D'), (5, 'Ed Eve', 'E'), (6, 'Fa Fox', 'F');
    INSERT INTO events VALUES (1, '2020-01-01'), (2, '2021-01-01'), (3, '2022-01-01'), (4, '2019-01-01');
    -- a newer fight with no open question (a decision with scores), an older knockout (open), and a pair whose first fight's titles both missed
    INSERT INTO bouts VALUES (1, 3, 1, 2, 'UD', 12, NULL, 'WBC', '["115-113"]', 12), (2, 1, 3, 4, 'KO', 3, NULL, 'WBC', NULL, 12), (3, 4, 5, 6, 'UD', 12, NULL, 'WBA', NULL, 12), (4, 2, 5, 6, 'UD', 12, NULL, 'WBA', NULL, 12);`);
  const dir = path.join(tmp, "f"); fs.mkdirSync(dir);
  const counts: { linked: number; dropped?: number } = { linked: 0 };
  const out = fightArticlesToFetch(db, dir, new Set(["Ed Eve vs. Fa Fox", "Fa Fox vs. Ed Eve"]), 100, counts);
  assert.deepEqual(out, ["Cy Cole vs. Di Dunn", "Di Dunn vs. Cy Cole", "Al Able vs. Bo Baker", "Bo Baker vs. Al Able"], "the knockout before the newer decision that has scores; Eve v Fox II not guessed");
  assert.equal(counts.dropped, 2);
});

test("5. the referee from the fight's own article: proposed where none is held, a person added once, put back after a load", async () => {
  const { refereeIn, readReferees, refereeChanges, applyReferee, REFEREE_SOURCE_ID } = await import("../lib/watch/fight-referee");
  const { forgetFightIndex } = await import("../lib/rtd-check");
  assert.deepEqual(refereeIn(box({ referee: "[[Mark Nelson (boxing referee)|Mark Nelson]]" }))?.name, "Mark Nelson");
  assert.deepEqual(refereeIn(box({ referee: "[[Kenny Bayless]]" }))?.article, "Kenny Bayless");
  assert.equal(refereeIn(box({ referee: "[[Joe Cortez]] and [[Kenny Bayless]]" })), null, "two names");
  assert.equal(refereeIn("Referee [[Joe Cortez]] stopped it in the fifth. In the rematch, referee [[Kenny Bayless]] waved it off.")?.name, "Joe Cortez", "the rematch's sentence is not read");
  assert.equal(refereeIn("Referee [[Joe Cortez]] stopped it. Later referee [[Kenny Bayless]] said so.")?.name, undefined, "two referees: none");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, method TEXT, status TEXT);
    CREATE TABLE people (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT UNIQUE, name TEXT, country TEXT, wikidata_id TEXT);
    CREATE TABLE officials (bout_id INTEGER, role TEXT, person_id INTEGER, seat INTEGER);
    INSERT INTO boxers VALUES (1, 'Tyson Fury', 'Tyson_Fury'), (2, 'Oleksandr Usyk', 'Oleksandr_Usyk');
    INSERT INTO events VALUES (1, '2024-05-18');
    INSERT INTO bouts VALUES (1, 'bout-1', 1, 2, 1, 'SD', NULL);
    INSERT INTO people VALUES (9, 'x', 'mark-nelson', 'Someone Else', NULL, NULL);`);
  const dir = path.join(tmp, "r"); fs.mkdirSync(dir);
  page(dir, "Tyson Fury vs. Oleksandr Usyk", box({ "fight date": "May 18, 2024", fighter1: "[[Tyson Fury]]", fighter2: "[[Oleksandr Usyk]]", referee: "[[Mark Nelson (boxing referee)|Mark Nelson]]" }));
  forgetFightIndex(dir);
  const run = readReferees(db, dir);
  assert.equal(run.missing.length, 1);
  const c = refereeChanges(run).changes[0];
  assert.equal(c.targetKey, "referee|1");
  assert.deepEqual(applyReferee(db, { kind: c.kind, evidence: c.evidence }), { ok: true, changed: true });
  const p = db.prepare("SELECT p.name, p.slug, p.external_id e FROM officials o JOIN people p ON p.id = o.person_id WHERE o.bout_id = 1 AND o.role = 'referee'").get() as { name: string; slug: string; e: string };
  assert.deepEqual({ ...p }, { name: "Mark Nelson", slug: "mark-nelson-2", e: "wikipedia:mark-nelson-2" }, "a new person, whose address does not take another's");
  assert.deepEqual(applyReferee(db, { kind: c.kind, evidence: c.evidence }), { ok: true, changed: false });
  assert.equal(readReferees(db, dir).agree.length, 1);
  assert.match(src("lib/watch/run.ts"), /refereeSource\]/);
  assert.match(src("lib/ingest.ts"), /replayReferees/);
  assert.equal(REFEREE_SOURCE_ID, "wikipedia:referee");
});

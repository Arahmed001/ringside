import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tempDb } from "./helpers";

/**
 * Round 269: fights held in a division far from both fighters' own, listed and corrected from a source outside the site (1); the words that gave the
 * distance of a fight proposed from its own article, shown in the queue (3); known ring names, so a box naming the fighter's own first name is read (4);
 * the scores line says whose cards look wrong (5).
 */
const cleanup = tempDb("r269");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r269-"));
after(async () => { (await import("../lib/accounts/store")).closeAccountsDb(); cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

test("1a. a division is listed when it is far from both fighters' own, and not when a fighter's profile keeps it", async () => {
  const { usualDivision, farDivision } = await import("../lib/division-check");
  const fights = (wcs: string[]) => wcs.map((wc, i) => ({ id: i + 10, date: `2002-0${(i % 9) + 1}-01`, wc }));
  assert.equal(usualDivision(fights(["Lightweight", "Lightweight", "Super Featherweight"]), 99, "2002-06-01"), "Lightweight");
  assert.equal(usualDivision(fights(["Lightweight"]), 99, "2002-06-01"), null, "one other fight: not enough");
  assert.equal(usualDivision(fights(["Lightweight", "Welterweight"]), 99, "2002-06-01"), null, "a tie: none");
  assert.equal(farDivision("Light Heavyweight", "Lightweight", "Lightweight"), "Lightweight");
  assert.equal(farDivision("Light Heavyweight", "Lightweight", "Super Lightweight"), "Super Lightweight", "the heavier of two neighbours");
  assert.equal(farDivision("Super Lightweight", "Lightweight", "Lightweight"), null, "one away: a catchweight, not listed");
  assert.equal(farDivision("Light Heavyweight", "Lightweight", "Welterweight"), null, "the fighters' own two apart: not settled");
  assert.equal(farDivision("Lightweight", "Light Heavyweight", "Light Heavyweight", ["Lightweight", "Bantamweight"]), null, "Pauldo: a lightweight's mislabelled fights outnumber the right one");
  assert.equal(farDivision("Light Heavyweight", "Lightweight", "Lightweight", ["Welterweight", "Welterweight"]), "Lightweight", "a profile keeps the latest division (Mayweather, Castillo)");
});

test("1b. the check: a source outside the site (the fight's box) makes a row tickable; a source giving the held division drops it", async () => {
  const { checkDivisions } = await import("../lib/division-check");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT, weight_class TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT); CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INTEGER, red_id INTEGER, blue_id INTEGER, weight_class TEXT, status TEXT, external_id TEXT);
    INSERT INTO boxers VALUES (1, 'Floyd Mayweather', NULL, 'Welterweight'), (2, 'José Luis Castillo', NULL, 'Welterweight'), (3, 'Al One', NULL, NULL), (4, 'Bo Two', NULL, NULL);`);
  const fight = (id: number, date: string, r: number, b: number, wc: string) => { db.prepare("INSERT INTO events VALUES (?, ?)").run(id, date); db.prepare("INSERT INTO bouts VALUES (?, ?, ?, ?, ?, NULL, ?)").run(id, id, r, b, wc, `x${id}`); };
  fight(1, "2002-04-20", 1, 2, "Light Heavyweight");
  let n = 10; for (const who of [1, 2]) for (const d of ["2001-05-01", "2001-11-01", "2003-01-01"]) fight(n++, d, who, 3, "Lightweight");
  fight(2, "2002-06-01", 3, 4, "Heavyweight"); // Al One and Bo Two: lighter, but a box gives the held division
  for (const who of [3, 4]) for (const d of ["2001-05-02", "2001-11-02"]) fight(n++, d, who, who === 3 ? 4 : 3, "Lightweight");
  const cache = path.join(tmp, "c1"); fs.mkdirSync(cache);
  const box = (one: string, two: string, titles: string, date: string) => JSON.stringify({ wikitext: `{{Infobox boxing match\n| fighter1 = ${one}\n| fighter2 = ${two}\n| date = ${date}\n| titles = ${titles}\n}}\n${one} fought ${two} on ${date}.` });
  fs.writeFileSync(path.join(cache, "Floyd_Mayweather_vs__Jos__Luis_Castillo.json"), box("Floyd Mayweather", "José Luis Castillo", "[[World Boxing Council|WBC]] and vacant [[The Ring (magazine)|The Ring]] lightweight titles", "April 20, 2002"));
  fs.writeFileSync(path.join(cache, "Al_One_vs__Bo_Two.json"), box("Al One", "Bo Two", "WBA heavyweight title", "June 1, 2002"));
  const r = checkDivisions(db, cache);
  const m = r.listed.find((x) => x.boutId === 1)!;
  assert.deepEqual([m.held, m.likely, m.source?.division, m.source?.from], ["Light Heavyweight", "Lightweight", "Lightweight", "the article's box (titles)"]);
  assert.match(m.source!.quote, /^titles = WBC and vacant The Ring lightweight titles$/);
  assert.equal(r.listed.some((x) => x.boutId === 2), false);
  assert.equal(r.backed, 1, "the box gives Heavyweight: the site is right");
});

test("1c. an administrator corrects a fight's division from a source; it goes back in after the feed, and only a canonical name is taken", async () => {
  const main: DatabaseSync = await (await import("../lib/db")).getDb();
  const acc = (await import("../lib/accounts/store")).accountsDb();
  const users = await import("../lib/accounts/users");
  const u = await users.createUser("dee_admin", "a-long-passphrase-for-tests-1", acc);
  if ("error" in u) throw new Error(u.error);
  users.setRole("dee_admin", "admin", acc);
  const C = await import("../lib/accounts/corrections");
  const admin = { ...u.user, role: "admin" as const };
  const b = main.prepare("SELECT external_id e, id, weight_class wc FROM bouts WHERE method = 'UD' AND weight_class <> 'Lightweight' ORDER BY id LIMIT 1").get() as { e: string; id: number; wc: string };
  const base = { boutExt: b.e, sourceUrl: "https://en.wikipedia.org/wiki/Some_fight", quote: "titles = WBC lightweight title", reason: "From the Retirement rounds check: the box." };
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, division: "Featherweight-ish" }, main, acc), { ok: false, error: "value_invalid" });
  assert.deepEqual(C.adminCorrectBout(admin, { ...base, division: b.wc }, main, acc), { ok: false, error: "no_change" });
  const r = C.adminCorrectBout(admin, { ...base, division: "lightweight" }, main, acc);
  assert.ok(r.ok && r.fields.join() === "weight_class", JSON.stringify(r));
  C.applyCorrections(main, acc);
  const wc = () => (main.prepare("SELECT weight_class w FROM bouts WHERE id = ?").get(b.id) as { w: string }).w;
  assert.equal(wc(), "Lightweight");
  main.prepare("UPDATE bouts SET weight_class = 'Light Heavyweight' WHERE id = ?").run(b.id); // the feed's own again
  C.applyCorrections(main, acc);
  assert.equal(wc(), "Lightweight");
  assert.ok((C.ADMIN_BOUT_FIELDS as readonly string[]).includes("weight_class"));
  assert.equal(C.FIELDS.bout.includes("weight_class"), false, "not in the public report form");
  assert.match(src("app/api/review/correct/route.ts"), /division: text\(b\.division\)/);
  assert.match(src("components/FightCorrection.tsx"), /const DETAILS = \["title", "venue", "city", "country", "scores", "division"\] as const;/);
});

test("1d. the page: rows with a source are ticked together, citing the source; the rest open the form with the likely division", async () => {
  const { divisionRow, divisionBody, divisionLink } = await import("../components/RetirementCheck");
  const f = { boutId: 7, date: "2002-04-20", red: "A", blue: "B", held: "Light Heavyweight", usual: ["Lightweight", "Lightweight"] as [string, string], likely: "Lightweight",
    source: { division: "Lightweight", url: "https://en.wikipedia.org/wiki/A_vs._B", quote: "titles = WBC lightweight title", from: "the article's box (titles)" } };
  assert.deepEqual(divisionBody(f).division, "Lightweight");
  assert.match(divisionBody(f).reason, /the site held Light Heavyweight, far from both fighters' own \(Lightweight, Lightweight\)/);
  assert.equal(divisionRow(f)?.article, "A vs. B");
  assert.equal(divisionRow({ ...f, source: undefined }), null);
  assert.match(src("scripts/rtd-check.ts"), /kept\.has\(siteRightKey\("division", f\.boutId, f\.source\.division\)\)/, "kept as the site has it: left out");
  assert.ok(((await import("../lib/site-right")).SITE_RIGHT_QUESTIONS as readonly string[]).includes("division"));
  assert.equal(new URL(divisionLink({ ...f, source: undefined, likely: "Super Lightweight" }), "https://x").searchParams.get("division"), "Super Lightweight");
});

test("3. a fight proposed from its own article carries the words that gave the distance, and the queue shows them", async () => {
  const { scheduledWords } = await import("../lib/watch/fight-articles");
  assert.deepEqual(scheduledWords("'''Bradley''' wins via 12-round '''[[split decision]]''' (113–115)", ""), { rounds: 12, words: "result: Bradley wins via 12-round split decision (113–115)" });
  const w = scheduledWords("Tszyu wins via 3rd-round TKO", "Tszyu met Judah in Las Vegas. The bout was scheduled for twelve rounds. Tszyu won.");
  assert.deepEqual(w, { rounds: 12, words: "The bout was scheduled for twelve rounds." });
  assert.match(src("lib/watch/fight-articles.ts"), /roundsFrom: "the article's text", roundsQuote: roundsWords/);
  const q = src("components/UpdateQueue.tsx");
  assert.match(q, /ev\.corroboration === "the fight's own article only \(the distance from its text\)"/);
  assert.match(q, /ev\.divisionFrom === "both fighters' weights in the article's box"/);
});

test("4. known ring names: a box naming the fighter's own first name is read; nothing else is let through", async () => {
  const { givenFits, knownRingName } = await import("../lib/fight-infobox");
  for (const [box, name, sur] of [["james douglas", "buster douglas", "douglas"], ["pipino cuevas", "jose cuevas", "cuevas"], ["juan molina", "john john molina", "molina"], ["luis ramon campas", "yori boy campas", "campas"], ["ronald wright", "winky wright", "wright"], ["james mcgirt", "buddy mcgirt", "mcgirt"]])
    assert.equal(givenFits(box, name, sur), true, `${box} = ${name}`);
  assert.equal(givenFits("jake paul", "logan paul", "paul"), false);
  assert.equal(givenFits("ronald wright", "eric wright", "wright"), false, "only the listed pair");
  assert.equal(knownRingName("douglas", "james", "buster"), true);
});

test("5. the scores line says the site's cards look wrong, not the article's", () => {
  assert.match(src("scripts/rtd-check.ts"), /THE SITE'S CARDS LOOK WRONG: \$\{f\.likely\}/);
  assert.doesNotMatch(src("scripts/rtd-check.ts"), / — LIKELY WRONG: /);
});

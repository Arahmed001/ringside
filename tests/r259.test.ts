import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tempDb } from "./helpers";

/**
 * Round 259: two fighters of one surname are not taken for each other (1); a decision before the scheduled distance is a technical one (2); a referee
 * added from a fight's article has a person page listing the fights (4); the check withdraws its own waiting fights the stricter readers no longer give,
 * and says how many (5).
 */
const cleanup = tempDb("r259");
after(async () => { (await import("../lib/accounts/store")).closeAccountsDb(); cleanup(); });
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
const box = (fields: Record<string, string>) => `{{Infobox boxing match\n${Object.entries(fields).map(([k, v]) => `| ${k} = ${v}`).join("\n")}\n}}\n`;

test("1. one surname, two fighters: the first names must fit where both give some", async () => {
  const { boxIsThisFight, boxNamesOthers, givenFits } = await import("../lib/fight-infobox");
  const ksi = box({ fighter1: "[[KSI]]", fighter2: "[[Jake Paul]]" });
  assert.equal(boxIsThisFight(ksi, "KSI", "Logan Paul"), false, "Jake is not Logan");
  assert.equal(boxNamesOthers(ksi, "KSI", "Logan Paul"), true);
  assert.equal(boxIsThisFight(ksi, "KSI", "Jake Paul"), true);
  assert.equal(boxIsThisFight(ksi, "KSI", "Paul"), true, "no first name held: the surname is enough");
  assert.equal(givenFits("vasyl lomachenko", "vasiliy lomachenko", "lomachenko"), true, "a spelling of one name");
  assert.equal(givenFits("j paul", "jake paul", "paul"), true, "an initial");
  assert.equal(givenFits("sugar ray leonard", "ray leonard", "leonard"), true);
  assert.equal(givenFits("roy jones jr", "roy jones", "jones"), true, "a suffix is no first name");
  // a ring name kept as the first name says nothing of the box's (Canelo Álvarez, whom boxes call Saúl)
  const canelo = box({ fighter1: "[[Saúl Álvarez]]", fighter2: "[[Gennady Golovkin]]" });
  assert.equal(boxIsThisFight(canelo, "Canelo Álvarez", "Gennady Golovkin"), false, "without the ring names");
  assert.equal(boxIsThisFight(canelo, "Canelo Álvarez", "Gennady Golovkin", new Set(["canelo"])), true);
  const { ringNamesOf } = await import("../lib/fight-infobox");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, nickname TEXT);
    INSERT INTO boxers VALUES (1, 'Canelo Álvarez', 'Canelo'), (2, 'Tyson Fury', 'The Gypsy King'), (3, 'Jake Paul', 'The Problem Child');`);
  assert.deepEqual([...ringNamesOf(db)], ["canelo"], "only a one-word nickname that is the held first name");
  assert.match(src("lib/stoppage-check.ts"), /boxIsThisFight\(p\.text, b\.red, b\.blue, ringNamesOf\(main\)\)/);
  for (const f of ["lib/rtd-check.ts", "lib/stoppage-check.ts", "lib/watch/fight-scores.ts", "lib/watch/fight-referee.ts"]) assert.match(src(f), /aboutThisFight\([^)]*ringNamesOf\(main\)\)/, f);
});

test("2. a decision before the scheduled distance is a technical decision; a draw so, a technical draw", async () => {
  const { fightOf } = await import("../lib/watch/fights");
  const a = { id: 1, ext: "a", name: "Evander Holyfield", aliases: [], nickname: null, title: null };
  const b = { id: 2, ext: "b", name: "Hasim Rahman", aliases: [], nickname: null, title: null };
  const row = (method: string, round: number | null, scheduled: number | null, result: "win" | "loss" | "draw" = "win") => ({ result, opponent: "Hasim Rahman", method, round, scheduled, date: "2002-06-01", quote: "" });
  assert.deepEqual(fightOf(row("SD", 8, 12), a, b), { winner: a, method: "TD", endRound: 8, rounds: 12 }, "Holyfield v Rahman: the cards read after the 8th");
  assert.deepEqual(fightOf(row("DRAW", 4, 10, "draw"), a, b), { winner: null, method: "TDRAW", endRound: 4, rounds: 10 });
  assert.deepEqual(fightOf(row("UD", 12, 12), a, b), { winner: a, method: "UD", endRound: 12, rounds: 12 }, "the full distance: as written");
  assert.deepEqual(fightOf(row("UD", null, 12), a, b), { winner: a, method: "UD", endRound: 12, rounds: 12 }, "no round given: the full distance");
  assert.deepEqual(fightOf(row("TKO", 8, 12), a, b), { winner: a, method: "TKO", endRound: 8, rounds: 12 }, "a stoppage is untouched");
  const fa = src("lib/watch/fight-articles.ts");
  assert.match(fa, /early && \["UD", "SD", "MD", "TD"\]\.includes\(boxSays\) \? "TD"/, "the article's box saying split is read as TD when it ended early");
  assert.match(fa, /\["D", "DRAW", "TDRAW"\]\.includes\(boxSays\) \? "TDRAW"/);
});

test("3. the titles list narrowed by the body the box names first and by era, and the rows shown ticked at once", async () => {
  const { titleBody, titleEra, TITLE_BODIES } = await import("../components/RetirementCheck");
  assert.equal(titleBody("NBA, NYSAC and The Ring heavyweight titles"), "NBA", "the body named first");
  assert.equal(titleBody("The Ring and lineal heavyweight titles"), "The Ring");
  assert.equal(titleBody("WBA (Super), IBF, WBO and IBO heavyweight titles"), "WBA");
  assert.equal(titleBody("World heavyweight title"), "", "none we know");
  assert.equal(titleEra("1915-04-05"), "–1919");
  assert.equal(titleEra("1938-06-22"), "1930s");
  assert.equal(titleEra("2024-05-18"), "2020s");
  assert.ok(TITLE_BODIES.includes("The Ring") && TITLE_BODIES.includes("IBO"));
  const c = src("components/RetirementCheck.tsx");
  assert.match(c, /t\("Tick the \{n\} shown"/);
  assert.match(c, /t\("Untick them"\)/);
  assert.match(c, /new Set\(\[\.\.\.cur, \.\.\.shownKeys\]\)/, "ticking adds the rows shown to those ticked");
});

test("4. a referee added from a fight's article has a person page listing the fight", async () => {
  const main: DatabaseSync = await (await import("../lib/db")).getDb();
  const bout = main.prepare("SELECT b.id FROM bouts b WHERE b.method IS NOT NULL AND b.winner_id IS NOT NULL ORDER BY b.id LIMIT 1").get() as { id: number } | undefined;
  assert.ok(bout, "a decided fight");
  main.prepare("DELETE FROM officials WHERE bout_id = ? AND role = 'referee'").run(bout.id); // held without a referee
  const { applyReferee } = await import("../lib/watch/fight-referee");
  const r = applyReferee(main, { kind: "referee_added", evidence: { apply: { boutId: bout.id, name: "Zebulon Quarry" } } });
  assert.deepEqual(r, { ok: true, changed: true });
  const { invalidateWorld, getWorld } = await import("../lib/world");
  invalidateWorld();
  const w = await getWorld();
  const p = [...w.people.values()].find((x) => x.name === "Zebulon Quarry");
  assert.ok(p, "the new person is in the world");
  assert.ok(w.roles.get(p.id)?.has("referee"), "with the referee role");
  assert.deepEqual((w.officialsByPerson.get(p.id) ?? []).map((o) => [o.boutId, o.role]), [[bout.id, "referee"]], "and the fight they refereed");
  assert.equal(w.peopleBySlug.get(p.slug)?.id, p.id, "at an address of their own");
  const pageSrc = src("app/[locale]/people/[slug]/page.tsx");
  assert.match(pageSrc, /recentBouts\("referee", "refereed"\)/, "the page lists a referee's fights, however few");
});

test("5. waiting fight-article proposals the readers no longer give are withdrawn, and counted", async () => {
  const acc = (await import("../lib/accounts/store")).accountsDb();
  const { proposeFightArticles, FIGHT_ARTICLE_CORROBORATION, ownPending } = await import("../lib/watch/fight-articles");
  const { HISTORY_SOURCE_ID } = await import("../lib/watch/history");
  const ins = acc.prepare("INSERT INTO proposals (source, kind, target_key, label, old_json, new_json, evidence_json, fingerprint, first_seen, last_seen) VALUES (?, 'bout_added', ?, 'x', NULL, '{}', ?, ?, '2026-12-24', '2026-12-24')");
  ins.run(HISTORY_SOURCE_ID, "history|2002-06-01|a|b", JSON.stringify({ corroboration: FIGHT_ARTICLE_CORROBORATION }), "f1");
  ins.run(HISTORY_SOURCE_ID, "history|1990-01-01|c|d", JSON.stringify({ corroboration: "two fighters' records agree" }), "f2");
  assert.deepEqual(ownPending(acc), ["history|2002-06-01|a|b"], "only this reader's own");
  const r = proposeFightArticles(acc, { changes: [], scope: [], refused: [], read: 0 });
  assert.equal(r.superseded, 1);
  const st = (k: string) => (acc.prepare("SELECT status FROM proposals WHERE target_key = ?").get(k) as { status: string }).status;
  assert.equal(st("history|2002-06-01|a|b"), "superseded");
  assert.equal(st("history|1990-01-01|c|d"), "pending", "the records reader's proposal is left alone");
  const script = src("scripts/rtd-check.ts");
  assert.match(script, /const faStored = proposeFightArticles\(accountsDb\(\), fa\);/, "run every time, so it can withdraw");
  assert.match(script, /withdrawn = \{ fights: faStored\.superseded, scores: scStored\.superseded, referees: rfStored\.superseded \}/);
  assert.match(src("components/RetirementNotice.tsx"), /r\.withdrawn && r\.withdrawn\.fights \+ r\.withdrawn\.scores \+ r\.withdrawn\.referees > 0/);
  assert.match(src("components/RetirementCheck.tsx"), /r\.withdrawn &&/);
});

import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tempDb } from "./helpers";

/**
 * Round 252: the retirement check reads "before the start of the 4th" as round 3 (1), its results have a tab (2) and it runs on Mondays (3), the weekly
 * re-check reads Russian and Polish and settles nothing when its sources disagree (4), and the rehearsal of 3 January's reset (5) moved the update's start
 * to the vendor's own cards and gave visitors the night the update resumes.
 */
const cleanup = tempDb("r252");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r252-"));
after(async () => { (await import("../lib/accounts/store")).closeAccountsDb(); cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

// ---- 1. the misreading
test("'before the start of the 4th' is round 3 and wins over another round the sentence names; the other ways a corner retirement is told still read", async () => {
  const { finishedRound } = await import("../lib/rtd-check");
  const round = (s: string) => finishedRound(s)?.round ?? null;
  assert.equal(round("Dempsey was unable to drop the champion after the first round but he remained on top until Willard's corner stopped the bout before the start of 4th, making Dempsey the new world champion."), 3, "Dempsey v Willard, as production's check read it wrongly on 24 December");
  assert.equal(round("Durán's corner pulled him out before the beginning of round 9."), 8);
  assert.equal(round("He did not come out for the 4th round."), 3);
  assert.equal(round("He failed to answer the bell for round 4."), 3);
  assert.equal(round("He retired on his stool after the 3rd."), 3);
  assert.equal(round("He stayed on his stool for the fifth round after a cut."), 4);
  assert.equal(round("The corner retired him between the seventh and eighth rounds."), 7);
  assert.equal(round("He was down twice before the third round, and his corner retired him after the fifth."), 5, "a plain 'before the third round' does not beat what the corner did");
  assert.equal(round("His corner threw in the towel before the sixth round."), 5);
  assert.equal(round("Before the 2012 season he retired after a loss."), null, "a year is not a round");
});

// ---- 2. the tab
test("the retirement check keeps what agrees as well as what differs, saves beside the accounts database, and its tab links each difference to the filled-in correction form", async () => {
  const { checkRetirements, loadRtdReport, rtdCheckPath } = await import("../lib/rtd-check");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT, external_id TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT, name TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, winner_id INTEGER, method TEXT, end_round INTEGER, rounds INTEGER, status TEXT);
    INSERT INTO boxers VALUES (1, 'Jess Willard', NULL, 'W'), (2, 'Jack Dempsey', NULL, 'D'), (3, 'Carlos Monzón', NULL, 'M'), (4, 'José Nápoles', NULL, 'N');
    INSERT INTO events VALUES (1, '1919-07-04', 'Toledo'), (2, '1974-02-09', 'Paris');
    INSERT INTO bouts VALUES (1, 'a', 1, 1, 2, 2, 'RTD', 3, 12, NULL), (2, 'b', 2, 3, 4, 3, 'RTD', 7, 15, NULL);`);
  const cache = path.join(tmp, "rtd-cache"); fs.mkdirSync(cache);
  fs.writeFileSync(path.join(cache, "Jess_Willard_vs__Jack_Dempsey.json"), JSON.stringify({ wikitext: "On July 4, 1919, Dempsey was unable to drop the champion after the first round but he remained on top until Willard's corner stopped the bout before the start of 4th, making Dempsey the new world champion." }));
  fs.writeFileSync(path.join(cache, "List_of_WBC_world_champions.json"), JSON.stringify({ wikitext: "In February 1974 Carlos Monzón defended against José Nápoles, who retired after the sixth round in Paris." }));
  const rep = checkRetirements(db, cache);
  assert.deepEqual(rep.agreed!.map((f) => [f.boutId, f.held, f.says]), [[1, 3, 3]], "Dempsey v Willard now agrees");
  assert.deepEqual(rep.differ.map((f) => [f.boutId, f.held, f.says]), [[2, 7, 6]]);
  const acc = path.join(tmp, "accounts.db");
  assert.equal(rtdCheckPath(acc), path.join(tmp, "rtd-check.json"));
  assert.equal(loadRtdReport(rtdCheckPath(acc)), null, "no check run yet");
  fs.writeFileSync(rtdCheckPath(acc), JSON.stringify(rep));
  assert.equal(loadRtdReport(rtdCheckPath(acc))!.differ.length, 1);
  fs.writeFileSync(path.join(tmp, "broken.json"), "{");
  assert.equal(loadRtdReport(path.join(tmp, "broken.json")), null);
  const { rtdCorrectLink } = await import("../components/RetirementCheck");
  const link = rtdCorrectLink(rep.differ[0]);
  assert.match(link, /^\/bouts\/2\?correct=1&method=RTD&endRound=6&src=https%3A%2F%2Fen\.wikipedia\.org/);
  assert.match(link, /#correct$/);
  // the data route is for administrators and editors only; the page is not indexed; the notice shows a count, not the fights
  assert.match(src("app/api/review/retirements/route.ts"), /isRole\(user, "admin", "editor"\)/);
  assert.match(src("app/[locale]/review/retirements/page.tsx"), /noindex: true/);
  assert.match(src("components/RetirementNotice.tsx"), /rd === 0 && kd === 0(?: && ld === 0)?(?: && rc === 0)?\)\) return null/); // round 253: KO or TKO counted too
  assert.doesNotMatch(src("components/RetirementNotice.tsx"), /\.red|\.blue|sentence/);
  assert.match(src("app/[locale]/review/updates/page.tsx"), /<RetirementNotice \/>/);
  assert.match(src("components/RetirementCheck.tsx"), /<caption className="sr-only">/);
});

// ---- 3. weekly
test("the nightly job runs the retirement check on Mondays after the checked rows, and says what it found; not on other days", async () => {
  await (await import("../lib/db")).getDb(); // the test database is written on first use
  const { runNightly } = await import("../lib/nightly");
  const dir = fs.mkdtempSync(path.join(tmp, "night-"));
  const db = path.join(dir, "ringside.db"); fs.copyFileSync(process.env.DATABASE_PATH!, db);
  const node = (code: string) => ({ file: process.execPath, args: ["-e", code] });
  const run = async (now: string) => {
    const order: string[] = [];
    await runNightly({
      env: { DATABASE_PATH: db, ACCOUNTS_DB_PATH: path.join(dir, "accounts.db"), BOXING_API_KEY: "test-key-not-real", RINGSIDE_LOCK_DIR: dir },
      settings: { WATCH_SOURCES: "history:nightly" }, lockDir: dir, now: () => new Date(now), log: () => {},
      updateCommand: node("console.log('loaded: 0 events')"), watchCommand: () => node("console.log('proposals: 0 new')"),
      recheckCommand: () => { order.push("checked"); return node("console.log('proposals: 14 checked rows looked at again; 0 settled by a source now, back among the ones to decide')"); },
      rtdCommand: () => { order.push("retirements"); return node("console.log('255 corner retirements with a round; 9 described in prose (fighters\\' articles 6, fight articles 3, title lists 0); 9 agree, 0 differ. Saved to /data/rtd-check.json. Nothing was changed.')"); },
    });
    const st = JSON.parse(fs.readFileSync(path.join(dir, "nightly-status.json"), "utf8")) as { steps: { name: string; message: string; ok: boolean }[] };
    return { order, watch: st.steps.find((x) => x.name === "watch")! };
  };
  const mon = await run("2026-12-28T03:30:00Z");
  assert.deepEqual(mon.order, ["checked", "retirements"]);
  assert.match(mon.watch.message, /checked: 14 looked at, 0 settled; retirements: 9 of 255 described, 0 differ$/, "short enough for the status's 200 characters");
  assert.equal(mon.watch.ok, true);
  const tue = await run("2026-12-29T03:30:00Z");
  assert.deepEqual(tue.order, []);
  assert.match(src("lib/nightly.ts"), /"scripts\/rtd-check\.ts", "--fetch", "--cache-dir"/);
});

// ---- 4. Russian and Polish; sources that disagree
test("Russian and Polish record tables are read (the opponent in Cyrillic, the round in the method's cell); Japanese and Dutch are not in the list", async () => {
  const r = await import("../lib/watch/recheck");
  assert.ok(r.LANGS.includes("ru") && r.LANGS.includes("pl"));
  assert.ok(!(r.LANGS as readonly string[]).includes("ja") && !(r.LANGS as readonly string[]).includes("nl"));
  assert.equal(r.methodOf("ТКО"), "TKO"); assert.equal(r.methodOf("Нокаут"), "KO"); assert.equal(r.methodOf("Единогласное решение"), "UD"); assert.equal(r.methodOf("Отказ"), "RTD");
  assert.equal(r.methodOf("Niejednogłośna decyzja"), "SD"); assert.equal(r.methodOf("jednogłośna decyzja"), "UD"); assert.equal(r.methodOf("Większościowa decyzja"), "MD"); assert.equal(r.methodOf("Dyskwalifikacja"), "DQ");
  assert.equal(r.methodOf("Кошице"), null);
  assert.deepEqual(r.surnamesFor("Danny McIntosh", "Макинтош, Дэнни"), ["McIntosh", "Макинтош"]);
  assert.deepEqual(r.surnamesFor("Tomasz Adamek", "Tomasz Adamek (bokser)"), ["Adamek"]);
  // Russian Wikipedia's row for Bellew v McIntosh, as it was on 24 December 2026
  const ru = "{|\n|-\n! {{Стиль-Бокс-победа}}|<center>18</center>\n| <center>17-1</center>\n| [[27 апреля]] [[2012 год в боксе|2012]]\n| {{Флаг Великобритании}} [[Макинтош, Дэнни|Дэнни Макинтош]] {{small|(13-2-0)}}\n| Ливерпуль\n| {{Стиль-Бокс-победа}}|<center>TKO 5 {{small|(12), 0:38}}</center>\n| Завоевал титул\n|}";
  assert.deepEqual(r.recordRow(ru, r.surnamesFor("Danny McIntosh", "Макинтош, Дэнни"), "2012")?.version, { method: "TKO", endRound: 5, rounds: 12 });
  assert.equal(r.recordRow(ru, ["McIntosh"], "2012"), null, "only the Cyrillic name is in this row");
  const pl = "{|\n|-\n| style=\"background: #DDFFDD\" |Wygrana\n|48-2\n|[[Steve Cunningham]] (25-4)\n|SD<ref group=\"mini\">niejednogłośna decyzja</ref>\n|12\n|22.12.2012\n|Bethlehem\n|}";
  assert.deepEqual(r.recordRow(pl, ["Cunningham"], "2012")?.version, { method: "SD", endRound: 12, rounds: null });
});

test("a checked row whose sources disagree stays checked; one whose sources agree goes back with all of them named", async () => {
  const { main, acc } = await (async () => ({ main: await (await import("../lib/db")).getDb(), acc: (await import("../lib/accounts/store")).accountsDb() }))();
  const users = await import("../lib/accounts/users");
  const made = await users.createUser("ada_r252", "a-long-passphrase-for-tests-1", acc); if ("error" in made) throw new Error(made.error);
  users.setRole("ada_r252", "admin", acc);
  const admin = { ...made.user, role: "admin" as const };
  const { recheckChecked } = await import("../lib/watch/recheck");
  const { markChecked } = await import("../lib/watch/checked");
  const pairs = main.prepare("SELECT external_id ext, name, wikipedia_title title FROM boxers WHERE external_id IS NOT NULL ORDER BY id LIMIT 4 OFFSET 40").all() as { ext: string; name: string; title: string | null }[];
  const row = (a: typeof pairs[0], b: typeof pairs[0], date: string, mine: object, theirs: string) => {
    const scope = `history|${a.ext}|${b.ext}|${date}`;
    return Number(acc.prepare("INSERT INTO proposals (source, kind, target_key, label, new_json, evidence_json, fingerprint, first_seen, last_seen) VALUES ('wikipedia:history', 'fight_added', ?, 'x', ?, ?, ?, '2026-12-24T00:00:00Z', '2026-12-24T00:00:00Z')")
      .run(`${scope}|told-by|${b.ext}`, JSON.stringify(mine), JSON.stringify({ page: (a.title ?? a.name).replace(/ /g, "_"), quote: "q", disputed: { toldBy: b.name, otherVersion: theirs, otherPage: (b.title ?? b.name).replace(/ /g, "_") }, apply: { redExternalId: a.ext, blueExternalId: b.ext, newCard: { date } } }), `fp-${scope}`).lastInsertRowid);
  };
  const TKO = { method: "TKO", endRound: 5, rounds: 12 };
  const [a, b, c, d] = pairs;
  const split = row(a, b, "2012-04-27", TKO, `${a.name}'s article: ${a.name} won by KO, round 5 of 12`);
  const agreed = row(c, d, "2015-01-09", TKO, `${c.name}'s article: ${c.name} won by KO, round 5 of 12`);
  assert.deepEqual(markChecked(admin as never, [split, agreed], "Third sources checked on 24 December; none settles it", acc), { ok: true, changed: 2 });
  const sur = (n: string) => n.split(/\s+/).pop()!;
  const call = async (lang: string, p: Record<string, string>) => {
    if (p.action === "query") return { query: { pages: [{ langlinks: [{ lang: "es", title: `${p.titles} (es)` }, { lang: "ru", title: `${p.titles} (ru)` }] }] } };
    const page = String(p.page);
    // the first pair: Spanish says KO, Russian says TKO; the second: both say KO
    if (page.startsWith(a.title ?? a.name) || page.startsWith(a.name)) return { parse: { title: page, wikitext: `{|\n|-\n|17–1||${sur(b.name)}||${lang === "es" ? "KO" : "TKO"}||5 (12)||2012||Liverpool\n|}` } };
    if (page.startsWith(c.title ?? c.name) || page.startsWith(c.name)) return { parse: { title: page, wikitext: `{|\n|-\n|9–0||${sur(d.name)}||KO||5 (12)||2015||Cabazon\n|}` } };
    throw new Error("no such page");
  };
  const lines: string[] = [];
  const rep = await recheckChecked(acc, main, call as never, (m) => lines.push(m));
  assert.deepEqual([rep.found, rep.ids, rep.split], [1, [agreed], [split]]);
  assert.notEqual((acc.prepare("SELECT checked_note n FROM proposals WHERE id = ?").get(split) as { n: string | null }).n, null, "sources on both sides: stays checked");
  const f = JSON.parse((acc.prepare("SELECT evidence_json e FROM proposals WHERE id = ?").get(agreed) as { e: string }).e).recheck;
  assert.equal(f.supports, "other"); assert.match(f.origin, /^es\.wikipedia/); assert.ok(f.also?.some((o: string) => o.startsWith("ru.wikipedia")), "the Russian table agrees too");
  assert.ok(lines.some((l) => l.includes(`#${split}: the sources disagree`)));
  assert.match(src("components/UpdateQueue.tsx"), /f\.also\?\.length/);
});

// ---- 5. the rehearsal's fixes
test("the update starts from the vendor's own newest card: cards the Wikipedia queue and the online fixtures added meanwhile do not move it", async () => {
  const { updateSince } = await import("../lib/vendor-backfill");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, date TEXT, status TEXT);
    INSERT INTO events (external_id, date, status) VALUES ('bda-1', '2026-12-19', NULL), ('wikipedia:event:2027-01-02:a:b', '2027-01-02', NULL), ('online:event:x', '2027-01-03', 'scheduled'), ('bda-2', '2027-01-20', 'scheduled');`);
  assert.equal(updateSince(db, "2027-01-04"), "2026-12-05", "19 December less 14 days");
  assert.equal(updateSince(db, "2027-01-06"), "2026-12-05", "a night that runs late starts at the same place");
  const { allowanceRenewed, allowanceWait, nextNightlyAt } = await import("../lib/nightly-status");
  const said = "not asked: the vendor's request allowance is used up until 2027-01-03 13:03 UTC (the allowance resets at 2027-01-03T13:03Z)";
  const st = { version: 1, started: "2027-01-03T03:30:00Z", finished: "x", result: "ok", exitCode: 0, exitMeaning: "", next: null, steps: [{ name: "update", exitCode: null, ok: true, skipped: true, message: said, meaning: "", seconds: 0 }] } as never;
  assert.equal(allowanceWait(st, Date.parse("2027-01-03T12:00:00Z")), "2027-01-03T13:03Z");
  assert.equal(allowanceRenewed(st, Date.parse("2027-01-03T14:00:00Z")), "2027-01-03T13:03Z");
  assert.equal(nextNightlyAt("03:30", Date.parse("2027-01-03T14:00:00Z")), "2027-01-04T03:30:00.000Z");
  assert.match(src("components/DataLagNotice.tsx"), /our data supplier's update resumes on \{when\}/);
});

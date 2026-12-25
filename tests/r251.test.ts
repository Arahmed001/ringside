import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tempDb } from "./helpers";

/**
 * Round 251: the queue says when a waiting fight is already on the site (1), the other article's version can be approved (2), the checked rows are looked at
 * again weekly (3), the retirement check reads the fights' own articles and the title lists (4), last night's finds sit at the top of the queue (5), and the
 * vendor's renewed allowance is said calmly (6).
 */
const cleanup = tempDb("r251");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r251-"));
after(async () => { (await import("../lib/accounts/store")).closeAccountsDb(); cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

async function setup() {
  const main = await (await import("../lib/db")).getDb();
  const store = await import("../lib/accounts/store");
  const acc = store.accountsDb();
  const users = await import("../lib/accounts/users");
  const mk = async (name: string, role: "user" | "editor" | "admin") => {
    const r = await users.createUser(name, "a-long-passphrase-for-tests-1", acc);
    if ("error" in r) throw new Error(r.error);
    if (role !== "user") users.setRole(name, role, acc);
    return { ...r.user, role };
  };
  return { main, acc, admin: await mk("ada_r251", "admin"), editor: await mk("ed_r251", "editor") };
}
let ctx: Awaited<ReturnType<typeof setup>>;
const get = async () => (ctx ??= await setup());

/** A pair of boxers held, and a fight between them that is on the site (for "held"), or two that never met (for writing one). */
function held(main: DatabaseSync) {
  return main.prepare(`SELECT b.id, r.external_id re, u.external_id ue, w.external_id we, e.date, b.method, b.end_round er, b.rounds rr, b.weight_class wc FROM bouts b JOIN events e ON e.id = b.event_id
    JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id JOIN boxers w ON w.id = b.winner_id WHERE b.method = 'UD' AND b.end_round IS NOT NULL AND b.rounds IS NOT NULL ORDER BY b.id LIMIT 1`).get() as
    { id: number; re: string; ue: string; we: string; date: string; method: string; er: number; rr: number; wc: string };
}
function strangers(main: DatabaseSync, skip = 0) {
  return main.prepare(`SELECT a.external_id ae, a.name an, a.id ai, c.external_id ce, c.name cn, c.id ci FROM boxers a JOIN boxers c ON c.id > a.id + 50 WHERE a.external_id IS NOT NULL AND c.external_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM bouts b WHERE (b.red_id = a.id AND b.blue_id = c.id) OR (b.red_id = c.id AND b.blue_id = a.id)) ORDER BY a.id, c.id LIMIT 1 OFFSET ?`).get(skip) as
    { ae: string; an: string; ai: number; ce: string; cn: string; ci: number };
}
type V = { method: string; endRound: number; rounds: number };
function fightProposal(main: DatabaseSync, s: ReturnType<typeof strangers>, date: string, v: V, by: "a" | "c", other?: V) {
  const scope = `history|${date}|${s.ae}|${s.ce}`;
  const card = { externalId: `wikipedia:event:${date}:${s.ae}:${s.ce}`, name: `${s.an} vs. ${s.cn}`, date, venue: null, city: null, country: null };
  const wc = (main.prepare("SELECT weight_class w FROM bouts WHERE weight_class IS NOT NULL LIMIT 1").get() as { w: string }).w;
  const apply = (x: V) => ({ eventExternalId: card.externalId, newCard: card, redExternalId: s.ae, blueExternalId: s.ce, winnerExternalId: s.ae, method: x.method, endRound: x.endRound, rounds: x.rounds, weightClass: wc, disputed: true });
  const told = by === "a" ? s.an : s.cn, page = told.replace(/ /g, "_"), otherPage = (by === "a" ? s.cn : s.an).replace(/ /g, "_");
  const ev = { page, quote: `${v.method} ${v.endRound} (${v.rounds})`, corroboration: "the two fighters' articles disagree",
    disputed: { toldBy: told, otherVersion: other ? `${by === "a" ? s.cn : s.an}'s article: ${s.an} won by ${other.method}, round ${other.endRound} of ${other.rounds}` : undefined, otherPage, ...(other ? { other: { targetKey: `${scope}|told-by|${by === "a" ? s.ce : s.ae}`, new: { ...other, winner: s.an }, apply: apply(other), page: otherPage, quote: "q" } } : {}) },
    apply: apply(v) };
  return { targetKey: `${scope}|told-by|${by === "a" ? s.ae : s.ce}`, new: { ...v, winner: s.an, division: wc, card: card.name }, evidence: ev };
}
const insert = (acc: DatabaseSync, p: { targetKey: string; new: unknown; evidence: unknown }, label = "a fight", firstSeen = "2026-12-24") =>
  Number(acc.prepare("INSERT INTO proposals (source, kind, target_key, label, new_json, evidence_json, fingerprint, first_seen, last_seen) VALUES ('wikipedia:history', 'fight_added', ?, ?, ?, ?, ?, ?, ?)")
    .run(p.targetKey, label, JSON.stringify(p.new), JSON.stringify(p.evidence), `fp${Math.random()}`, firstSeen, firstSeen).lastInsertRowid);

// ---- 1. already on the site
test("a waiting fight the site already holds says so: the same can be closed in one step, a different one opens its page's correction form filled in", async () => {
  const { main, acc } = await get();
  const { heldFight, heldSameIds, correctLink, HELD_NOTE } = await import("../lib/watch/held");
  const h = held(main);
  const mk = (method: string, endRound: number) => ({ kind: "fight_added", evidence: { apply: { newCard: { date: h.date }, redExternalId: h.ue, blueExternalId: h.re, winnerExternalId: h.we, method, endRound, rounds: h.rr }, page: "X", url: "https://en.wikipedia.org/wiki/X", quote: "a row of the record" } });
  const same = heldFight(main, mk(h.method, h.er))!;
  assert.equal(same.boutId, h.id); assert.equal(same.same, true, "the corners swapped do not matter"); assert.deepEqual(same.differs, []);
  const other = heldFight(main, mk("SD", h.er))!;
  assert.equal(other.same, false); assert.deepEqual(other.differs, ["method"]);
  const link = correctLink(other, { url: "https://en.wikipedia.org/wiki/X", quote: "a row of the record" });
  assert.match(link, new RegExp(`^/bouts/${h.id}\\?correct=1&result=(red|blue)&method=SD&endRound=${h.er}&rounds=${h.rr}&src=https%3A%2F%2Fen\\.wikipedia\\.org%2Fwiki%2FX&quote=`));
  assert.equal(heldFight(main, { ...mk("UD", 3), kind: "result_set" }), null, "other kinds: nothing");
  const far = mk(h.method, h.er); far.evidence.apply.newCard.date = "1900-01-01";
  assert.equal(heldFight(main, far), null, "not that night: nothing held");
  const ids = [insert(acc, { targetKey: "t|held|same", new: {}, evidence: { ...mk(h.method, h.er).evidence, corroboration: "both fighters' articles agree" } }), insert(acc, { targetKey: "t|held|diff", new: {}, evidence: { ...mk("SD", h.er).evidence, corroboration: "both fighters' articles agree" } })];
  assert.deepEqual(heldSameIds(main, acc, "wikipedia:history", "fight_added", "fight.both_articles"), [ids[0]], "only the one held exactly as it says");
  acc.prepare("UPDATE proposals SET status = 'rejected', note = ? WHERE id IN (?, ?)").run(HELD_NOTE, ids[0], ids[1]);
  assert.match(src("app/api/review/updates/route.ts"), /i\.held = heldFight\(main, i\)/);
  assert.match(src("app/api/review/updates/groups/route.ts"), /g\.heldSame = heldSameIds\(/);
  assert.match(src("app/api/review/updates/held/route.ts"), /ids\.length !== expectCount\) return fail\("group_changed", 409\)/);
  const q = src("components/UpdateQueue.tsx");
  assert.match(q, /\{!r\.held && <button[^\n]*\{t\("Approve"\)\}<\/button>\}/, "a held fight has no Approve button: it would be refused");
  assert.match(q, /Reject: already held/); assert.match(q, /Correct the held fight instead/);
  const fc = src("components/FightCorrection.tsx");
  assert.match(fc, /q\.get\("correct"\) !== "1"/); assert.match(fc, /<details id="correct" open=\{pre \? true : undefined\}/);
});

// ---- 2. the other article's version
test("approving the other article's version writes it, closes the row saying so, and approves the other row when it waits", async () => {
  const { main, acc, admin, editor } = await get();
  const { approveOther, otherVersion } = await import("../lib/watch/other-version");
  const s = strangers(main), date = "1987-06-15";
  const A: V = { method: "KO", endRound: 3, rounds: 12 }, B: V = { method: "TKO", endRound: 3, rounds: 12 };
  const mine = insert(acc, fightProposal(main, s, date, A, "a"), "A v C (as A's article tells it)");
  const theirs = insert(acc, fightProposal(main, s, date, B, "c"), "A v C (as C's article tells it)");
  assert.equal(otherVersion(acc, { id: mine, source: "wikipedia:history", target_key: fightProposal(main, s, date, A, "a").targetKey, evidence: fightProposal(main, s, date, A, "a").evidence })?.rowId, theirs);
  assert.deepEqual(approveOther(editor, mine, main, acc), { error: "forbidden" });
  assert.deepEqual(approveOther(admin, mine, main, acc), { ok: true, otherRow: theirs });
  const bout = main.prepare("SELECT method, end_round FROM bouts WHERE red_id = ? AND blue_id = ?").get(s.ai, s.ci) as { method: string; end_round: number };
  assert.deepEqual({ ...bout }, { method: "TKO", end_round: 3 }, "the other version is the one written");
  const st = (id: number) => acc.prepare("SELECT status, note FROM proposals WHERE id = ?").get(id) as { status: string; note: string };
  assert.equal(st(mine).status, "rejected"); assert.match(st(mine).note, /the other article's version was approved instead \(row \d+\)/);
  assert.equal(st(theirs).status, "approved");
  assert.equal((acc.prepare("SELECT COUNT(*) n FROM audit WHERE action = 'update.approve_other'").get() as { n: number }).n, 1);
  // the row alone, its twin gone from the queue: the version it carries (from round 251) is used
  const t = strangers(main, 5), d2 = "1991-03-02";
  const lone = insert(acc, fightProposal(main, t, d2, A, "a", B));
  assert.deepEqual(approveOther(admin, lone, main, acc), { ok: true, otherRow: null });
  assert.equal((main.prepare("SELECT method m FROM bouts WHERE red_id = ? AND blue_id = ?").get(t.ai, t.ci) as { m: string }).m, "TKO");
  // once a version is on the site, approving the other is refused: correct it on its page
  const again = insert(acc, fightProposal(main, t, d2, A, "a", B));
  assert.deepEqual(approveOther(admin, again, main, acc), { error: "already_held" });
  const plain = insert(acc, { targetKey: "history|x", new: {}, evidence: { apply: {} } });
  assert.deepEqual(approveOther(admin, plain, main, acc), { error: "not_disputed" });
  assert.match(src("lib/watch/history.ts"), /\.disputed\.other = twin\(y\)/, "each new pair carries the other's version");
  assert.match(src("components/UpdateQueue.tsx"), /Approve the other article's version/);
});

// ---- 3. the weekly re-check
test("record tables in other languages and a fight article's infobox are read for the method and round; only a source that matches one version counts", async () => {
  const r = await import("../lib/watch/recheck");
  assert.equal(r.methodOf("KOT"), "TKO"); assert.equal(r.methodOf("KO técnico"), "TKO"); assert.equal(r.methodOf("KO"), "KO"); assert.equal(r.methodOf("DU"), "UD");
  assert.equal(r.methodOf("Décision partagée"), "SD"); assert.equal(r.methodOf("Abandono"), "RTD"); assert.equal(r.methodOf("Liverpool"), null);
  assert.deepEqual(r.roundOf("5 (12), 0:38"), { round: 5, of: 12 }); assert.deepEqual(r.roundOf("10/12"), { round: 10, of: 12 }); assert.equal(r.roundOf("Echo Arena"), null);
  // Spanish Wikipedia's row for Bellew v McIntosh, as it was on 24 December 2026
  const es = "{| class=\"wikitable\"\n|-\n|align=center|17–1||Danny McIntosh||KO||5 (12), 0:38||27/04/2012||Echo Arena, Liverpool, Inglaterra||Retiene el título\n|-\n|align=center|16–1||Edison Miranda||TKO||9 (12)||2011||Liverpool||\n|}";
  assert.deepEqual(r.recordRow(es, "Danny McIntosh", "2012")?.version, { method: "KO", endRound: 5, rounds: 12 });
  assert.equal(r.recordRow(es, "Danny McIntosh", "2013"), null, "another year: not that fight");
  assert.deepEqual(r.infoboxResult("{{Infobox boxing match\n| result = Leonard wins via 8th-round [[RTD]]\n}}")?.version, { method: "RTD", endRound: 8, rounds: null });
  const KO = { method: "KO", endRound: 5, rounds: 12 }, TKO = { method: "TKO", endRound: 5, rounds: 12 };
  assert.equal(r.supports(KO, TKO, KO), "other"); assert.equal(r.supports(KO, KO, TKO), "this");
  assert.equal(r.supports({ method: "UD", endRound: 12, rounds: 12 }, KO, TKO), null, "neither");
  assert.equal(r.supports({ method: "UD", endRound: 10, rounds: null }, { method: "UD", endRound: 10, rounds: 10 }, { method: "UD", endRound: 10, rounds: 12 }), null, "both, when the source does not say the distance");
});

test("a checked row a source now settles goes back among the ones to decide, with the source; one nothing settles stays checked; nothing is approved", async () => {
  const { main, acc, admin } = await get();
  const { recheckChecked } = await import("../lib/watch/recheck");
  const { markChecked } = await import("../lib/watch/checked");
  const s = strangers(main, 10), t = strangers(main, 15);
  const KO: V = { method: "KO", endRound: 5, rounds: 12 }, TKO: V = { method: "TKO", endRound: 5, rounds: 12 };
  const settled = insert(acc, fightProposal(main, s, "2012-04-27", TKO, "c", KO));
  const open = insert(acc, fightProposal(main, t, "2015-01-09", KO, "c", TKO));
  assert.deepEqual(markChecked(admin, [settled, open], "Third sources checked on 24 December; none settles it", acc), { ok: true, changed: 2 });
  const asked: string[] = [];
  const call = async (lang: string, p: Record<string, string>) => {
    asked.push(`${lang}:${p.action}:${p.page ?? p.titles}`);
    if (p.action === "query") return { query: { pages: [{ langlinks: [{ lang: "es", title: `${p.titles} (es)` }] }] } };
    if (lang === "es" && p.page === `${s.an} (es)`) return { parse: { title: p.page, wikitext: `{|\n|-\n|17–1||${s.cn}||KO||5 (12)||27/04/2012||Liverpool\n|}` } };
    if (lang === "es") return { parse: { title: p.page, wikitext: `{|\n|-\n|9–0||${t.an}||KO||5 (8)||2015||Cabazon\n|}` } };
    throw new Error("no such page");
  };
  const rep = await recheckChecked(acc, main, call as never);
  assert.deepEqual(rep, { looked: 2, found: 1, ids: [settled] });
  const row = acc.prepare("SELECT status, checked_note, evidence_json FROM proposals WHERE id = ?").get(settled) as { status: string; checked_note: string | null; evidence_json: string };
  assert.equal(row.status, "pending", "nothing approved"); assert.equal(row.checked_note, null, "back among the ones to decide");
  const f = JSON.parse(row.evidence_json).recheck;
  assert.equal(f.supports, "other"); assert.match(f.origin, /^es\.wikipedia/); assert.deepEqual(f.says, KO);
  assert.notEqual((acc.prepare("SELECT checked_note n FROM proposals WHERE id = ?").get(open) as { n: string | null }).n, null, "a source with another distance settles nothing: it stays checked");
  assert.ok(asked.some((a) => a.startsWith("en:parse:")), "the fight's own article was asked for first");
  // round 252: the Monday runs became a list (the checked rows, then the retirement check); still Mondays only, still needing WIKIMEDIA_CONTACT
  assert.match(src("lib/nightly.ts"), /const monday = now\(\)\.getUTCDay\(\) === 1 && \(o\.env\.WIKIMEDIA_CONTACT/);
  assert.match(src("lib/nightly.ts"), /label: "checked", cmd: o\.recheckCommand/);
  assert.match(src("package.json"), /"checked:recheck": "tsx scripts\/recheck-checked\.ts"/);
});

test("the nightly job looks again at the checked rows on Mondays, as part of the watch, and says what it found", async () => {
  const { runNightly } = await import("../lib/nightly");
  const dir = fs.mkdtempSync(path.join(tmp, "night-"));
  const db = path.join(dir, "ringside.db"); fs.copyFileSync(process.env.DATABASE_PATH!, db);
  const node = (code: string) => ({ file: process.execPath, args: ["-e", code] });
  const run = async (now: string) => {
    let rechecked = 0;
    await runNightly({
      env: { DATABASE_PATH: db, ACCOUNTS_DB_PATH: path.join(dir, "accounts.db"), BOXING_API_KEY: "test-key-not-real", RINGSIDE_LOCK_DIR: dir },
      settings: { WATCH_SOURCES: "history:nightly" }, lockDir: dir, now: () => new Date(now), log: () => {},
      updateCommand: node("console.log('loaded: 0 events')"), watchCommand: () => node("console.log('proposals: 0 new')"),
      recheckCommand: () => { rechecked++; return node("console.log('proposals: 16 checked rows looked at again; 1 settled by a source now, back among the ones to decide')"); },
    });
    const st = JSON.parse(fs.readFileSync(path.join(dir, "nightly-status.json"), "utf8")) as { steps: { name: string; message: string }[] };
    return { rechecked, watch: st.steps.find((x) => x.name === "watch")!.message };
  };
  const mon = await run("2026-12-28T03:30:00Z");
  assert.equal(mon.rechecked, 1); assert.match(mon.watch, /checked: 16 looked at, 1 settled/); // round 252: shortened for the status's 200 characters
  const tue = await run("2026-12-29T03:30:00Z");
  assert.equal(tue.rechecked, 0); assert.doesNotMatch(tue.watch, /checked:/);
});

// ---- 4. the wider retirement check
test("the retirement check also reads the fight's own article (a rematch's too) and the title lists, and says how many came from each", async () => {
  const { checkRetirements, fightTitles, fightArticlesToFetch } = await import("../lib/rtd-check");
  assert.deepEqual(fightTitles("Sugar Ray Leonard", "Roberto Durán", 2), ["Sugar Ray Leonard vs. Roberto Durán II", "Roberto Durán vs. Sugar Ray Leonard II"]);
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT, external_id TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT, name TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, winner_id INTEGER, method TEXT, end_round INTEGER, rounds INTEGER, status TEXT);
    INSERT INTO boxers VALUES (1, 'Sugar Ray Leonard', NULL, 'L'), (2, 'Roberto Durán', NULL, 'D'), (3, 'Carlos Monzón', 'Carlos Monzón', 'M'), (4, 'José Nápoles', NULL, 'N'); -- round 263: a guess needs an article on one side
    INSERT INTO events VALUES (1, '1980-06-20', 'Montreal'), (2, '1980-11-25', 'New Orleans'), (3, '1974-02-09', 'Paris');
    INSERT INTO bouts VALUES (1, 'a', 1, 1, 2, 2, 'UD', 15, 15, NULL), (2, 'b', 2, 1, 2, 1, 'RTD', 8, 15, NULL), (3, 'c', 3, 3, 4, 3, 'RTD', 7, 15, NULL);`);
  const cache = path.join(tmp, "rtd-cache"); fs.mkdirSync(cache);
  fs.writeFileSync(path.join(cache, "Sugar_Ray_Leonard_vs__Roberto_Dur_n_II.json"), JSON.stringify({ wikitext: "The fight took place on November 25, 1980. Durán quit in his corner at the end of the eighth round, saying \"no más\"." }));
  fs.writeFileSync(path.join(cache, "List_of_WBC_world_champions.json"), JSON.stringify({ wikitext: "In February 1974 Carlos Monzón defended against José Nápoles, who retired after the sixth round in Paris." }));
  const rep = checkRetirements(db, cache);
  assert.equal(rep.checked, 2); assert.equal(rep.withText, 2);
  assert.deepEqual(rep.bySource, { fighter: 0, fight: 1, list: 1, box: 0 }); // round 254: the summary box counted too
  assert.equal(rep.agree, 1, "No Más: RTD 8, the round just finished");
  assert.deepEqual(rep.differ.map((d) => [d.boutId, d.held, d.says, d.origin]), [[3, 7, 6, "list"]]);
  assert.deepEqual(fightArticlesToFetch(db, cache, new Set(["Carlos Monzón vs. José Nápoles"])), ["José Nápoles vs. Carlos Monzón"], "titles already cached or known missing are not asked for");
  assert.match(src("scripts/rtd-check.ts"), /process\.argv\.includes\("--fetch"\)/);
});

// ---- 5. found last night
test("what last night's watch found is counted by source: how many, from how many articles, how many the site has meanwhile", async () => {
  const { main, acc } = await get();
  const { lastNightFound } = await import("../lib/watch/last-night");
  const filled = main.prepare("SELECT external_id x FROM bouts WHERE method IS NOT NULL AND external_id IS NOT NULL LIMIT 1").get() as { x: string };
  const open = main.prepare("SELECT b.external_id x FROM bouts b WHERE b.method IS NULL AND b.winner_id IS NULL AND b.external_id IS NOT NULL LIMIT 1").get() as { x: string } | undefined;
  const add = acc.prepare("INSERT INTO proposals (source, kind, target_key, label, new_json, evidence_json, fingerprint, first_seen, last_seen, status) VALUES ('wikipedia:results', 'result_set', ?, 'r', '{}', ?, ?, ?, ?, ?)");
  add.run("result|a|", JSON.stringify({ page: "Fighter_A", apply: { boutExternalId: filled.x } }), "n1", "2026-12-25T03:40:00.000Z", "2026-12-25T03:40:00.000Z", "pending");
  add.run("result|b|", JSON.stringify({ page: "Fighter_A", apply: { boutExternalId: open?.x ?? "none" } }), "n2", "2026-12-25T03:41:00.000Z", "2026-12-25T03:41:00.000Z", "pending");
  add.run("result|c|", JSON.stringify({ page: "Fighter_B", apply: { boutExternalId: "none" } }), "n3", "2026-12-25T03:42:00.000Z", "2026-12-25T03:42:00.000Z", "approved");
  add.run("result|d|", JSON.stringify({ page: "Fighter_C" }), "n4", "2026-12-24T03:42:00.000Z", "2026-12-24T03:42:00.000Z", "pending");
  const f = lastNightFound(acc, main, { startedAt: "2026-12-25T03:30:00.000Z", finishedAt: "2026-12-25T03:50:00.000Z" })!;
  assert.deepEqual(f.sources, [{ source: "wikipedia:results", found: 3, waiting: 2, alreadyThere: 1, decided: 1, articles: 2 }], "the night before is not counted");
  assert.equal(lastNightFound(acc, main, { startedAt: "2027-01-01T03:30:00.000Z", finishedAt: null }), null, "a night that found nothing: nothing shown");
  assert.match(src("app/api/review/updates/groups/route.ts"), /lastNightFound\(acc, await getDb\(\), night\)/);
  assert.match(src("components/UpdateGroups.tsx"), /Found last night \(\{date\} UTC\)/);
});

// ---- 6. the allowance renewed
test("once the vendor's reset time has passed, health and the administrators' page say the allowance is back and when the backlog loads; the visitors' line goes with fresh data", async () => {
  const { allowanceRenewed, allowanceWait, nextNightlyAt } = await import("../lib/nightly-status");
  const s = { steps: [{ name: "update", message: "Boxing Data API quota used up on /v2/fights/: You have exceeded the MONTHLY quota. The allowance resets at 2027-01-03T13:03Z" }] } as never;
  const before = Date.parse("2027-01-02T12:00:00Z"), afterReset = Date.parse("2027-01-03T14:00:00Z");
  assert.equal(allowanceWait(s, before), "2027-01-03T13:03Z"); assert.equal(allowanceRenewed(s, before), null);
  assert.equal(allowanceWait(s, afterReset), null); assert.equal(allowanceRenewed(s, afterReset), "2027-01-03T13:03Z");
  assert.equal(allowanceRenewed({ steps: [{ name: "update", message: "applied: loaded: 40 events" }] } as never, afterReset), null, "a night has run since: nothing to say");
  assert.equal(nextNightlyAt("03:30", afterReset), "2027-01-04T03:30:00.000Z"); assert.equal(nextNightlyAt(undefined, afterReset), null);
  assert.match(src("app/api/health/route.ts"), /allowanceRenewedAt: renewed, \.\.\.\(next \? \{ backlogLoadsAt: next \} : \{\}\)/);
  assert.match(src("components/NightlyWarning.tsx"), /The vendor's allowance is back/);
  assert.match(src("components/DataLagNotice.tsx"), /if \(!last \|\| !age\?\.stale\) return null/, "fresh data: no line for visitors");
});

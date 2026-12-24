import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tempDb } from "./helpers";

/**
 * Round 250: the deploy that will not resize the machine (1), recent results while the vendor is out (2), the administrators' corrections tab (3), the queue's
 * checked part and the fight groups' summary (4), the retirement-round check (5) and the machine size on the health page (6).
 */
const cleanup = tempDb("r250");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r250-"));
after(async () => { (await import("../lib/accounts/store")).closeAccountsDb(); cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

// ---- 1. the deploy will not resize the machine
test("fly.toml's [[vm]] block is read, compared with the live size, and agrees with its own [env]; the deploy runs the check before deploying", async () => {
  const m = await import("../scripts/fly-size-check.mjs");
  const toml = src("fly.toml");
  assert.deepEqual(m.vmOf(toml), { kind: "performance", cpus: 1, memoryMb: 2048 });
  assert.deepEqual(m.selfCheck(toml), [], "MACHINE_CPUS / MACHINE_MEMORY_MB in [env] match the [[vm]] block");
  const old = '[[vm]]\n  cpu_kind = "shared"\n  cpus = 2\n  memory = "2gb"\n';
  assert.deepEqual(m.vmOf(old), { kind: "shared", cpus: 2, memoryMb: 2048 });
  assert.deepEqual(m.vmOf('[[vm]]\n  size = "shared-cpu-2x"\n'), { kind: "shared", cpus: 2, memoryMb: null });
  assert.deepEqual(m.vmOf('[[vm]]\n  size = "performance-2x"\n  memory = "4gb"\n'), { kind: "performance", cpus: 2, memoryMb: 4096 });
  assert.equal(m.vmOf("[env]\n  PORT = \"3000\"\n"), null);
  assert.equal(m.memoryMb("512mb"), 512); assert.equal(m.memoryMb("1024"), 1024); assert.equal(m.memoryMb("lots"), null);
  const live = m.liveOf([{ Process: "app", Count: 1, CPUKind: "performance", CPUs: 1, Memory: 2048, Regions: { fra: 1 } }]);
  assert.deepEqual(live, { kind: "performance", cpus: 1, memoryMb: 2048 });
  assert.deepEqual(m.compare(m.vmOf(toml), live), []);
  // the night of 24 December: fly.toml said shared, 2 CPUs; the machine had just been moved to performance-1x
  assert.deepEqual(m.compare(m.vmOf(old), live), ['CPU kind: fly.toml "shared", the live machine "performance"', "CPUs: fly.toml 2, the live machine 1"]);
  assert.equal(m.liveOf([]), null); assert.equal(m.liveOf({ error: "x" }), null);
  assert.match(m.selfCheck(toml.replace('MACHINE_CPUS = "1"', 'MACHINE_CPUS = "2"'))[0], /MACHINE_CPUS is 2 but its \[\[vm\]\] block says 1/);
  const wf = src(".github/workflows/deploy.yml");
  const check = wf.indexOf("node scripts/fly-size-check.mjs fly.toml"), deploy = wf.indexOf("flyctl deploy");
  assert.ok(check > 0 && check < deploy, "the size check runs before the deploy");
  assert.match(wf, /flyctl scale show --json -a "\$FLY_APP" \| node scripts\/fly-size-check\.mjs/);
});

// ---- 6. the machine size on the health page
test("the health check says how many CPUs and how much memory the machine has, and whether that is what fly.toml asked for", async () => {
  const { machineSize } = await import("../lib/machine-size");
  assert.deepEqual(machineSize({ MACHINE_CPUS: "1", MACHINE_MEMORY_MB: "2048", FLY_VM_MEMORY_MB: "2048" }, 1), { cpus: 1, memoryMb: 2048, expected: { cpus: 1, memoryMb: 2048 }, matches: true });
  assert.equal(machineSize({ MACHINE_CPUS: "1", MACHINE_MEMORY_MB: "2048", FLY_VM_MEMORY_MB: "2048" }, 2).matches, false, "a shared-cpu-2x machine where fly.toml says one CPU");
  assert.equal(machineSize({ MACHINE_CPUS: "1", MACHINE_MEMORY_MB: "2048", FLY_VM_MEMORY_MB: "4096" }, 1).matches, false);
  assert.equal(machineSize({}, 4).matches, null, "nothing asked for: nothing compared (a laptop)");
  assert.equal(machineSize({ MACHINE_CPUS: "1" }, 1).matches, true, "no memory from Fly: only the CPUs compared");
  const { machineSizeIfHosted } = await import("../lib/machine-size");
  assert.equal(machineSizeIfHosted({}), null, "not on a host that sets a size: the health answer stays as it was");
  assert.equal(machineSizeIfHosted({ FLY_VM_MEMORY_MB: "2048", MACHINE_CPUS: "1" })?.expected.cpus, 1);
  assert.match(src("app/api/health/route.ts"), /\.\.\.\(machine \? \{ machine \} : \{\}\) \}, \{ headers \}/);
  assert.match(src("app/api/review/updates/groups/route.ts"), /machine: machineSizeIfHosted\(\)/);
  assert.match(src("components/UpdateGroups.tsx"), /data\.machine\?\.matches === false/);
});

// ---- 2. recent results while the vendor is out
function miniDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT, external_id TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT, name TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, winner_id INTEGER, method TEXT, end_round INTEGER, rounds INTEGER, status TEXT);`);
  return db;
}
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

test("the results source can look only at fights held in the last N days; the nightly job does so for two weeks, from fresh pages", async () => {
  const { fightersToLook } = await import("../lib/watch/results");
  const db = miniDb();
  db.exec(`INSERT INTO boxers VALUES (1, 'Recent One', 'Recent_One', 'R1'), (2, 'Old One', 'Old_One', 'O1'), (3, 'No Article', NULL, 'N1'), (4, 'Opponent', 'Opponent', 'P1');
    INSERT INTO events VALUES (1, '${daysAgo(5)}', 'last week'), (2, '${daysAgo(60)}', 'two months ago'), (3, '${daysAgo(-7)}', 'next week');
    INSERT INTO bouts VALUES (1, 'B1', 1, 1, 3, NULL, NULL, NULL, 10, NULL), (2, 'B2', 2, 2, 3, NULL, NULL, NULL, 10, NULL), (3, 'B3', 3, 4, 3, NULL, NULL, NULL, 10, NULL);`);
  assert.deepEqual(fightersToLook(db).map((f) => f.name), ["Recent One", "Old One"], "every past fight with no result");
  assert.deepEqual(fightersToLook(db, undefined, 14).map((f) => f.name), ["Recent One"], "only the last two weeks");
  assert.deepEqual(fightersToLook(db, 1, 90).map((f) => f.name), ["Recent One"], "most recent first, limited");
  const { RECENT_RESULTS } = await import("../lib/nightly");
  assert.deepEqual({ ...RECENT_RESULTS }, { days: 14, fighters: 60 });
  assert.match(src("lib/nightly.ts"), /name === "results" \? \["--recent", String\(RECENT_RESULTS\.days\), "--limit", String\(RECENT_RESULTS\.fighters\)\]/);
  const watch = src("scripts/watch.ts");
  assert.match(watch, /refresh: flag\("refresh"\) \|\| !!arg\("recent"\)/, "fresh pages: last week's result is not in a cached copy");
  assert.match(watch, /--recent N \(days, 1-999\) is for --source results only/);
  assert.match(src("fly.toml"), /WATCH_SOURCES = "history:nightly,results:nightly"/);
});

test("visitors are told when the data is old, why and until when; nothing on demo data", () => {
  const c = src("components/DataLagNotice.tsx");
  assert.match(c, /process\.env\.BOXING_PROVIDER !== "licensed"\) return null/);
  assert.match(c, /if \(!last \|\| !age\?\.stale\) return null/);
  assert.match(c, /our data supplier's next update is due \{when\}/);
  assert.match(src("app/[locale]/page.tsx"), /<DataLagNotice \/>/);
  assert.match(src("app/[locale]/data/page.tsx"), /<DataLagNotice \/>/);
});

// ---- 3 and 4 share the accounts database
async function accounts() {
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
  return { main, acc, admin: await mk("ada_r250", "admin"), editor: await mk("ed_r250", "editor") };
}
let ctx: Awaited<ReturnType<typeof accounts>>;
const get = async () => (ctx ??= await accounts());

test("the administrators' corrections have their own tab, for administrators only, retired ones too; only an administrator settles one", async () => {
  const { main, acc, admin, editor } = await get();
  const C = await import("../lib/accounts/corrections");
  const b = main.prepare("SELECT external_id e, method m FROM bouts WHERE method = 'UD' AND winner_id IS NOT NULL ORDER BY id LIMIT 1").get() as { e: string; m: string };
  const r = C.adminCorrectBout(admin, { boutExt: b.e, method: "MD", sourceUrl: "https://www.example.org/report", quote: "a majority decision after twelve rounds", reason: "The judges' cards were two to one with a draw." }, main, acc);
  assert.ok(r.ok);
  C.applyCorrections(main, acc);
  const rows = C.reportQueue(admin, main, { kind: "admin" }, acc);
  assert.equal(rows.length, 1); assert.equal(rows[0].byAdmin, true); assert.equal(rows[0].note, "The judges' cards were two to one with a draw."); assert.equal(rows[0].state, "active");
  assert.deepEqual(C.reportQueue(editor, main, { kind: "admin" }, acc), [], "editors do not see the tab");
  assert.equal(C.reportQueue(admin, main, { kind: "error", status: "accepted" }, acc).length, 1, "still among the accepted corrections as before");
  assert.deepEqual(C.settleFlagged(editor, rows[0].id, "retire", "Not convinced by it.", main, acc), { ok: false, error: "forbidden" });
  const done = C.settleFlagged(admin, rows[0].id, "retire", "The source was a fan site.", main, acc);
  assert.ok(done.ok);
  assert.equal(C.reportQueue(admin, main, { kind: "admin" }, acc)[0].state, "retired", "a retired one stays in the list");
  assert.equal((main.prepare("SELECT method m FROM bouts WHERE external_id = ?").get(b.e) as { m: string }).m, b.m, "the feed's value is back");
  assert.match(src("app/api/review/reports/route.ts"), /\(kind === "about_me" \|\| kind === "admin"\) && user\.role !== "admin"/);
  assert.match(src("components/ReportQueue.tsx"), /\["admin", t\("Administrators’ corrections"\)\]/);
});

test("a waiting row checked and found unsourced moves to its group's checked part, last, with its note; it can be put back; approve-all stays refused", async () => {
  const { main, acc, admin, editor } = await get();
  const { markChecked } = await import("../lib/watch/checked");
  const { proposalGroups, decideGroup } = await import("../lib/watch/groups");
  const { listProposals } = await import("../lib/watch/proposals");
  const ins = acc.prepare("INSERT INTO proposals (source, kind, target_key, label, new_json, evidence_json, fingerprint, first_seen, last_seen) VALUES ('wikipedia:history', 'fight_added', ?, ?, '{}', ?, ?, '2026-12-24', '2026-12-24')");
  const disputed = JSON.stringify({ corroboration: "the two fighters' articles disagree" }), both = JSON.stringify({ corroboration: "both fighters' articles agree" });
  const ids = [1, 2, 3].map((i) => Number(ins.run(`fight|d${i}|`, `A${i} v B${i}, 1987-0${i}-10 (Somewhere): A${i} won by KO, round 3 of 10 (Wikipedia; no card held that night, a new one is written)`, disputed, `f${i}`).lastInsertRowid));
  ins.run("fight|n1|", "C v D, 1995-05-01 (Las Vegas): C won by UD, round 12 of 12 (Wikipedia; added to the card held that night)", both, "g1");
  ins.run("fight|n2|", "E v F, 2003-06-01 (London): E won by TKO, round 5 of 12 (Wikipedia; no card held that night, a new one is written)", both, "g2");
  assert.deepEqual(markChecked(editor, [ids[0]], "Three sources looked at, none agree.", acc), { ok: false, error: "forbidden" });
  assert.deepEqual(markChecked(admin, [ids[0]], "no", acc), { ok: false, error: "note_required" });
  assert.deepEqual(markChecked(admin, [ids[0], ids[1]], "Checked BoxNews, UPI and the IBRO: no trustworthy source.", acc), { ok: true, changed: 2 });
  const groups = proposalGroups(acc);
  assert.deepEqual(groups.map((g) => [g.field, g.count]), [["fight.both_articles", 2], ["fight.disputed", 1], ["fight.disputed.checked", 2]], "the checked part comes last");
  const bothGroup = groups.find((g) => g.field === "fight.both_articles")!;
  assert.deepEqual(Object.fromEntries(bothGroup.breakdown!.map((b) => [b.label, b.count])), { "held card": 1, "new card": 1, "1990s": 1, "2000s": 1 }, "the fight groups say where each goes and when");
  const row = listProposals(acc).find((p) => p.id === ids[0])!;
  assert.equal(row.checked?.note, "Checked BoxNews, UPI and the IBRO: no trustworthy source."); assert.equal(row.checked?.by, "ada_r250"); assert.equal(row.status, "pending", "still waiting");
  assert.deepEqual(await decideGroup(admin, { source: "wikipedia:history", kind: "fight_added", field: "fight.disputed.checked", decision: "approved", note: "", expectCount: 2 }, main, acc), { error: "pick_one" }, "two versions of a fight: never all at once, checked or not");
  assert.deepEqual(markChecked(admin, [ids[0]], null, acc), { ok: true, changed: 1 });
  assert.deepEqual(proposalGroups(acc).map((g) => [g.field, g.count]), [["fight.both_articles", 2], ["fight.disputed", 2], ["fight.disputed.checked", 1]], "put back among the ones to decide");
  const log = acc.prepare("SELECT action FROM audit WHERE action LIKE 'update.%checked' ORDER BY id").all() as { action: string }[];
  assert.deepEqual(log.map((l) => l.action), ["update.checked", "update.unchecked"]);
  assert.match(src("app/api/review/updates/checked/route.ts"), /isRole\(user, "admin"\)/);
});

// ---- 5. the retirement-round check
test("a retirement's round as the prose tells it: the round not answered means the round before it", async () => {
  const { finishedRound, ordinal } = await import("../lib/rtd-check");
  assert.equal(ordinal("third"), 3); assert.equal(ordinal("11th"), 11); assert.equal(ordinal("eight"), 8); assert.equal(ordinal("x"), null);
  const r = (s: string) => finishedRound(s)?.round ?? null;
  assert.equal(r("Hearns could not answer the bell for the third round after injuring his ankle."), 2);
  assert.equal(r("Johnson failed to come out for the eighth round."), 7);
  assert.equal(r("Cermeño retired after the tenth round despite knocking Kubo down in the seventh."), 10);
  assert.equal(r("He stayed on his stool at the end of the ninth round."), 9);
  assert.equal(r("His corner retired him between rounds 6 and 7."), 6);
  assert.equal(r("Galvano could not come out of his corner for round 4."), 3);
  assert.equal(r("He won the third round on all cards."), null, "no retirement in it");
  assert.equal(r("The fight was stopped in the fourth round."), null, "a stoppage inside a round is not a retirement");
});

test("the check reads the cached articles, lists the fights whose held round differs, and changes nothing", async () => {
  const { checkRetirements } = await import("../lib/rtd-check");
  const db = miniDb();
  db.exec(`INSERT INTO boxers VALUES (1, 'Uriah Grant', 'Uriah_Grant', 'G'), (2, 'Thomas Hearns', 'Thomas_Hearns', 'H'), (3, 'Shun Kubo', 'Shun_Kubo', 'K'), (4, 'Nehomar Cermeño', NULL, 'C');
    INSERT INTO events VALUES (1, '2000-04-08', 'Detroit'), (2, '2017-04-09', 'Kobe');
    INSERT INTO bouts VALUES (1, 'GH', 1, 1, 2, 1, 'RTD', 3, 12, NULL), (2, 'KC', 2, 3, 4, 3, 'RTD', 10, 12, NULL);`);
  const cache = path.join(tmp, "cache");
  fs.mkdirSync(cache);
  fs.writeFileSync(path.join(cache, "Uriah_Grant.json"), JSON.stringify({ wikitext: "Grant was a cruiserweight.\n== Career ==\nIn April 2000 he met Thomas Hearns in Detroit. Hearns could not answer the bell for the third round after hurting his ankle.\n{| class=\"wikitable\"\n|RTD||3\n|}" }));
  fs.writeFileSync(path.join(cache, "Shun_Kubo.json"), JSON.stringify({ wikitext: "Kubo won the WBA title on April 9, 2017, by defeating Nehomar Cermeño, who retired after the tenth round." }));
  const before = JSON.stringify(db.prepare("SELECT * FROM bouts").all());
  const rep = checkRetirements(db, cache);
  assert.equal(rep.checked, 2); assert.equal(rep.withText, 2); assert.equal(rep.agree, 1, "Kubo v Cermeño: RTD 10, the round just finished");
  assert.deepEqual(rep.differ.map((f) => [f.boutId, f.held, f.says, f.article]), [[1, 3, 2, "Uriah_Grant"]], "Grant v Hearns held RTD 3: the round just finished was 2");
  assert.equal(JSON.stringify(db.prepare("SELECT * FROM bouts").all()), before, "nothing changed");
  assert.match(src("package.json"), /"rtd:check": "tsx scripts\/rtd-check\.ts"/);
});

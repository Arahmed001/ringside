import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tempDb } from "./helpers";

/**
 * Round 253: the hand-over when the vendor's data comes back (1), the catch-up paced and split over nights (2), the vendor's allowance left (3), and KO or
 * TKO as the articles' words tell it (4).
 */
const cleanup = tempDb("r253");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r253-"));
after(async () => { (await import("../lib/accounts/store")).closeAccountsDb(); cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

// ---- 1. the hand-over
test("a correction on a Wikipedia fight moves to the vendor's copy (corners swapped), the copy goes, and where the vendor differs is kept", async () => {
  const main = await (await import("../lib/db")).getDb();
  const acc = (await import("../lib/accounts/store")).accountsDb();
  const { handOver, loadHandovers, swapCorners } = await import("../lib/watch/handover");
  const { applyCorrections } = await import("../lib/accounts/corrections");
  assert.equal(swapCorners("result", "red|TKO"), "blue|TKO"); assert.equal(swapCorners("result", "draw|D"), "draw|D"); assert.equal(swapCorners("end_round", "5"), "5");
  const [a, b] = main.prepare("SELECT id, external_id ext FROM boxers ORDER BY id LIMIT 2 OFFSET 30").all() as { id: number; ext: string }[];
  const ev = (ext: string, date: string) => { main.prepare("INSERT INTO events (external_id, name, date) VALUES (?, 'card', ?)").run(ext, date); return (main.prepare("SELECT id FROM events WHERE external_id = ?").get(ext) as { id: number }).id; };
  main.prepare("INSERT INTO bouts (external_id, event_id, red_id, blue_id, winner_id, method, end_round, rounds, weight_class) VALUES ('wikipedia:bout:r253', ?, ?, ?, ?, 'KO', 5, 10, 'Welterweight')").run(ev("wikipedia:event:2026-12-27:r253", "2026-12-27"), a.id, b.id, a.id);
  acc.prepare("INSERT INTO reports (kind, target_type, target_ext, field, proposed_value, shown_value, source_url, quote, status, state, by_admin, created_at) VALUES ('error', 'bout', 'wikipedia:bout:r253', 'result', 'red|TKO', 'red|KO', 'https://example.org/r', 'the referee waved it off in the fifth', 'accepted', 'active', 1, '2026-12-28T00:00:00Z')").run();
  applyCorrections(main, acc);
  // the vendor brings the fight with the corners the other way round, as a KO in round 6
  main.prepare("INSERT INTO bouts (external_id, event_id, red_id, blue_id, winner_id, method, end_round, rounds, weight_class) VALUES ('r253-vendor', ?, ?, ?, ?, 'KO', 6, 10, 'Welterweight')").run(ev("r253-vendor-card", "2026-12-27"), b.id, a.id, a.id);
  const file = path.join(tmp, "handover.json");
  const h = handOver(main, acc, file, "2027-01-04T04:00:00Z");
  const mine = h.find((x) => x.vendorBoutId === (main.prepare("SELECT id FROM bouts WHERE external_id = 'r253-vendor'").get() as { id: number }).id)!;
  assert.deepEqual(mine.carried, ["result"]);
  assert.deepEqual(mine.differs, ["endRound"], "the method difference is settled by the moved correction; the round is not");
  assert.equal(main.prepare("SELECT COUNT(*) n FROM bouts WHERE external_id = 'wikipedia:bout:r253'").get()!.n, 0, "the Wikipedia copy is gone");
  const v = main.prepare("SELECT method, winner_id w FROM bouts WHERE external_id = 'r253-vendor'").get() as { method: string; w: number };
  assert.deepEqual([v.method, v.w], ["TKO", a.id], "the correction now stands on the vendor's copy, the same fighter winning");
  const r = acc.prepare("SELECT target_ext, proposed_value FROM reports WHERE source_url = 'https://example.org/r'").get() as { target_ext: string; proposed_value: string };
  assert.deepEqual([r.target_ext, r.proposed_value], ["r253-vendor", "blue|TKO"], "the corners are swapped in it");
  assert.ok(acc.prepare("SELECT 1 x FROM audit WHERE action = 'correction.handed_over'").get());
  assert.equal(loadHandovers(file).length, h.length);
  assert.match(src("lib/ingest.ts"), /handOver\(db, accountsDbIfAny\(\)\)/);
  assert.match(src("app/api/review/handover/route.ts"), /isRole\(user, "admin", "editor"\)/);
  assert.match(src("components/HandoverNotice.tsx"), /h\.differs\.length && h\.at >= since/);
});

// ---- 2. the catch-up
test("a catch-up takes the oldest results first, then the coming fights; a night takes whole fights up to its limit; the rest is said to wait", async () => {
  const { catchupOrder, chooseByMode } = await import("../lib/vendor-selection");
  const f = (r: string, b: string, e: string) => ({ redExternalId: r, blueExternalId: b, eventExternalId: e, status: "FINISHED" as const, winnerExternalId: r });
  const bouts = [f("a", "b", "jan2"), f("c", "d", "dec20"), f("e", "g", "jan20"), f("h", "i", "dec27")];
  const dateOf = new Map([["jan2", "2027-01-02"], ["dec20", "2026-12-20"], ["jan20", "2027-01-20"], ["dec27", "2026-12-27"]]);
  const order = catchupOrder(bouts as never, dateOf, ["e", "g", "a", "b", "h", "i", "c", "d"], "2027-01-04");
  assert.deepEqual(order, ["c", "d", "h", "i", "a", "b", "e", "g"]);
  assert.deepEqual(chooseByMode(bouts as never, order, 5, "groups").chosen, ["c", "d", "h", "i"], "whole fights only: the fifth fighter's opponent would not fit");
  const { skippedSummary } = await import("../lib/vendor-backfill");
  assert.match(skippedSummary({ boutsOutsideSelection: 12 })!, /12 fight\(s\) left for the next night/);
  const { configFromEnv } = await import("../lib/nightly");
  assert.deepEqual(configFromEnv({} as never).updateArgs, ["--fighters-per-night", "1000"]);
  assert.deepEqual(configFromEnv({ NIGHTLY_UPDATE_FIGHTERS: "0" } as never).updateArgs, []);
  assert.deepEqual(configFromEnv({ NIGHTLY_UPDATE_FIGHTERS: "400", RINGSIDE_NIGHTLY_UPDATE_ARGS: "--per-hour 450" } as never).updateArgs, ["--per-hour", "450", "--fighters-per-night", "400"]);
  assert.deepEqual(configFromEnv({ RINGSIDE_NIGHTLY_UPDATE_ARGS: "--fighters-per-night 50" } as never).updateArgs, ["--fighters-per-night", "50"], "your own wins");
  assert.ok(configFromEnv({ NIGHTLY_UPDATE_FIGHTERS: "lots" } as never).warnings.some((w) => /NIGHTLY_UPDATE_FIGHTERS/.test(w)));
  assert.match(src("scripts/vendor-backfill.ts"), /--fighters-per-night is for --update/);
  assert.match(src("lib/providers/boxing-data-api.ts"), /toFetch > 300 && !\(o\.perHour && o\.perHour > 0\) && o\.heldUntil !== undefined\) \{ autoPerHour = AUTO_PER_HOUR;/);
});

// ---- 3. the allowance left
test("the gateway's remaining requests are read, kept in the night's status (carried on by a night that does not ask), and shown on health", async () => {
  const { allowanceOf } = await import("../lib/providers/boxing-data-api");
  const h = new Headers({ "x-ratelimit-requests-remaining": "41800", "x-ratelimit-requests-limit": "500000", "x-ratelimit-requests-reset": "86400" });
  assert.deepEqual(allowanceOf(h, Date.parse("2027-01-04T04:00:00Z")), { remaining: 41800, limit: 500000, resetsAt: "2027-01-05T04:00Z" });
  assert.equal(allowanceOf(new Headers({ "x-ratelimit-requests-remaining": "x" }), 0), null);
  const { runNightly } = await import("../lib/nightly");
  const { publicNightly, readStatus } = await import("../lib/nightly-status");
  await (await import("../lib/db")).getDb();
  const dir = fs.mkdtempSync(path.join(tmp, "night-"));
  const db = path.join(dir, "ringside.db"); fs.copyFileSync(process.env.DATABASE_PATH!, db);
  const run = (now: string, code: string) => runNightly({ env: { DATABASE_PATH: db, ACCOUNTS_DB_PATH: path.join(dir, "accounts.db"), BOXING_API_KEY: "k".repeat(40), RINGSIDE_LOCK_DIR: dir },
    settings: {}, lockDir: dir, now: () => new Date(now), log: () => {}, updateCommand: { file: process.execPath, args: ["-e", code] } });
  await run("2027-01-04T03:30:00Z", "console.log('loaded: bouts 10'); console.log('vendor allowance: 41800 of 500000 requests left (resets at 2027-01-05T04:00Z)')");
  const st = readStatus(path.join(dir, "nightly-status.json"))!;
  assert.deepEqual(publicNightly(st)!.vendorAllowance, { remaining: 41800, limit: 500000, resetsAt: "2027-01-05T04:00Z", at: "2027-01-04T03:30:00.000Z" });
  await run("2027-01-05T03:30:00Z", "console.log('loaded: bouts 0')"); // a night the vendor's answers were all cached: no headers
  assert.equal(publicNightly(readStatus(path.join(dir, "nightly-status.json"))!)!.vendorAllowance!.remaining, 41800, "carried on");
  assert.match(src("components/VendorAllowanceNotice.tsx"), /a\.remaining \/ a\.limit >= ALLOWANCE_LOW_SHARE\) return null/);
  assert.match(src("app/[locale]/review/updates/page.tsx"), /<VendorAllowanceNotice \/>/);
});

// ---- 4. KO or TKO
test("KO or TKO is read next to the opponent's name; brackets, captions and words that belong to another name are not read", async () => {
  const { stoppageNear } = await import("../lib/stoppage-check");
  const m = (s: string, n: string) => stoppageNear(s, n)?.method ?? null;
  assert.equal(m("On May 7, 2005, Corrales defeated WBC champion José Luis Castillo via TKO in the tenth round.", "Castillo"), "TKO");
  assert.equal(m("Unable to stand up, Castillo was counted out for the first time in his career.", "Castillo"), "KO");
  assert.equal(m("He failed to beat the count against Smith in 1990.", "Smith"), "KO");
  assert.equal(m("Unable to stand up, Castillo was counted out for the first time in his career. thumb|right|Hatton and [[Floyd Mayweather Jr., 2007]].", "Mayweather"), null, "a caption");
  assert.equal(m("Chávez, (44–4 with 31 Win by TKO) knocked out visiting Andres Ledesma in the 9th.", "Ledesma"), null, "a record in brackets");
  assert.equal(m("He stopped Jesus Villareal in three rounds and after scoring a first-round TKO over Dwayne Jones in June.", "Villareal"), null, "the TKO is Jones's");
  assert.equal(m("He stopped Jesus Villareal in three rounds and after scoring a first-round TKO over Dwayne Jones in June.", "Jones"), "TKO");
  assert.equal(m("A TKO? Smith was counted out.", "Smith"), null, "both, as near: not read");
  const { checkStoppages } = await import("../lib/stoppage-check");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT, external_id TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT, name TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, winner_id INTEGER, method TEXT, end_round INTEGER, rounds INTEGER, status TEXT);
    INSERT INTO boxers VALUES (1, 'Diego Corrales', 'Diego Corrales', 'C'), (2, 'José Luis Castillo', NULL, 'L'), (3, 'Ricky Hatton', NULL, 'H'), (4, 'Kostya Tszyu', NULL, 'T');
    INSERT INTO events VALUES (1, '2005-05-07', 'Las Vegas'), (2, '2005-06-04', 'Manchester');
    INSERT INTO bouts VALUES (1, 'a', 1, 1, 2, 1, 'KO', 10, 12, NULL), (2, 'b', 2, 3, 4, 3, 'RTD', 11, 12, NULL);`);
  const cache = path.join(tmp, "stop-cache"); fs.mkdirSync(cache);
  fs.writeFileSync(path.join(cache, "Diego_Corrales.json"), JSON.stringify({ wikitext: "On May 7, 2005, Corrales defeated WBC champion José Luis Castillo via TKO in the tenth round." }));
  const r = checkStoppages(db, cache);
  assert.deepEqual([r.checked, r.withText, r.agree], [1, 1, 0], "only KO and TKO fights are read; RTD is the retirement check's");
  assert.deepEqual(r.differ.map((d) => [d.boutId, d.held, d.says]), [[1, "KO", "TKO"]]);
  const { stopCorrectLink } = await import("../components/RetirementCheck");
  assert.match(stopCorrectLink(r.differ[0]), /^\/bouts\/1\?correct=1&method=TKO&src=/);
  assert.match(src("scripts/rtd-check.ts"), /KO or TKO: \$\{st\.withText\} of \$\{st\.checked\} described/);
  assert.match(src("lib/nightly.ts"), /KO or TKO \$\{k\[1\]\} described, \$\{k\[2\]\} differ/);
});

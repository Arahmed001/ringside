import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { tempDb } from "./helpers";
import { diagnose, type Probe } from "../lib/doctor";
import { publicNightly, readStatus, statusPath, writeStatus, type NightlyStatus } from "../lib/nightly-status";

/**
 * What the nightly job's status file adds to /api/health, and to the doctor: a few facts, nothing sensitive, and no change to what `stale` means.
 */
const cleanup = tempDb("nightly-health");
after(cleanup);
const SECRET = "sk-THE-KEY-0123456789abcdef";
const file = statusPath(); // beside the throwaway database
const full = (o: Partial<NightlyStatus> = {}): NightlyStatus => ({
  version: 1, started: "2026-10-03T03:00:12.000Z", finished: "2026-10-03T03:02:40.000Z", result: "ok", exitCode: 0, exitMeaning: "done", next: "2026-10-04T03:00:00.000Z",
  steps: [
    { name: "backup", exitCode: 0, ok: true, message: `2026-10-03T03-00-12Z verified (ringside, accounts) in ${os.tmpdir()}/backups`, meaning: "done", seconds: 1.2 },
    { name: "update", exitCode: 0, ok: true, message: `applied: key ${SECRET} at /data/ringside.db`, meaning: "done", seconds: 90, peakMemoryMb: 331 },
    { name: "offsite", exitCode: null, ok: true, skipped: true, message: `rclone to s3://private-bucket/${SECRET}`, meaning: "not run", seconds: 0 },
  ], ...o,
});
const get = async () => { const { GET } = await import("../app/api/health/route"); const res = await GET(); return { res, text: await res.text() }; };

test("without the job nothing changes in /api/health", async () => {
  fs.rmSync(file, { force: true });
  const { res, text } = await get();
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(JSON.parse(text).data).sort(), ["ageHours", "stale", "updatedAt"]);
});

test("with the job: its result and exit codes appear, and no message, no path, no key, no setting", async () => {
  writeStatus(file, full());
  const { res, text } = await get();
  assert.equal(res.status, 200);
  const data = JSON.parse(text).data;
  assert.deepEqual(Object.keys(data).sort(), ["ageHours", "nightly", "stale", "updatedAt"]);
  assert.deepEqual(data.nightly, { result: "ok", startedAt: "2026-10-03T03:00:12.000Z", finishedAt: "2026-10-03T03:02:40.000Z", exitCode: 0, steps: { backup: 0, update: 0, offsite: null }, next: "2026-10-04T03:00:00.000Z" });
  // the whole answer, read as text: nothing that could be a path, a key, a bucket, a message or a setting name
  for (const bad of [SECRET, "private-bucket", "rclone", "s3://", os.tmpdir(), path.dirname(file), "ringside.db", "/data", "message", "meaning", "peakMemory", "NIGHTLY", "BOXING_API_KEY", "verified", "applied"]) assert.ok(!text.includes(bad), `the health answer must not contain ${bad}`);
  assert.ok(!/\/[a-z]/i.test(text.replace(/"\d{4}-\d{2}-\d{2}T[\d:.]+Z"/g, "")), "no path-like text at all");
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("`stale` keeps meaning what it meant: only the database decides, whatever the job says", async () => {
  const { getDb } = await import("../lib/db");
  const db = await getDb();
  const saved = process.env.BOXING_PROVIDER;
  const set = (iso: string) => { db.exec("DELETE FROM ingest_runs WHERE provider = 'boxing-data-api'"); db.prepare("INSERT INTO ingest_runs (at, provider, errors, warnings, infos, counts, dropped) VALUES (?, 'boxing-data-api', 0, 0, 0, '{}', '{}')").run(iso); };
  try {
    process.env.BOXING_PROVIDER = "licensed";
    set("2026-09-29T00:00:00.000Z"); // RINGSIDE_NOW is 2026-10-03: four days old
    writeStatus(file, full()); // the job says everything is fine
    let body = JSON.parse((await get()).text);
    assert.equal(body.data.stale, true, "a job reporting ok cannot hide old data");
    assert.equal(body.data.nightly.result, "ok");
    set("2026-10-03T00:00:00.000Z");
    writeStatus(file, full({ result: "failed", exitCode: 2, steps: [{ name: "update", exitCode: 2, ok: false, message: "x", meaning: "the vendor", seconds: 1 }] }));
    const r = await get();
    body = JSON.parse(r.text);
    assert.equal(r.res.status, 200, "a failed job is not a 503");
    assert.deepEqual([body.data.stale, body.data.nightly.result, body.data.nightly.exitCode, body.data.nightly.steps], [false, "failed", 2, { update: 2 }], "fresh data is fresh; the failure is shown beside it");
    assert.ok(r.text.includes('"stale":false'), "the text a monitor looks for is unchanged");
  } finally { if (saved === undefined) delete process.env.BOXING_PROVIDER; else process.env.BOXING_PROVIDER = saved; }
});

test("a file that is damaged, from another version, or a run killed long ago reads as none or as interrupted, never as an error", async () => {
  for (const junk of ["{not json", "[]", JSON.stringify({ version: 2, started: "2026-10-03T00:00:00Z", result: "ok", steps: [] }), JSON.stringify({ version: 1, started: "yesterday", result: "ok", steps: [] }), JSON.stringify({ version: 1, started: "2026-10-03T00:00:00Z", result: "great", steps: [] })]) {
    fs.writeFileSync(file, junk);
    assert.equal(readStatus(file), null, junk);
    const { res, text } = await get();
    assert.equal(res.status, 200);
    assert.ok(!("nightly" in JSON.parse(text).data));
  }
  writeStatus(file, full({ result: "running", finished: null, exitCode: null }));
  const day = Date.parse("2026-10-03T03:00:12.000Z");
  assert.equal(publicNightly(readStatus(file), day + 3_600_000)!.result, "running", "an hour in: still running");
  assert.equal(publicNightly(readStatus(file), day + 7 * 3_600_000)!.result, "interrupted", "seven hours in: its container died with it");
  assert.equal(publicNightly(null), null);
  fs.rmSync(file, { force: true });
});

test("the doctor reads the last result: ok, a failure, a failed off-host copy, and a schedule that never ran", () => {
  const probe = (n: NightlyStatus | null, withProbe = true): Probe => ({
    dir: () => ({ exists: true, writable: true }),
    db: () => ({ exists: true, quickCheck: "ok", lastUpdate: { at: "2026-10-03T06:17:00.000Z", provider: "boxing-data-api" }, tables: ["boxers", "events", "bouts", "users", "sessions", "picks"], rows: { boxers: 9, events: 9, bouts: 9, users: 1 }, mode: 0o600 }),
    file: () => true, newestBackup: () => new Date("2026-10-03T03:00:00Z"), freeBytes: () => 50 * 1024 ** 3,
    ...(withProbe ? { nightly: () => publicNightly(n, Date.parse("2026-10-03T12:00:00Z")) } : {}),
  });
  const run = (n: NightlyStatus | null, env: Record<string, string> = {}, withProbe = true) => diagnose({ DATABASE_PATH: "/data/ringside.db", BOXING_PROVIDER: "licensed", BOXING_API_KEY: "k".repeat(50), ...env }, probe(n, withProbe), { cwd: "/srv", now: new Date("2026-10-03T12:00:00Z"), production: true });
  const lv = (fs: ReturnType<typeof run>, id: string) => fs.filter((x) => x.id === id).map((x) => x.level);
  assert.deepEqual(lv(run(full()), "nightly"), ["ok"]);
  const bad = run(full({ result: "failed", exitCode: 2 }));
  assert.deepEqual(lv(bad, "nightly"), ["warn"]);
  assert.match(bad.find((x) => x.id === "nightly")!.message, /exit code 2, the vendor is unreachable or refused/);
  assert.ok(!JSON.stringify(bad).includes(SECRET));
  assert.deepEqual(lv(run(full({ result: "warning" })), "nightly"), ["warn"]);
  assert.deepEqual(lv(run(null, { NIGHTLY_SCHEDULE: "03:30" }), "nightly"), ["info"]);
  assert.deepEqual(lv(run(null), "nightly"), [], "a volume that never used the job says nothing about it");
  assert.deepEqual(lv(run(null, {}, false), "nightly"), [], "a probe without the reader says nothing either");
  assert.deepEqual(lv(run(null, { NIGHTLY_SCHEDULE: "03:30" }, false), "nightly-schedule"), ["ok"]);
  assert.deepEqual(lv(run(null, { NIGHTLY_SCHEDULE: "3.30pm" }), "nightly-schedule"), ["warn"]);
  assert.deepEqual(lv(run(null, { NIGHTLY_SCHEDULE: "03:30", BOXING_PROVIDER: "demo" }), "nightly-schedule"), ["info"]);
});

test("round 217: a nightly job stopped by the vendor's used-up allowance says so, in the health answer and in the doctor's sentence", async () => {
  const { describeNightly } = await import("../lib/nightly");
  const said = "Boxing Data API quota used up on /v2/fights/: You have exceeded the MONTHLY quota for Requests on your current plan, BASIC. Waiting will not help: check the plan and the key's app in the RapidAPI dashboard.";
  writeStatus(file, full({ result: "failed", exitCode: 1, steps: [{ name: "update", exitCode: 1, ok: false, message: said, meaning: "the vendor", seconds: 1 }] }));
  const p = publicNightly(readStatus(file))!;
  assert.equal(p.cause, "vendor-allowance");
  assert.ok(!JSON.stringify(p).includes("BASIC") && !JSON.stringify(p).includes("RapidAPI"), "the cause, not the vendor's message");
  assert.match(describeNightly(p)!, /loaded nothing: the vendor's request allowance is used up/);
  const { text } = await get();
  assert.equal(JSON.parse(text).data.nightly.cause, "vendor-allowance");
  // any other failure has no cause
  writeStatus(file, full({ result: "failed", exitCode: 1, steps: [{ name: "update", exitCode: 1, ok: false, message: "database is locked", meaning: "x", seconds: 1 }] }));
  assert.equal(publicNightly(readStatus(file))!.cause, undefined);
  fs.rmSync(file, { force: true });
});

test("round 230: a start that was due more than an hour ago with no new run on record is shown as missed, in health, strict health and the doctor", async () => {
  const { describeNightly } = await import("../lib/nightly");
  // a made-up late start: the 20 December run failed on the allowance and the next start is well past
  const s = full({ started: "2026-12-20T03:30:58.755Z", finished: "2026-12-20T05:28:03.157Z", result: "failed", exitCode: 2, next: "2026-12-21T03:30:00.000Z" });
  assert.equal(publicNightly(s, Date.parse("2026-12-21T04:00:00Z"))!.missed, undefined, "half an hour late: not yet");
  assert.deepEqual(publicNightly(s, Date.parse("2026-12-21T21:00:00Z"))!.missed, { due: "2026-12-21T03:30:00.000Z", hoursLate: 17.5 });
  assert.equal(publicNightly({ ...s, result: "running", finished: null, next: null }, Date.parse("2026-12-21T04:00:00Z"))!.missed, undefined, "a run under way has no next");
  assert.equal(publicNightly({ ...s, next: null }, Date.parse("2026-12-22T00:00:00Z"))!.missed, undefined, "a job run only by hand has no due start");
  assert.match(describeNightly(publicNightly(s, Date.parse("2026-12-21T21:00:00Z")))!, /^The nightly job due 2026-12-21 03:30 UTC has not started \(17.5 hours late\)\. Before that: The last nightly job/);
  // the doctor
  const probe: Probe = {
    dir: () => ({ exists: true, writable: true }),
    db: () => ({ exists: true, quickCheck: "ok", lastUpdate: { at: "2026-12-19T03:33:00.000Z", provider: "boxing-data-api" }, tables: ["boxers", "events", "bouts", "users", "sessions", "picks"], rows: { boxers: 9, events: 9, bouts: 9, users: 1 }, mode: 0o600 }),
    file: () => true, newestBackup: () => new Date("2026-12-20T03:31:00Z"), freeBytes: () => 50 * 1024 ** 3,
    nightly: () => publicNightly(s, Date.parse("2026-12-21T21:00:00Z")),
  };
  const found = diagnose({ DATABASE_PATH: "/data/ringside.db", BOXING_PROVIDER: "licensed", BOXING_API_KEY: "k".repeat(50) }, probe, { cwd: "/srv", now: new Date("2026-12-21T21:00:00Z"), production: true });
  assert.deepEqual(found.filter((x) => x.id === "nightly-missed").map((x) => x.level), ["warn"]);
  // health, with the clock pinned past the due start
  const saved = process.env.RINGSIDE_NOW;
  process.env.RINGSIDE_NOW = "2026-12-21T21:00:00Z";
  try {
    writeStatus(file, s);
    const { text } = await get();
    assert.deepEqual(JSON.parse(text).data.nightly.missed, { due: "2026-12-21T03:30:00.000Z", hoursLate: 17.5 });
    const { GET } = await import("../app/api/health/route");
    const strict = await GET(new Request("http://x/api/health?strict=1"));
    const body = JSON.parse(await strict.text());
    assert.equal(strict.status, 503);
    assert.ok(body.reasons.includes("the nightly job due 2026-12-21T03:30:00.000Z has not started"), JSON.stringify(body.reasons));
  } finally { if (saved === undefined) delete process.env.RINGSIDE_NOW; else process.env.RINGSIDE_NOW = saved; fs.rmSync(file, { force: true }); }
});

test("round 232: when the vendor's allowance resets, from the gateway's header, in the status, health, strict health, the doctor and the job's sentence", async () => {
  const { quotaResetsAt } = await import("../lib/providers/boxing-data-api");
  const now = Date.parse("2026-12-21T16:40:10Z");
  assert.equal(quotaResetsAt(new Headers({ "x-ratelimit-requests-reset": "1209600" }), now), "2027-01-04T16:41Z");
  for (const bad of [null, "", "soon", "-5", "0", "99999999999"]) assert.equal(quotaResetsAt(new Headers(bad === null ? {} : { "x-ratelimit-requests-reset": bad }), now), null, String(bad));
  const { describeNightly } = await import("../lib/nightly");
  const said = "Boxing Data API quota used up on /v2/fights/: You have exceeded the MONTHLY quota for Requests on your current plan, MEGA. Waiting will not help: check the plan and the key's app in the RapidAPI dashboard. The allowance resets at 2027-01-04T16:41Z (the gateway's count).";
  const s = full({ result: "failed", exitCode: 2, steps: [{ name: "update", exitCode: 2, ok: false, message: said, meaning: "the vendor", seconds: 1 }] });
  const p = publicNightly(s)!;
  assert.equal(p.cause, "vendor-allowance");
  assert.equal(p.allowanceResetsAt, "2027-01-04T16:41Z");
  assert.ok(!JSON.stringify(p).includes("MEGA"), "the date, not the vendor's message");
  assert.match(describeNightly(p)!, /once the allowance resets \(2027-01-04 16:41 UTC, the gateway says\)/);
  // a message with no date, or a date that is not one, gives none
  for (const m of [said.replace(/ The allowance resets.*$/, ""), said.replace("2027-01-04T16:41Z", "2027-13-45T99:99Z")]) assert.equal(publicNightly(full({ result: "failed", exitCode: 2, steps: [{ name: "update", exitCode: 2, ok: false, message: m, meaning: "x", seconds: 1 }] }))!.allowanceResetsAt, undefined);
  const probe: Probe = {
    dir: () => ({ exists: true, writable: true }),
    db: () => ({ exists: true, quickCheck: "ok", lastUpdate: { at: "2026-12-19T03:33:00.000Z", provider: "boxing-data-api" }, tables: ["boxers", "events", "bouts", "users", "sessions", "picks"], rows: { boxers: 9, events: 9, bouts: 9, users: 1 }, mode: 0o600 }),
    file: () => true, newestBackup: () => new Date("2026-12-21T03:31:00Z"), freeBytes: () => 50 * 1024 ** 3,
    nightly: () => p,
  };
  const found = diagnose({ DATABASE_PATH: "/data/ringside.db", BOXING_PROVIDER: "licensed", BOXING_API_KEY: "k".repeat(50) }, probe, { cwd: "/srv", now: new Date("2026-10-03T12:00:00Z"), production: true });
  assert.match(found.find((x) => x.id === "nightly")!.message, /allowance is used up until 2027-01-04 16:41 UTC/);
  try {
    writeStatus(file, s);
    const { GET } = await import("../app/api/health/route");
    const body = JSON.parse(await (await GET(new Request("http://x/api/health?strict=1"))).text());
    assert.ok(body.reasons.includes("the last nightly job loaded nothing: the vendor's request allowance is used up until 2027-01-04T16:41Z"), JSON.stringify(body.reasons));
    assert.equal(JSON.parse(await (await GET(new Request("http://x/api/health"))).text()).data.nightly.allowanceResetsAt, "2027-01-04T16:41Z");
  } finally { fs.rmSync(file, { force: true }); }
});

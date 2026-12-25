import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Round 262: a first name taught from "Boxes set aside" (1); KO, TKO and DQ rows two articles agree on (2); missing titles asked again after 90 days (3);
 * a night the vendor's allowance stopped is a warning, not a failure (4); how many fights a place correction changes (5).
 */
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

test("1. a first name taught from the boxes set aside fits from then on; the route is for administrators", async () => {
  const { givenFits, firstNamesSetAsideWith, setFirstNames } = await import("../lib/fight-infobox");
  const box = `{{Infobox boxing match\n| fight date = May 5, 2018\n| fighter1 = Kid Gavilan\n| fighter2 = Billy Graham\n}}`;
  const aside = firstNamesSetAsideWith(box, "Gerardo Gavilan", "Billy Graham");
  assert.deepEqual(aside, { box: "Kid Gavilan v Billy Graham", names: [{ fighter: "Gerardo Gavilan", surname: "gavilan", held: "gerardo", box: "kid" }] });
  assert.equal(givenFits("kid gavilan", "gerardo gavilan", "gavilan"), false);
  setFirstNames([{ surname: "gavilan", held: "gerardo", box: "kid" }]);
  try {
    assert.equal(givenFits("kid gavilan", "gerardo gavilan", "gavilan"), true, "taught");
    assert.equal(givenFits("kid paul", "gerardo paul", "paul"), false, "only for that surname");
    assert.equal(firstNamesSetAsideWith(box, "Gerardo Gavilan", "Billy Graham"), null, "read, so no longer set aside");
  } finally { setFirstNames([]); }
  assert.match(src("lib/accounts/store.ts"), /CREATE TABLE IF NOT EXISTS first_names \(/);
  const route = src("app/api/review/first-names/route.ts");
  assert.match(route, /if \(!isRole\(user, "admin"\)\) return fail/);
  assert.match(route, /audit\(acc, user\.username, "first_name\.taught"/);
  assert.match(src("scripts/rtd-check.ts"), /setFirstNames\(acc\.prepare\("SELECT surname, held, box FROM first_names"\)/);
  assert.match(src("components/RetirementCheck.tsx"), /"\/api\/review\/first-names", "POST"/);
});

test("2. the KO, TKO and DQ rows read from sentences that two articles agree on can be ticked together", () => {
  const s = src("lib/stoppage-check.ts");
  assert.match(s, /articles: f\.says === "RTD" \? 1 : agreeing\(stoppageNear, f\.says, fromBox \? fromBox\.article : null\)/); // round 267: a corner retirement read in the words is one article
  assert.match(s, /articles: agreeing\(dqNear, f\.says/);
  const c = src("components/RetirementCheck.tsx");
  assert.match(c, /f\.origin !== "box" && \(f\.articles \?\? 0\) >= 2/);
  assert.match(c, /t\("Tick the \{n\} two articles agree on"/);
});

test("3. a title missing for more than 90 days is asked again; old lists count from the first run that reads them", async () => {
  const { loadMissing, saveMissing, MISSING_RECHECK_DAYS } = await import("../lib/rtd-check");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r262-"));
  const now = Date.parse("2026-12-25T12:00:00Z");
  fs.writeFileSync(path.join(dir, "_missing-fight-articles.json"), JSON.stringify(["A vs. B", "C vs. D", "E vs. F"]));
  fs.writeFileSync(path.join(dir, "_missing-since.json"), JSON.stringify({ "A vs. B": "2026-09-01", "C vs. D": "2026-12-01" }));
  const m = loadMissing(dir, now);
  assert.equal(MISSING_RECHECK_DAYS, 90);
  assert.deepEqual([...m.missing].sort(), ["C vs. D", "E vs. F"], "A vs. B was missing 115 days ago: asked again");
  assert.equal(m.expired, 1);
  assert.equal(m.since["E vs. F"], "2026-12-25", "an undated title counts from today");
  m.missing.add("A vs. B"); // asked again and missing again
  saveMissing(dir, m.missing, m.since, now);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "_missing-since.json"), "utf8")), { "A vs. B": "2026-12-25", "C vs. D": "2026-12-01", "E vs. F": "2026-12-25" });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "_missing-fight-articles.json"), "utf8")), ["A vs. B", "C vs. D", "E vs. F"]);
  fs.rmSync(dir, { recursive: true });
  assert.match(src("scripts/rtd-check.ts"), /const \{ missing, since, expired \} = loadMissing\(cacheDir\)/);
});

test("4. a night whose update the vendor refused only for its allowance is a warning, not a failure", async () => {
  const { runNightly } = await import("../lib/nightly");
  const { makeTemplate, makeVolume } = await import("./nightly-helpers");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "r262-night-"));
  const v = makeVolume(await makeTemplate(root), "allowance");
  const said = "Boxing Data API quota used up on /v2/fights/: You have exceeded the MONTHLY quota. The allowance resets at 2027-01-03T13:03Z";
  const r = await runNightly({
    env: { DATABASE_PATH: v.db, ACCOUNTS_DB_PATH: v.accounts, BOXING_API_KEY: "test-key-not-real", RINGSIDE_LOCK_DIR: v.lockDir }, settings: {},
    lockDir: v.lockDir, now: () => new Date("2026-12-24T03:30:00Z"), log: () => {}, updateCommand: { file: process.execPath, args: ["-e", `console.log(${JSON.stringify(said)}); process.exit(2)`] },
  });
  const upd = r.status?.steps.find((s) => s.name === "update");
  assert.equal(upd?.ok, false);
  assert.equal(r.status?.result, "warning", "not counted as failed");
  assert.equal(r.exitCode, 0);
  const { publicNightly, failedInARow } = await import("../lib/nightly-status");
  const p = publicNightly(r.status!)!;
  assert.equal(p.cause, "vendor-allowance");
  assert.equal(failedInARow([{ startedAt: r.status!.started, finishedAt: r.status!.finished, result: r.status!.result, exitCode: 0, update: 2 }]), 0);
  fs.rmSync(root, { recursive: true });
});

test("5. a place row says how many fights its card holds, and the confirmation adds them up", () => {
  assert.match(src("lib/stoppage-check.ts"), /set: fix, card: b\.card \}/);
  const c = src("components/RetirementCheck.tsx");
  assert.match(c, /t\("goes on \{n\} fights"/);
  assert.match(c, /t\("The places ticked go on \{m\} fights in all \(each on its whole card\)\."/);
});

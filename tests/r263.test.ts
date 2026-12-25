import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Round 263: a taught first name removed (1); the other Wikipedias as a second source (2); guessing stops when it runs dry (3); the names taught listed (4);
 * a night refused only for the vendor's allowance not counted as failed (5).
 */
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

test("1 and 4. the names taught are listed with who taught them; an administrator removes one, audited", () => {
  const r = src("app/api/review/first-names/route.ts");
  assert.match(r, /export async function DELETE/);
  assert.match(r, /DELETE[\s\S]*?if \(!isRole\(user, "admin"\)\)/, "administrators only");
  assert.match(r, /audit\(acc, user\.username, "first_name\.removed"/);
  assert.match(r, /LEFT JOIN users u ON u\.id = f\.added_by/, "who taught each");
  assert.match(r, /admin: user\.role === "admin"/);
  const c = src("components/RetirementCheck.tsx");
  assert.match(c, /\/api\/review\/first-names\?id=\$\{n\.id\}`, "DELETE"/);
  assert.match(c, /t\("First names taught"\)/);
  assert.match(c, /<caption className="sr-only">\{t\("First names taught"\)\}<\/caption>/);
});

test("2. the other Wikipedias: one way of ending in the opening counts, two do not; a card only when every score is there", async () => {
  const { methodIn, cardIn, scoresIn, opening } = await import("../lib/other-wikis");
  assert.equal(methodIn("es", "{{Ficha}} Chávez ganó por nocaut técnico en el 12.º asalto."), "TKO");
  assert.equal(methodIn("es", "Ganó por nocaut en el tercer asalto."), "KO");
  assert.equal(methodIn("de", "Er gewann durch technischen K. o. in Runde 8."), "TKO");
  assert.equal(methodIn("de", "Er gewann durch K. o. in Runde 8."), "KO");
  assert.equal(methodIn("fr", "Victoire par disqualification au 7e round."), "DQ");
  assert.equal(methodIn("es", "Ganó por nocaut; en la revancha, por descalificación."), null, "two ways of ending: no vote");
  assert.equal(methodIn("it", "Incontro di pugilato."), null);
  assert.equal(opening("Intro KO\n{| class=wikitable\n| TKO\n|}"), "Intro KO", "a results table below is not read");
  assert.deepEqual(scoresIn("Tarjetas: 117–111, 116&ndash;112 y 115{{ndash}}113."), ["117-111", "116-112", "115-113"]);
  assert.equal(cardIn("117–111, 116–112, 112–116", ["117-111", "116-112", "116-112"]), true, "either way round, each once");
  assert.equal(cardIn("117–111, 116–112", ["117-111", "116-112", "115-113"]), false);

  const { otherVotes } = await import("../lib/other-wikis");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r263-"));
  const fetchImpl = (async (url: string) => {
    const u = new URL(url), p = u.searchParams;
    if (p.get("prop") === "langlinks") return new Response(JSON.stringify({ query: { pages: [{ title: "Julio César Chávez vs. Meldrick Taylor", langlinks: [{ lang: "es", title: "Chávez contra Taylor" }, { lang: "ja", title: "x" }] }, { title: "A vs. B" }] } }));
    assert.equal(u.hostname, "es.wikipedia.org");
    return new Response(JSON.stringify({ parse: { title: "Chávez contra Taylor", revid: 1, wikitext: "Chávez ganó por nocaut técnico en el último asalto." } }));
  }) as unknown as typeof fetch;
  const before = process.env.WIKIMEDIA_CONTACT;
  process.env.WIKIMEDIA_CONTACT = "tests@example.invalid";
  const qs = [{ article: "Julio_César_Chávez_vs._Meldrick_Taylor", kind: "method" as const, says: "TKO" }, { article: "A_vs._B", kind: "method" as const, says: "KO" }, { article: "Some_Boxer", kind: "method" as const, says: "KO" }];
  const ov = await otherVotes(qs, { cacheDir: dir, fetchNew: true, fetchImpl, sleep: async () => {} }).finally(() => { if (before === undefined) delete process.env.WIKIMEDIA_CONTACT; else process.env.WIKIMEDIA_CONTACT = before; });
  assert.deepEqual(ov.votes[0]?.map((v) => [v.lang, v.says, v.agrees]), [["es", "TKO", true]]);
  assert.equal(ov.run.pages, 1);
  assert.equal(ov.votes.filter(Boolean).length, 1, "a fighter's article without a record row to read is not looked up; a fight with no other page gives nothing");
  // the second run reads the cache, asking nothing
  const again = await otherVotes(qs, { cacheDir: dir, fetchNew: false, fetchImpl: (() => { throw new Error("asked"); }) as unknown as typeof fetch });
  assert.equal(again.votes.filter(Boolean).length, 1);
  assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith(".json")), "kept in a folder the English readers skip");
  fs.rmSync(dir, { recursive: true });
  const s = src("scripts/rtd-check.ts");
  assert.match(s, /f\.articles = \(f\.articles \?\? 1\) \+ countedAgreeing\(v\)/); // round 265: record tables not counted
  assert.match(s, /process\.argv\.includes\("--fetch"\) && !process\.argv\.includes\("--no-other-wikis"\)/);
});

test("3. guessing stops after DRY_REQUESTS requests in a row find nothing; no guess where neither fighter has an article", async () => {
  const { DRY_REQUESTS } = await import("../lib/rtd-check");
  assert.equal(DRY_REQUESTS, 10);
  const s = src("scripts/rtd-check.ts");
  assert.match(s, /if \(!keepGuessing && dry >= DRY_REQUESTS\)/);
  assert.match(s, /if \(i >= counts\.linked\) dry = have\.size \? 0 : dry \+ 1;/, "the linked titles never count towards the stop");
  assert.match(src("lib/rtd-check.ts"), /const known = r\.arts === 0 \? -1 :/);
});

test("5. a night refused only for the allowance is passed over in the failed run; the nights before round 263 are taken the same way", async () => {
  const { failedInARow, withLegacyCause, appendHistory, readHistory } = await import("../lib/nightly-status");
  const e = (result: "ok" | "failed" | "warning", update: number | null, cause?: "vendor-allowance") => ({ startedAt: `2026-12-${Math.random()}`, finishedAt: null, result, exitCode: null, update, ...(cause ? { cause } : {}) });
  assert.equal(failedInARow([e("failed", 2, "vendor-allowance"), e("failed", 2, "vendor-allowance"), e("ok", 0)]), 0);
  assert.equal(failedInARow([e("failed", 1), e("failed", 2, "vendor-allowance"), e("failed", 1), e("ok", 0)]), 2, "passed over, not ending the run");
  const legacy = [e("failed", 2), e("failed", 2), e("failed", 1)];
  assert.equal(failedInARow(withLegacyCause(legacy, "vendor-allowance")), 1, "the refused nights before round 263, while the latest says the allowance");
  assert.equal(failedInARow(withLegacyCause(legacy, undefined)), 3, "not without the allowance said");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r263-"));
  const file = path.join(dir, "nightly-history.json");
  appendHistory(file, { version: 1, started: "2026-12-25T03:30:00Z", finished: "2026-12-25T03:40:00Z", result: "ok", exitCode: 0, exitMeaning: "done", next: null, steps: [{ name: "update", exitCode: null, ok: true, skipped: true, message: "not asked: the vendor's request allowance is used up until 2027-01-03 13:03 UTC", meaning: "not run", seconds: 0 }] } as never);
  assert.equal(readHistory(file)[0].cause, "vendor-allowance");
  fs.rmSync(dir, { recursive: true });
});

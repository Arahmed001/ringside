import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Round 264: other Wikipedias' record tables in fighters' articles (1); rows where they side with the site (2); corner retirements' rounds (3); the run's
 * numbers (4); last night's vendor wait beside "Found last night" (5).
 */
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
const table = (rows: string[]) => `Intro.\n{| class="wikitable"\n! N.º !! Resultado !! Rival !! Tipo !! Asalto !! Fecha\n${rows.map((r) => `|-\n| ${r}`).join("\n")}\n|}`;

test("1. a fighter's record table: the one row naming the opponent and year is read; none or two give nothing", async () => {
  const { recordRow, methodInText } = await import("../lib/other-wikis");
  const page = table(["30 || Victoria || Tony Thompson || KO || 6 (12) || 2012-07-07", "25 || Victoria || Tony Thompson || TKO || 11 (12) || 2008-07-12", "20 || Victoria || Ray Austin || KO || 2 (12) || 2007-03-10", "21 || Victoria || Ray Austin || TKO || 3 (12) || 2007-10-10"]);
  const row = recordRow(page, "Tony Thompson", "2012");
  assert.ok(row && row.includes("2012-07-07"));
  assert.equal(methodInText("es", row!), "KO");
  assert.equal(recordRow(page, "Ray Austin", "2007"), null, "two rows the same year: no vote");
  assert.equal(recordRow(page, "Nápoles", "1974"), null);
  assert.ok(recordRow(table(["1 || Victoria || José Nápoles || RTD || 6 (15) || 1974-02-09"]), "Jose Napoles", "1974"), "accents folded");
});

test("2. two or more other Wikipedias giving the held method, none the English one: the row is marked, sorted last, and left out of the bulk ticks", async () => {
  const { heldBacked } = await import("../lib/other-wikis");
  const v = (says: string, agrees = false) => ({ lang: "de" as const, title: "x", url: "u", says, agrees });
  assert.equal(heldBacked([v("KO"), v("KO"), v("KO")], "KO"), 3);
  assert.equal(heldBacked([v("KO")], "KO"), 0, "one is not enough");
  assert.equal(heldBacked([v("KO"), v("KO"), v("TKO", true)], "KO"), 0, "not when one agrees with the English article");
  const c = src("components/RetirementCheck.tsx");
  assert.match(c, /sort\(\(a, b\) => Number\(!!a\.f\.heldBacked\) - Number\(!!b\.f\.heldBacked\)\)/);
  assert.match(c, /\(f\.articles \?\? 0\) >= 2 && !f\.heldBacked/);
  assert.match(c, /!!f\.set && !f\.heldBacked/);
  assert.match(src("scripts/rtd-check.ts"), /const backed = heldBacked\(v, held\); if \(backed\) f\.heldBacked = backed;/);
});

test("3. a corner retirement's round in other languages: a retirement must be named; one round, else nothing", async () => {
  const { rtdRoundIn } = await import("../lib/other-wikis");
  assert.equal(rtdRoundIn("es", "Nápoles abandonó tras el 6.º asalto.", false), 6);
  assert.equal(rtdRoundIn("de", "Er gab nach der 7. Runde auf.", false), 7);
  assert.equal(rtdRoundIn("fr", "Abandon à la 8e reprise.", false), 8);
  assert.equal(rtdRoundIn("es", "Ganó en el 6.º asalto.", false), null, "no retirement named");
  assert.equal(rtdRoundIn("es", "Abandono; derribos en el 3.º asalto y en el 5.º asalto.", false), null, "two rounds");
  assert.equal(rtdRoundIn("es", " Victoria || José Nápoles || RTD || 6 (15) || 1974-02-09", true), 6, "the cell after the retirement's in a record row");
});

test("1 and 3. otherVotes reads a fighter's article only by its record row, one page for many questions", async () => {
  const { otherVotes } = await import("../lib/other-wikis");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r264-"));
  let parses = 0;
  const fetchImpl = (async (url: string) => {
    const p = new URL(url).searchParams;
    if (p.get("prop") === "langlinks") return new Response(JSON.stringify({ query: { pages: [{ title: "Wladimir Klitschko", langlinks: [{ lang: "es", title: "Wladimir Klitschko" }] }] } }));
    parses++;
    return new Response(JSON.stringify({ parse: { title: "Wladimir Klitschko", revid: 1, wikitext: table(["60 || Victoria || Tony Thompson || KO || 6 (12) || 2012-07-07", "61 || Victoria || Kubrat Pulev || KO || 5 (12) || 2014-11-15", "62 || Victoria || Eddie Chambers || RTD || 12 (12) || 2010-03-20"]) } }));
  }) as unknown as typeof fetch;
  const before = process.env.WIKIMEDIA_CONTACT;
  process.env.WIKIMEDIA_CONTACT = "tests@example.invalid";
  const qs = [
    { article: "Wladimir_Klitschko", kind: "method" as const, says: "TKO", held: "KO", row: { opponent: "Tony Thompson", year: "2012" } },
    { article: "Wladimir_Klitschko", kind: "method" as const, says: "TKO", held: "KO", row: { opponent: "Kubrat Pulev", year: "2014" } },
    { article: "Wladimir_Klitschko", kind: "rtd" as const, says: 11, held: 12, row: { opponent: "Eddie Chambers", year: "2010" } },
    { article: "Wladimir_Klitschko", kind: "method" as const, says: "KO" },
  ];
  const ov = await otherVotes(qs, { cacheDir: dir, fetchNew: true, fetchImpl, sleep: async () => {} }).finally(() => { if (before === undefined) delete process.env.WIKIMEDIA_CONTACT; else process.env.WIKIMEDIA_CONTACT = before; });
  assert.deepEqual(ov.votes.map((v) => v?.map((x) => [x.says, x.agrees])), [[["KO", false]], [["KO", false]], [["12", false]], undefined]);
  assert.equal(parses, 1, "the page is fetched once");
  assert.deepEqual({ ...ov.run }, { questions: 4, linked: 3, answered: 3, pages: 1, max: 200, waiting: 0 });
  fs.rmSync(dir, { recursive: true });
});

test("4 and 5. the run's other-Wikipedia numbers are shown; last night's vendor wait is said beside \"Found last night\"", () => {
  assert.match(src("scripts/rtd-check.ts"), /run\.other = queueRun \?/); // round 265: with the queue's part
  assert.match(src("components/RetirementCheck.tsx"), /run\.other && <p/);
  assert.match(src("app/api/review/updates/groups/route.ts"), /const vendorWait = night\?\.cause === "vendor-allowance"/);
  assert.match(src("components/UpdateGroups.tsx"), /data\.vendorWait && <p role="status"/);
});

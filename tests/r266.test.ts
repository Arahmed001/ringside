import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Round 266: "the site is right" (1); titles in other languages (2); fights only another language describes (3); a summary of the tab (4); KO or TKO by
 * source (5).
 */
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

test("1. a row kept as the site has it: stored, audited, undone; the check leaves it out while the article says the same", async () => {
  const { siteRightKey, SITE_RIGHT_QUESTIONS } = await import("../lib/site-right");
  assert.equal(siteRightKey("stop", 365, "TKO"), siteRightKey("stop", 365, " tko "));
  assert.notEqual(siteRightKey("stop", 365, "TKO"), siteRightKey("stop", 365, "KO"), "the article's words changed: the row comes back");
  assert.deepEqual([...SITE_RIGHT_QUESTIONS], ["rtd", "stop", "dq", "box", "titles", "place", "scores", "referee", "place-venue", "division"]); // round 268 (option 3): a whole venue
  const r = src("app/api/review/site-right/route.ts");
  assert.match(r, /POST[\s\S]*?if \(!isRole\(user, "admin"\)\)/);
  assert.match(r, /audit\(acc, user\.username, "site_right\.kept"/);
  assert.match(r, /audit\(acc, user\.username, "site_right\.undone"/);
  assert.match(src("lib/accounts/store.ts"), /CREATE TABLE IF NOT EXISTS site_right/);
  assert.match(src("lib/privacy.ts"), /site_right: \{ columns:/);
  const s = src("scripts/rtd-check.ts");
  assert.match(s, /FROM site_right/);
  assert.ok(s.indexOf("drop(\"stop\", listed.differ)") < s.indexOf("otherVotes(qs"), "left out before the other Wikipedias are asked");
  assert.match(src("components/RetirementCheck.tsx"), /t\("The site is right"\)/);
});

test("2. titles in another language: the bodies its opening names, agreeing when every body the box names is there", async () => {
  const { otherVotes } = await import("../lib/other-wikis");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r266-"));
  const fetchImpl = (async (url: string) => {
    const p = new URL(url).searchParams;
    if (p.get("prop") === "langlinks") return new Response(JSON.stringify({ query: { pages: [{ title: "A vs. B", langlinks: [{ lang: "es", title: "A contra B" }] }, { title: "C vs. D", langlinks: [{ lang: "de", title: "C gegen D" }] }] } }));
    const page = p.get("page")!;
    return new Response(JSON.stringify({ parse: { title: page, revid: 1, wikitext: page.startsWith("A") ? "Títulos del CMB y de la AMB (WBC, WBA) en juego." : "Es ging um den IBF-Titel." } }));
  }) as unknown as typeof fetch;
  const before = process.env.WIKIMEDIA_CONTACT;
  process.env.WIKIMEDIA_CONTACT = "tests@example.invalid";
  try {
    const ov = await otherVotes([
      { article: "A_vs._B", kind: "titles", says: "WBA and WBC heavyweight titles", held: "WBC" },
      { article: "C_vs._D", kind: "titles", says: "WBO title", held: "" },
    ], { cacheDir: dir, fetchNew: true, fetchImpl, sleep: async () => {} });
    assert.deepEqual(ov.votes.map((v) => v?.map((x) => [x.says, x.agrees])), [[["WBA, WBC", true]], [["IBF", false]]]);
  } finally { if (before === undefined) delete process.env.WIKIMEDIA_CONTACT; else process.env.WIKIMEDIA_CONTACT = before; fs.rmSync(dir, { recursive: true }); }
});

test("3. a held stoppage the English article gives no method for, every other language giving another, is listed apart and not ticked", () => {
  const s = src("scripts/rtd-check.ts");
  assert.match(s, /if \(v\?\.length && v\.every\(\(x\) => !x\.agrees\) && v\.every\(\(x\) => x\.says === v\[0\]\.says\)\)/);
  assert.match(s, /!\["KO", "TKO", "DQ"\]\.includes\(b\.method\) \|\| described\.has\(b\.id\)/);
  const c = src("components/RetirementCheck.tsx");
  assert.match(c, /t\("Only in another language"\)/);
  const only = c.slice(c.indexOf("const onlySection"), c.indexOf("const stopAll"));
  assert.ok(!/type="checkbox"/.test(only), "nothing in it is ticked");
});

test("4 and 5. a summary links every section; KO or TKO by source counts each source's calls", () => {
  const c = src("components/RetirementCheck.tsx");
  for (const id of ["sec-rtd", "sec-stop", "sec-dq", "sec-box", "sec-only", "sec-setaside", "sec-names", "sec-titles", "sec-place", "sec-scores", "sec-referee", "sec-overview", "sec-kept"]) assert.ok(c.includes(`"${id}"`) || c.includes("`sec-${key}`"), id);
  assert.match(c, /<nav aria-label=\{t\("Sections of this page"\)\}/);
  assert.match(c, /koTko: pairs\.filter\(\(p\) => p\.held === "KO" && p\.says === "TKO"\)\.length/);
  assert.match(c, /t\("Other-language record tables"\)/);
});

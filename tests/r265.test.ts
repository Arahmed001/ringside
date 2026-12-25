import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Round 265: record-table answers shown, not counted (1); referees in other languages (2); the queue's scores and referees checked (3); links and pages
 * asked again after 30 and 90 days (4); the agreeing pages in a correction's reason (5).
 */
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
const v = (agrees: boolean, from?: "opening" | "record") => ({ lang: "es" as const, title: "x", url: "https://es.wikipedia.org/wiki/x", says: agrees ? "TKO" : "KO", agrees, from }); // round 267: a page that does not agree gives another method

test("1. only other-language fight articles count as articles agreeing; record tables are shown, labelled", async () => {
  const { countedAgreeing } = await import("../lib/other-wikis");
  assert.equal(countedAgreeing([v(true, "record"), v(true, "record")]), 0);
  assert.equal(countedAgreeing([v(true, "opening"), v(true, "record"), v(false, "record")]), 1);
  assert.equal(countedAgreeing([v(true, "opening"), v(false, "opening")]), 0, "round 267 (option 4): split among themselves, counted neither way");
  assert.equal(countedAgreeing([v(true)]), 1, "a vote saved before round 265 (no `from`) was a fight article's");
  assert.match(src("scripts/rtd-check.ts"), /f\.articles = \(f\.articles \?\? 1\) \+ countedAgreeing\(v\)/);
  assert.match(src("components/RetirementCheck.tsx"), /o\.from === "record" \? ` \(\$\{t\("record table"\)\}\)`/);
});

test("2. the referee a page's opening names: the English article's, the site's, or neither", async () => {
  const { refereeIn } = await import("../lib/other-wikis");
  assert.equal(refereeIn("es", "| árbitro = Mills Lane\n", "Mills Lane", "Joe Cortez"), "says");
  assert.equal(refereeIn("de", "Ringrichter war Joe Cortez.", "Mills Lane", "Joe Cortez"), "held");
  assert.equal(refereeIn("fr", "L'arbitre était Mills Lane, assisté de Joe Cortez.", "Mills Lane", "Joe Cortez"), null, "both: no vote");
  assert.equal(refereeIn("it", "Lane vinse.", "Mills Lane", null), null, "no referee word near the name");
  assert.equal(refereeIn("pt", "Árbitro: Laurence Cole", "Laurence Cole", "Richard Steele"), "says");
});

test("3. the queue's scores and referees carry the other Wikipedias; a waiting proposal's evidence is refreshed", async () => {
  const { alsoIn } = await import("../lib/other-wikis");
  assert.deepEqual(alsoIn(undefined), { corroboration: "single unofficial source" });
  assert.equal(alsoIn([v(true, "opening")]).corroboration, "another Wikipedia agrees");
  assert.equal(alsoIn([v(false, "opening")]).corroboration, "single unofficial source");
  const { DatabaseSync } = await import("node:sqlite");
  const { reconcile, refreshEvidence } = await import("../lib/watch/proposals");
  const acc = new DatabaseSync(":memory:");
  acc.exec(`CREATE TABLE proposals (id INTEGER PRIMARY KEY, source TEXT, kind TEXT, target_key TEXT, label TEXT, old_json TEXT, new_json TEXT, evidence_json TEXT, fingerprint TEXT, first_seen TEXT, last_seen TEXT, status TEXT NOT NULL DEFAULT 'pending', decided_at TEXT, decided_by INTEGER, note TEXT)`);
  const c = (e: Record<string, unknown>) => ({ kind: "scores_added", targetKey: "scores|1", label: "x", old: null, new: { scores: ["115-113", "115-113", "116-112"] }, evidence: e });
  reconcile(acc, "s", [c({ corroboration: "single unofficial source" })], () => true);
  assert.equal(refreshEvidence(acc, "s", [c(alsoIn([v(true, "opening")]))]), 1);
  assert.match((acc.prepare("SELECT evidence_json e FROM proposals").get() as { e: string }).e, /another Wikipedia agrees/);
  assert.match(src("lib/watch/fight-scores.ts"), /refreshEvidence\(acc, SCORES_SOURCE_ID, changes\)/);
  assert.match(src("lib/watch/fight-referee.ts"), /refreshEvidence\(acc, REFEREE_SOURCE_ID, changes\)/);
  assert.match(src("components/UpdateQueue.tsx"), /ev\.corroboration === "another Wikipedia agrees"/);
  assert.ok(src("scripts/rtd-check.ts").indexOf("otherVotes(qq") < src("scripts/rtd-check.ts").indexOf("proposeScores(accountsDb(), sc)"), "checked before the queue is written");
});

test("4. an article with no other-language page is asked again after 30 days; a page held over 90 days is fetched again", async () => {
  const { otherVotes } = await import("../lib/other-wikis");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r265-"));
  let links = 0, parses = 0, hasEs = false;
  const fetchImpl = (async (url: string) => {
    const p = new URL(url).searchParams;
    if (p.get("prop") === "langlinks") { links++; return new Response(JSON.stringify({ query: { pages: [{ title: "A vs. B", langlinks: hasEs ? [{ lang: "es", title: "A contra B" }] : [] }] } })); }
    parses++;
    return new Response(JSON.stringify({ parse: { title: "A contra B", revid: parses, wikitext: "Ganó por nocaut técnico." } }));
  }) as unknown as typeof fetch;
  const before = process.env.WIKIMEDIA_CONTACT;
  process.env.WIKIMEDIA_CONTACT = "tests@example.invalid";
  const q = [{ article: "A_vs._B", kind: "method" as const, says: "TKO" }];
  const day = 86_400_000, t0 = Date.parse("2027-01-01T00:00:00Z");
  try {
    await otherVotes(q, { cacheDir: dir, fetchNew: true, fetchImpl, sleep: async () => {}, now: t0 });
    hasEs = true;
    await otherVotes(q, { cacheDir: dir, fetchNew: true, fetchImpl, sleep: async () => {}, now: t0 + 10 * day });
    assert.equal(links, 1, "within 30 days: not asked again");
    const r = await otherVotes(q, { cacheDir: dir, fetchNew: true, fetchImpl, sleep: async () => {}, now: t0 + 31 * day });
    assert.equal(links, 2); assert.equal(parses, 1); assert.equal(r.votes[0]?.[0].says, "TKO");
    const later = await otherVotes(q, { cacheDir: dir, fetchNew: true, fetchImpl, sleep: async () => {}, now: Date.now() + 91 * day });
    assert.equal(parses, 2, "over 90 days: fetched again"); assert.equal(later.run.refreshed, 1);
  } finally { if (before === undefined) delete process.env.WIKIMEDIA_CONTACT; else process.env.WIKIMEDIA_CONTACT = before; fs.rmSync(dir, { recursive: true }); }
});

test("5. a correction from a row other Wikipedias agree with names them in its reason; the form takes the reason", async () => {
  const { alsoReason, stopCorrectLink, bulkBody } = await import("../components/RetirementCheck");
  const f = { boutId: 7, date: "2012-07-07", red: "Wladimir Klitschko", blue: "Tony Thompson", held: "KO", says: "TKO", sentence: "Klitschko stopped Thompson in the sixth.", article: "A_vs._B", url: "https://en.wikipedia.org/wiki/A_vs._B", origin: "fight" as const, others: [v(true, "opening"), v(false, "record")] };
  assert.equal(alsoReason(f), " Also: Spanish Wikipedia https://es.wikipedia.org/wiki/x.");
  assert.equal(alsoReason({ others: [v(false)] }), "");
  assert.match(new URLSearchParams(stopCorrectLink(f).split("?")[1].split("#")[0]).get("reason") ?? "", /Also: Spanish Wikipedia/);
  assert.match(bulkBody(f, "method").reason, /Also: Spanish Wikipedia/);
  assert.match(src("components/FightCorrection.tsx"), /defaultValue=\{pre\?\.reason\}/);
});

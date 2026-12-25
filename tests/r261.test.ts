import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Round 261: which guessed titles exist asked 50 at a time, and accented pages' links read (1); the last run recorded as it goes (2); the boxes set aside
 * by first names, listed, and short forms of first names (3); the titles list by kind of difference (4); the places ticked together (5).
 */
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

test("1. which titles exist is asked 50 a request; a redirect to a fighter's article is not a fight article; accented pages' links are read", async () => {
  const { existingTitles } = await import("../lib/importers/wikipedia-champions");
  const asked: string[][] = [];
  const fetchImpl = (async (url: string) => {
    const titles = new URL(url).searchParams.get("titles")!.split("|");
    asked.push(titles);
    const pages = titles.map((t) => (t.startsWith("Gone") ? { title: t, missing: true } : t === "Ali vs. Smith" ? { title: "Muhammad Ali" } : t === "Hagler vs. Hearns II" ? { title: "Hagler vs. Hearns" } : { title: t }));
    return new Response(JSON.stringify({ query: { pages, redirects: [{ from: "Ali vs. Smith", to: "Muhammad Ali" }, { from: "Hagler vs. Hearns II", to: "Hagler vs. Hearns" }] } }), { status: 200 });
  }) as unknown as typeof fetch;
  const titles = ["Gone vs. Away", "Ali vs. Smith", "Hagler vs. Hearns II", "Ward vs. Gatti", ...Array.from({ length: 60 }, (_, i) => `Gone vs. ${i}`)];
  const before = process.env.WIKIMEDIA_CONTACT;
  process.env.WIKIMEDIA_CONTACT = "tests@example.invalid";
  const have = await existingTitles(titles, { fetchImpl, sleep: async () => {} }).finally(() => { if (before === undefined) delete process.env.WIKIMEDIA_CONTACT; else process.env.WIKIMEDIA_CONTACT = before; });
  assert.deepEqual([...have].sort(), ["Hagler vs. Hearns II", "Ward vs. Gatti"]);
  assert.deepEqual(asked.map((a) => a.length), [50, 14], "50 titles a request");
  const s = src("scripts/rtd-check.ts");
  assert.ok(s.indexOf("existingTitles(batch") < s.lastIndexOf("fetchPage(title"), "the existence check comes before any fight article is fetched"); // round 270: the fighters' own profile titles are fetched first, without one
  assert.match(s, /missing\.add\(t\); prog\.missingNew\+\+/);

  const { linkedFightTitles } = await import("../lib/rtd-check");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r261-"));
  fs.writeFileSync(path.join(dir, "_rik_Morales.json"), JSON.stringify({ page: "Érik_Morales", wikitext: "He fought [[Érik Morales vs. Manny Pacquiao|Pacquiao]] in 2005." }));
  fs.writeFileSync(path.join(dir, "_missing-fight-articles.json"), JSON.stringify(["[[A vs. B]]"]));
  assert.deepEqual(linkedFightTitles(dir), ["Érik Morales vs. Manny Pacquiao"]);
  fs.rmSync(dir, { recursive: true });
});

test("2. the last run is recorded as it goes: started, finished or stopped, how far the fetching got, what it printed", async () => {
  const { loadRtdRun, runState, rtdRunPath, RUN_SILENT_MS } = await import("../lib/rtd-check");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r261-"));
  const file = rtdRunPath(path.join(dir, "accounts.db"));
  assert.equal(path.basename(file), "rtd-run.json");
  assert.equal(loadRtdRun(file), null);
  const now = Date.parse("2026-12-25T01:00:00Z");
  const run = { startedAt: "2026-12-25T00:00:00Z", updatedAt: "2026-12-25T00:55:00Z", state: "running" as const, args: ["--fetch"], lines: ["checking…"] };
  fs.writeFileSync(file, JSON.stringify(run));
  assert.equal(runState(loadRtdRun(file)!, now), "running");
  assert.equal(runState({ ...run, updatedAt: new Date(now - RUN_SILENT_MS - 1000).toISOString() }, now), "silent", "no word for ten minutes: stopped without saying so");
  assert.equal(runState({ ...run, state: "stopped" }, now), "stopped");
  fs.rmSync(dir, { recursive: true });
  const s = src("scripts/rtd-check.ts");
  assert.match(s, /for \(const sig of \["SIGINT", "SIGTERM", "SIGHUP"\] as const\)/, "Ctrl-C and a dropped connection are recorded");
  assert.match(s, /run\.state = "finished"/);
  assert.match(src("app/api/review/retirements/route.ts"), /run: loadRtdRun\(rtdRunPath\(accountsPath\(\)\)\)/);
  assert.match(src("components/RetirementCheck.tsx"), /t\("What the run printed \(\{n\} lines\)"/);
});

test("3. boxes set aside by a first name are listed; short forms of a first name fit", async () => {
  const { givenFits, firstNamesSetAside } = await import("../lib/fight-infobox");
  assert.equal(givenFits("robert fitzsimmons", "bob fitzsimmons", "fitzsimmons"), true, "Bob is Robert");
  assert.equal(givenFits("jim jeffries", "james j jeffries", "jeffries"), true);
  assert.equal(givenFits("jake paul", "logan paul", "paul"), false);
  const box = (a: string, b: string) => `{{Infobox boxing match\n| fight date = August 26, 2023\n| fighter1 = ${a}\n| fighter2 = ${b}\n}}`;
  assert.equal(firstNamesSetAside(box("KSI", "Jake Paul"), "KSI", "Logan Paul"), "KSI v Jake Paul");
  assert.equal(firstNamesSetAside(box("KSI", "Logan Paul"), "KSI", "Logan Paul"), null, "read: not set aside");
  assert.equal(firstNamesSetAside(box("Mike Tyson", "Buster Douglas"), "KSI", "Logan Paul"), null, "another fight's box: not this list");
  assert.match(src("lib/stoppage-check.ts"), /firstNamesSetAside(?:With)?\(p\.text, b\.red, b\.blue, ringNamesOf\(main\)\)/); // round 262: With
  assert.match(src("components/RetirementCheck.tsx"), /t\("Boxes set aside"\)/);
});

test("4. the titles list by kind: another body held first, then a title naming none, then none held", async () => {
  const { titleKind, TITLE_KINDS } = await import("../components/RetirementCheck");
  assert.equal(titleKind("WBA"), "other");
  assert.equal(titleKind("world heavyweight title"), "unnamed");
  assert.equal(titleKind("—"), "none");
  assert.deepEqual(TITLE_KINDS, ["other", "unnamed", "none", "ring"]); // round 267 (option 1): the Ring-only kind last
  assert.match(src("components/RetirementCheck.tsx"), /\.sort\(\(a, b\) => TITLE_KINDS\.indexOf\(titleKind\(a\.held, a\.says\)\)/);
});

test("5. the places listed are ticked together, each going on the whole card", () => {
  const c = src("components/RetirementCheck.tsx");
  assert.match(c, /key === "place" && canTick && shownKeys\.length > 0/);
  assert.match(c, /t\("Each ticked place goes on the whole card: check the venue and city in the box first\."\)/);
});

import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Round 254: the two misreadings (1), ticking and correcting together with quotes that fit (2), disqualifications (3), the fight article's summary box (4),
 * and a catch-up never starting past a fight it left (5).
 */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r254-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

const box = (result: string, more = "", date = "May 7, 2005") => `{{Infobox boxing match\n| Fight Name = A vs. B\n| fight date = ${date}\n| result = ${result}\n}}\n${more}`; // round 255: the box's date has to fit the fight

test("1. a hedged phrase and a template's leftovers are not read (Graziano v Zale, Choi v Peñalosa)", async () => {
  const { stoppageNear } = await import("../lib/stoppage-check");
  const { sentencesOf } = await import("../lib/rtd-check");
  assert.equal(stoppageNear("In their first match (September 27, 1946), after flooring Graziano in the first round, Zale took a savage beating from Graziano, and was on the verge of losing the fight by TKO.", "Graziano"), null);
  assert.equal(stoppageNear("Smith was nearly stopped by the referee in the fifth but rallied.", "Smith"), null);
  assert.equal(stoppageNear("He was stopped by the referee against Smith in 1990.", "Smith")?.method, "TKO", "an unhedged one still reads");
  const [s] = sentencesOf("In the same year Choi unsuccessfully challenged Khaosai Galaxy for the WBA Super Flyweight title, losing by TKO at 0:56 of round 8. * . before=Dodie Boy Peñalosa|. title=IBF Flyweight Champion|. after=Rolando Bohol|. years=5 September 1987 &ndash; 16 January 1988.");
  assert.doesNotMatch(s, /Peñalosa|before=/);
  assert.equal(stoppageNear(s, "Peñalosa"), null);
});

test("2. a quote that fits (an exact piece around the name), and what a ticked row sends", async () => {
  const { quoteFor, QUOTE_MAX } = await import("../lib/quote");
  const long = "Under the tutelage of renowned Cuban trainer, Ismael Salas, and being guided by David Haye's RingStar Promotions with Shelly Finkel as manager, Hutchinson made his professional debut on 20 October 2017, scoring a first-round technical knockout (TKO) victory against Attila Nagy at the indigo at The O2 in London, and he went on to win his next fights quickly.";
  const q = quoteFor(long, ["Nagy", "Hutchinson"]);
  assert.ok(q.length <= QUOTE_MAX && q.length >= 12 && long.includes(q) && q.includes("Nagy"), q);
  assert.equal(quoteFor("Álvarez defeated Rhodes via TKO.", ["Rhodes"]), "Álvarez defeated Rhodes via TKO.");
  assert.equal(quoteFor("result: Corrales wins via 10th round TKO", ["Castillo"]), "Corrales wins via 10th round TKO", "a summary box line is quoted as the page shows it");
  const unbroken = "x".repeat(200) + " Nagy " + "y".repeat(400);
  assert.ok(quoteFor(unbroken, ["Nagy"]).includes("Nagy") && quoteFor(unbroken, ["Nagy"]).length <= QUOTE_MAX);
  const { bulkBody, stopCorrectLink } = await import("../components/RetirementCheck");
  const f = { boutId: 7, date: "2017-10-20", red: "Willy Hutchinson", blue: "Attila Nagy", held: "KO", says: "TKO", sentence: long, article: "Willy_Hutchinson", url: "https://en.wikipedia.org/wiki/Willy_Hutchinson", origin: "fighter" as const };
  const b = bulkBody(f, "method");
  assert.deepEqual([b.boutId, b.method, b.sourceUrl], [7, "TKO", f.url]);
  assert.ok(b.quote.length <= QUOTE_MAX && b.reason.length > 20);
  assert.ok(new URLSearchParams(stopCorrectLink(f).split("?")[1].split("#")[0]).get("quote")!.length <= QUOTE_MAX, "the single link's quote fits too");
  const rt = bulkBody({ ...f, held: 9, says: 8, winner: null } as never, "rtd");
  assert.deepEqual([rt.method, (rt as { endRound?: number }).endRound], ["RTD", 8]);
  const c = src("components/RetirementCheck.tsx");
  assert.match(c, /type="checkbox"/); assert.match(c, /window\.confirm\(/); assert.match(c, /api<\{ error\?: string \}>\("\/api\/review\/correct", "POST", x\.body\)/);
});

test("3. disqualifications: read beside the name; amateurs, doping, hedges and undone ones are not", async () => {
  const { dqNear } = await import("../lib/stoppage-check");
  const m = (s: string, n: string) => dqNear(s, n)?.method ?? null;
  assert.equal(m("Rojas was disqualified for a headbutt which left Barrera with a bad cut over his left eye.", "Rojas"), "DQ");
  assert.equal(m("Slavchev lifted Barnes into the air during the fourth round, so Barnes won the bout via disqualification.", "Barnes"), "DQ");
  assert.equal(m("He took a third fight against Bronco McKart, which ended in controversy as the referee disqualified McKart for repeated low blows in the 8th round.", "McKart"), "DQ");
  assert.equal(m("Felix later said Clay was seconds from being disqualified.", "Clay"), null, "a hedge");
  assert.equal(m("Perez was cleared to box and the disqualification was rescinded.", "Perez"), null, "undone");
  assert.equal(m("Taking into account the delays, Tyson Fury was disqualified by the anti-doping panel.", "Fury"), null, "doping");
  assert.equal(m("Those dreams were dashed in the opening round of the trials, when he was disqualified for throwing McPherson to the canvas.", "McPherson"), null, "trials");
});

test("4. the summary box: read first, for KO or TKO, DQ and the retirement round", async () => {
  const { boxResult, resultLine } = await import("../lib/fight-infobox");
  assert.equal(resultLine(box("[[Diego Corrales|Corrales]] wins via 10th round TKO<ref>x</ref>")), "Corrales wins via 10th round TKO");
  assert.deepEqual(boxResult(box("Corrales wins via 10th round TKO"), "Diego Corrales", "José Luis Castillo"), { method: "TKO", round: 10, winner: "red", line: "Corrales wins via 10th round TKO" });
  assert.equal(boxResult(box("Zale wins via 6th-round KO"), "Rocky Graziano", "Tony Zale")!.method, "KO");
  assert.deepEqual(boxResult(box("Leonard wins via fourteenth round RTD"), "Sugar Ray Leonard", "Thomas Hearns")!.round, 14);
  assert.equal(boxResult(box("Holyfield wins via disqualification in round 3"), "Evander Holyfield", "Mike Tyson")!.method, "DQ");
  assert.equal(boxResult(box("Ward wins via unanimous decision"), "Andre Ward", "Sergey Kovalev")!.round, null);
  assert.equal(boxResult("no box here", "A", "B"), null);
  // the checks, on a tiny database and a page cache holding fight articles only
  const { checkStoppages } = await import("../lib/stoppage-check");
  const { checkRetirements, cacheFile } = await import("../lib/rtd-check");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT, external_id TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT, name TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INTEGER, red_id INTEGER, blue_id INTEGER, winner_id INTEGER, method TEXT, end_round INTEGER, rounds INTEGER, status TEXT);
    INSERT INTO boxers VALUES (1, 'Diego Corrales', NULL, 'C'), (2, 'José Luis Castillo', NULL, 'L'), (3, 'Evander Holyfield', NULL, 'H'), (4, 'Mike Tyson', NULL, 'T'), (5, 'Sugar Ray Leonard', NULL, 'S'), (6, 'Thomas Hearns', NULL, 'N');
    INSERT INTO events VALUES (1, '2005-05-07', 'Las Vegas'), (2, '1997-06-28', 'Las Vegas'), (3, '1981-09-16', 'Las Vegas');
    INSERT INTO bouts VALUES (1, 'a', 1, 1, 2, 1, 'KO', 10, 12, NULL), (2, 'b', 2, 3, 4, 3, 'TKO', 3, 12, NULL), (3, 'c', 3, 5, 6, 5, 'RTD', 13, 15, NULL);`);
  const cache = path.join(tmp, "cache"); fs.mkdirSync(cache);
  fs.writeFileSync(cacheFile(cache, "Diego Corrales vs. José Luis Castillo"), JSON.stringify({ wikitext: box("Corrales wins via 10th round TKO", "It was on May 7, 2005.") }));
  fs.writeFileSync(cacheFile(cache, "Evander Holyfield vs. Mike Tyson"), JSON.stringify({ wikitext: box("Holyfield wins via disqualification in round 3", "Held in 1997.", "June 28, 1997") }));
  fs.writeFileSync(cacheFile(cache, "Sugar Ray Leonard vs. Thomas Hearns"), JSON.stringify({ wikitext: box("Leonard wins via 14th round RTD", "Held in 1981.", "September 16, 1981") }));
  const r = checkStoppages(db, cache);
  assert.deepEqual(r.differ.map((d) => [d.boutId, d.held, d.says, d.origin]), [[1, "KO", "TKO", "box"]]);
  assert.equal(r.bySource.box, 1);
  assert.deepEqual(r.dq!.differ.map((d) => [d.boutId, d.held, d.says]), [[2, "TKO", "DQ"]], "the box says DQ, the site TKO");
  const rt = checkRetirements(db, cache);
  assert.deepEqual(rt.differ.map((d) => [d.boutId, d.held, d.says, d.origin]), [[3, 13, 14, "box"]]);
  assert.match(src("scripts/rtd-check.ts"), /Disqualifications: \$\{dq\.withText\} described/);
  assert.match(src("lib/nightly.ts"), /; DQ \$\{q\[1\]\}\/\$\{q\[2\]\}/);
  assert.match(src("components/RetirementNotice.tsx"), /k\?\.dq\?\.differ\.length/);
});

test("5. a catch-up's next night never starts past the oldest fight it left", async () => {
  const { updateSince, writeCatchup, readCatchup, catchupPath } = await import("../lib/vendor-backfill");
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT, date TEXT, status TEXT); INSERT INTO events VALUES (1, 'v1', '2027-01-02', NULL), (2, 'v2', '2026-12-06', NULL);");
  const file = catchupPath(path.join(tmp, "ringside.db"));
  assert.equal(updateSince(db, "2027-01-05", 14, file), "2026-12-19", "no record: the newest card less 14 days");
  writeCatchup(file, "2026-12-07", 120, new Date("2027-01-04T06:00:00Z"));
  assert.deepEqual(readCatchup(file), { since: "2026-12-07", left: 120, at: "2027-01-04T06:00:00.000Z" });
  assert.equal(updateSince(db, "2027-01-05", 14, file), "2026-12-07", "a group reaching 2 January loaded; the 7 December fights left still come");
  writeCatchup(file, "2026-12-30", 3);
  assert.equal(updateSince(db, "2027-01-05", 14, file), "2026-12-19", "a later fight left does not move the start forward");
  writeCatchup(file, null, 0);
  assert.equal(fs.existsSync(file), false, "nothing left: the record goes");
  assert.match(src("scripts/vendor-backfill.ts"), /updateSince\(db, todayIso\(\), 14, catchupPath\(mainDbFile\(\)\)\)/);
  assert.match(src("scripts/vendor-backfill.ts"), /writeCatchup\(catchupPath\(mainDbFile\(\)\), provider\.oldestLeft\(\), left\)/);
  assert.match(src("lib/providers/boxing-data-api.ts"), /if \(d && d <= todayIso\(\) && \(!oldestLeft \|\| d < oldestLeft\)\) oldestLeft = d;/);
});

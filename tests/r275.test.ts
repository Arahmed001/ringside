import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseMvp, parseNoLimit } from "../lib/photos/web";
import { gapReport, printGapReport } from "../lib/watch/gap-report";
import { totalsSay } from "../lib/watch/totals-say";
import { nightlyReport } from "../lib/nightly-report";
import type { NightlyStatus } from "../lib/nightly-status";

/** Round 275: why fights do not fill a gap (option 1), two more promoters' pictures (2), the morning-after report (3), the disputed fights against the totals (5). */

const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

function queue() {
  const main = new DatabaseSync(":memory:");
  main.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INT, red_id INT, blue_id INT, winner_id INT, method TEXT, end_round INT, rounds INT, status TEXT);
    INSERT INTO boxers VALUES (1,'A','Ann',1,0,0,0),(2,'B','Bea',0,3,0,0),(3,'C','Cy',NULL,NULL,NULL,0),(4,'D','Di',5,5,0,1),(5,'E','Ed',2,2,1,0);`);
  main.exec("ALTER TABLE boxers ADD COLUMN birth_year INT"); // round 276: the two-people check reads it
  const acc = new DatabaseSync(":memory:");
  acc.exec("CREATE TABLE proposals (id INTEGER PRIMARY KEY, source TEXT, kind TEXT, target_key TEXT, label TEXT, old_json TEXT, new_json TEXT, status TEXT, evidence_json TEXT, first_seen TEXT, last_seen TEXT, checked_note TEXT, checked_at TEXT)");
  const ins = acc.prepare("INSERT INTO proposals (id, source, kind, target_key, label, status, evidence_json, first_seen) VALUES (?, 'wikipedia:history', 'fight_added', ?, ?, 'pending', ?, ?)");
  const fight = (id: number, red: string, blue: string, winner: string | null, method: string, extra: Record<string, unknown> = {}, key = `fight|${red}|${blue}|2021-01-${String(id).padStart(2, "0")}`, seen = "2026-12-20") =>
    ins.run(id, key, `${red} v ${blue} (${id})`, JSON.stringify({ corroboration: "one fighter's article", ...extra, apply: { newCard: { date: `2021-01-${String(id).padStart(2, "0")}` }, redExternalId: red, blueExternalId: blue, winnerExternalId: winner, method } }), seen);
  return { main, acc, fight };
}

test("updates:gap --why-not: the rows the button leaves out, by reason, most first; the disputed groups named once, not as 0 of N", () => {
  const { main, acc, fight } = queue();
  fight(1, "A", "B", "A", "KO");       // fills (Ann's one win)
  fight(2, "A", "B", "A", "UD");       // Ann's wins are now all held
  fight(3, "B", "C", "B", "UD");       // Cy has no total
  fight(4, "B", "D", "D", "UD");       // Di's total is disputed
  fight(5, "B", "E", null, "NC");      // no contest
  fight(6, "B", "E", null, "SD");      // a split draw
  fight(7, "E", "B", "E", "UD", { corroboration: "the two fighters' articles disagree", disputed: { toldBy: "E" } });
  const rep = gapReport(main, acc, { samples: 3, random: () => 0.5 });
  const one = rep.find((g) => g.field === "fight.one_article")!;
  assert.deepEqual([one.waiting, one.fills], [6, 1]);
  assert.deepEqual(one.left.map((l) => [l.reason, l.count]).sort(), [
    ["a fighter has a disputed official total", 1], ["a fighter has no official total", 1], ["a fighter's official wins are all held already", 1],
    ["a majority or split draw (it would be written with a decision's method)", 1], ["a no contest", 1]]); // round 276 reworded the draw reason
  const lines: string[] = [];
  printGapReport(rep, (s) => lines.push(s), { whyNot: true });
  const text = lines.join("\n");
  assert.match(text, /left out, 5:/);
  assert.doesNotMatch(text, /0 of 1 would be approved/, "the disputed group is not listed as 0 of N");
  assert.match(text, /The disputed groups \(fight\.disputed 1\) are decided one by one/);
  const plain: string[] = [];
  printGapReport(rep, (s) => plain.push(s));
  assert.doesNotMatch(plain.join("\n"), /left out, \d/);
  assert.match(plain.join("\n"), /updates:gap -- --why-not/);
  assert.match(src("scripts/updates-gap.ts"), /--why-not/);
});

test("disputed fights: what the official totals say of the two versions, and what is new since a check", () => {
  const { main, acc, fight } = queue();
  // Ann (1-0-0, nothing held) v Bea (0-3-0): one article says Ann won, the other says Bea won; Bea has no wins in her total, so only Ann's version fits
  const scope = "fight|A|B|2021-01-01";
  fight(1, "A", "B", "A", "UD", { corroboration: "the two fighters' articles disagree", disputed: { toldBy: "A" } }, `${scope}|told-by|A`);
  fight(2, "A", "B", "B", "UD", { corroboration: "the two fighters' articles disagree", disputed: { toldBy: "B" } }, `${scope}|told-by|B`, "2026-12-24");
  const ev = (id: number) => JSON.parse((acc.prepare("SELECT evidence_json e FROM proposals WHERE id = ?").get(id) as { e: string }).e);
  const row = (id: number, checkedAt?: string | null) => totalsSay(main, acc, { id, source: "wikipedia:history", target_key: (acc.prepare("SELECT target_key k FROM proposals WHERE id = ?").get(id) as { k: string }).k, evidence: ev(id), checkedAt });
  const a = row(1)!;
  assert.equal(a.verdict, "row");
  assert.deepEqual(a.row!.sides, [{ name: "Ann", result: "w", left: 1 }, { name: "Bea", result: "l", left: 3 }]);
  assert.deepEqual(a.other!.sides.map((s) => [s.name, s.result, s.left]), [["Ann", "l", 0], ["Bea", "w", 0]]);
  assert.equal(row(2)!.verdict, "other");
  assert.equal(a.sinceChecked, undefined, "an unchecked row says nothing about a check");
  assert.deepEqual(row(1, "2026-12-22")!.sinceChecked, { otherArrived: true, totalsChoose: true }, "the other version came on the 24th, after the check");
  // the same result told two ways: the totals cannot choose
  fight(3, "A", "E", "A", "KO", { corroboration: "the two fighters' articles disagree", disputed: { toldBy: "A" } }, "fight|A|E|x|told-by|A");
  fight(4, "A", "E", "A", "UD", { corroboration: "the two fighters' articles disagree", disputed: { toldBy: "E" } }, "fight|A|E|x|told-by|E");
  assert.equal(row(3)!.verdict, "same_result");
  assert.deepEqual(row(3, "2027-01-01")!.sinceChecked, null);
  // a fighter without a usable total
  fight(5, "C", "B", "C", "UD", { corroboration: "the two fighters' articles disagree", disputed: { toldBy: "C" } }, "fight|C|B|y|told-by|C");
  fight(6, "C", "B", "B", "UD", { corroboration: "the two fighters' articles disagree", disputed: { toldBy: "B" } }, "fight|C|B|y|told-by|B");
  const c = row(5)!;
  assert.equal(c.verdict, "no_totals");
  assert.deepEqual(c.row!.blocked, { name: "Cy", why: "has no official total" });
  // not disputed: nothing to say
  fight(7, "E", "B", "E", "UD");
  assert.equal(row(7), null);
  assert.match(src("app/api/review/updates/route.ts"), /totalsSay\(/);
  assert.match(src("components/UpdateQueue.tsx"), /<TotalsLine /);
});

test("two more promoters: Most Valuable Promotions' athlete cards and No Limit's fighter pictures, a mismatched name skipped", () => {
  const mvp = `<div class="col athlete-card" data-name="amanda serrano" data-weight="featherweight"><a href="https://www.mostvaluablepromotions.com/athlete/amanda-serrano/" class="x"><img src="https://www.mostvaluablepromotions.com/wp-content/uploads/2026/03/MVP-Amanda-Serrano-Roster-1.webp" class="img" alt="Amanda Serrano" /></a></div>
    <div class="col athlete-card" data-name="jo smith"><a href="https://www.mostvaluablepromotions.com/athlete/jo-smith/"><img src="https://www.mostvaluablepromotions.com/wp-content/uploads/x/someone.webp" alt="Pat Other" /></a></div>
    <div class="col athlete-card" data-name="no picture"><a href="https://www.mostvaluablepromotions.com/athlete/no-picture/"><img src="https://cdn.example.com/x.png" alt="No Picture" /></a></div>`;
  assert.deepEqual(parseMvp(mvp).map((f) => [f.name, f.imageUrl, f.pageUrl, f.credit, f.kind]), [["Amanda Serrano", "https://www.mostvaluablepromotions.com/wp-content/uploads/2026/03/MVP-Amanda-Serrano-Roster-1.webp", "https://www.mostvaluablepromotions.com/athlete/amanda-serrano/", "Most Valuable Promotions", "promoter"]]);
  const enc = encodeURIComponent("https://cdn.sanity.io/images/abc/production/123-4000x6000.jpg?w=860&fit=max&auto=format");
  const nl = `<li><article><a class="group" href="/fighters/liam-paro"><figure><div><img alt="Profile image of Liam Paro" loading="lazy" srcSet="/_next/image?url=${enc}&amp;w=256&amp;q=75 256w"/></div></figure></a></article></li>
    <li><article><a href="/fighters/sam-goodman"><img alt="Profile image of Someone Else" srcSet="/_next/image?url=${enc}&amp;w=256 256w"/></a></article></li>
    <li><article><a href="/fighters/off-site"><img alt="Profile image of Off Site" srcSet="/_next/image?url=${encodeURIComponent("https://elsewhere.example/x.jpg")}&amp;w=256 256w"/></a></article></li>`;
  assert.deepEqual(parseNoLimit(nl).map((f) => [f.name, f.imageUrl, f.pageUrl, f.credit]), [["Liam Paro", "https://cdn.sanity.io/images/abc/production/123-4000x6000.jpg?w=860&fit=max&auto=format", "https://nolimitboxing.com.au/fighters/liam-paro", "No Limit Boxing"]]);
  const web = src("lib/photos/web.ts");
  assert.match(web, /mostvaluablepromotions\.com\/athletes\//);
  assert.match(web, /nolimitboxing\.com\.au\/fighters/);
});

test("nightly:report: the night step by step, what the update loaded and its gate held, the catch-up, the allowance, and the queue", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r275-"));
  const dbFile = path.join(dir, "real.db");
  const { main, acc, fight } = queue();
  main.exec("CREATE TABLE ingest_runs (id INTEGER PRIMARY KEY, at TEXT, provider TEXT, errors INT, warnings INT, infos INT, counts TEXT, dropped TEXT); INSERT INTO ingest_runs (at, provider, errors, warnings, infos, counts, dropped) VALUES ('2027-01-04T03:40:00Z','boxing-data-api',0,0,0,'{\"boxers\":70,\"events\":12,\"bouts\":35}','{}')");
  // a fight Wikipedia proposed that the night's load now holds exactly as proposed
  main.exec("INSERT INTO events VALUES (1,'bda-e-1','2021-01-01'); INSERT INTO bouts VALUES (1,1,1,2,1,'KO',NULL,NULL,NULL)");
  fight(1, "A", "B", "A", "KO");
  acc.exec("INSERT INTO proposals (source, kind, target_key, label, status, first_seen) VALUES ('vendor:boxing-data-api','field','x','y','pending','2027-01-04T03:41:00Z'); INSERT INTO proposals (source, kind, target_key, label, status, first_seen, last_seen) VALUES ('wikipedia:history','fight_added','z','w','superseded','2026-12-01','2027-01-04T03:50:00Z')");
  fs.mkdirSync(path.join(dir, "gate-reports"));
  fs.writeFileSync(path.join(dir, "gate-reports", "2027-01-04T03-40-00Z.json"), JSON.stringify({ version: 1, at: "2027-01-04T03:40:00Z", mode: "hold", touched: { boxers: 40 }, newRows: { bouts: 35 }, fields: [], results: { arrived: 35, changed: 0, cleared: 0, details: 0, samples: [] }, rankings: {}, wouldHold: 2, passes: {}, ungated: {}, refuse: [], acceptedByRule: [] }));
  fs.writeFileSync(path.join(dir, "catchup.json"), JSON.stringify({ since: "2026-12-20", left: 400, at: "2027-01-04T03:45:00Z" }));
  const status = { version: 1, started: "2027-01-04T03:30:00Z", finished: "2027-01-04T03:55:00Z", result: "ok", exitCode: 0, exitMeaning: "", next: null,
    steps: [{ name: "update", exitCode: 0, ok: true, seconds: 900, meaning: "", message: "updated", allowance: { remaining: 9100, limit: 10000, resetsAt: "2027-02-03T13:03Z", at: "2027-01-04T03:50:00Z" }, peakMemoryMb: 380 },
      { name: "backup", exitCode: 0, ok: true, seconds: 20, meaning: "", message: "backed up" }] } as unknown as NightlyStatus;
  const text = nightlyReport({ main, acc, status, dbFile }).join("\n");
  assert.match(text, /The night of 2027-01-04 03:30 UTC: ok, finished 2027-01-04 03:55 UTC/);
  assert.match(text, /ok {6}update: updated/);
  assert.match(text, /Loaded at 2027-01-04 03:40 UTC: 70 fighters, 12 cards, 35 fights\./);
  assert.match(text, /The gate \(hold\): 40 rows we held were named, 35 new rows went in/);
  assert.match(text, /Held for an administrator: 2 changes/);
  assert.match(text, /Allowance left: 9100 of 10000 requests/);
  assert.match(text, /The catch-up is not finished: 400 fights left/);
  assert.match(text, /New this night: 1 from vendor:boxing-data-api\./);
  assert.match(text, /No longer true, taken out: 1 from wikipedia:history\./);
  assert.match(text, /1 waiting fight the site now holds exactly as proposed/);
  assert.match(nightlyReport({ main, acc, status: null, dbFile }).join("\n"), /No nightly job has run here/);
  const pkg = JSON.parse(src("package.json")) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts["nightly:report"], "tsx scripts/nightly-report.ts");
  assert.match(src("scripts/nightly-report.ts"), /readOnly: true/);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CREDIT_SOURCE, WEB_PHOTOS_SOURCE_ID, pictureWarnings } from "../lib/photos/web";
import { listRemovedPhotos, listWebPhotos, removeWebPhotos, restoreWebPhotos } from "../lib/photos/review";
import { runPhotoReview } from "../scripts/photos-review-cli";
import { lowMemory, parseMeminfo, STALL_MS, watchLines } from "../lib/mem-watch";
import { queueBacklog } from "../lib/watch/backlog";

/** Round 272: the site's memory watched (option 1), web pictures put back (2) and reviewed (3), the queue summed up (4). */

const F = (c: string) => `${c.repeat(16)}.webp`;
function dbs() {
  const main = new DatabaseSync(":memory:");
  main.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, slug TEXT, name TEXT, nickname TEXT, external_id TEXT, photo_url TEXT, photo_credit TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT); CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INTEGER, red_id INTEGER, blue_id INTEGER);
    CREATE TABLE news_items (source TEXT, guid TEXT, title TEXT, url TEXT);`);
  const credit = (kind: keyof typeof CREDIT_SOURCE, page: string, text = "Top Rank") => JSON.stringify({ text, license: "", licenseUrl: null, pageUrl: page, source: CREDIT_SOURCE[kind] });
  const ins = main.prepare("INSERT INTO boxers (id, slug, name, external_id, photo_url, photo_credit) VALUES (?,?,?,?,?,?)");
  ins.run(1, "clean-one", "Clean One", "v1", `/api/fighter-photo/${F("a")}`, credit("promoter", "https://www.toprank.com/fighters/clean-one"));
  ins.run(2, "twin-a", "Twin Alpha", "v2", `/api/fighter-photo/${F("b")}`, credit("promoter", "https://www.queensberry.co.uk/pages/boxers", "Queensberry"));
  ins.run(3, "twin-b", "Twin Beta", "v3", `/api/fighter-photo/${F("b")}`, credit("promoter", "https://www.queensberry.co.uk/pages/boxers", "Queensberry"));
  ins.run(4, "carded", "Card Fighter", "v4", `/api/fighter-photo/${F("c")}`, credit("promoter", "https://www.goldenboy.com/the-event/big-night/", "Golden Boy Promotions"));
  ins.run(5, "belt-holder", "Belt Holder", "v5", `/api/fighter-photo/${F("d")}`, credit("body", "https://www.wbaboxing.com/x", "WBA"));
  ins.run(6, "storied", "Story Person", "v6", `/api/fighter-photo/${F("e")}`, credit("news", "https://news.example/story", "Boxing News 24"));
  ins.run(7, "commons", "Commons Fighter", "v7", "https://upload.wikimedia.org/x.jpg", JSON.stringify({ text: "x", source: "Wikimedia Commons" }));
  ins.run(8, "rival", "Rival Smithers", "v8", null, null);
  main.exec("INSERT INTO events VALUES (1, '2025-05-01'); INSERT INTO bouts VALUES (1, 1, 8, 5);");
  const acc = new DatabaseSync(":memory:");
  acc.exec(`CREATE TABLE proposals (id INTEGER PRIMARY KEY, source TEXT, kind TEXT, target_key TEXT DEFAULT 'photo|x', status TEXT, evidence_json TEXT, first_seen TEXT, decided_at TEXT, note TEXT, checked_at TEXT);
    CREATE TABLE audit (id INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT, action TEXT NOT NULL, target TEXT, detail TEXT);`);
  const p = acc.prepare("INSERT INTO proposals (id, source, kind, status, evidence_json, note) VALUES (?,?,?,?,?,?)");
  const ev = (ext: string, file: string, kind: string, nameRead: string, imageUrl: string | null = null) => JSON.stringify({ nameRead, imageUrl, apply: { ext, file, credit: "Top Rank", pageUrl: "https://www.toprank.com/fighters/x", kind } });
  p.run(10, WEB_PHOTOS_SOURCE_ID, "photo_found", "approved", ev("v1", F("a"), "promoter", "Clean One", "https://cdn.example/9f8e7d.jpg"), "applied by the run");
  p.run(11, WEB_PHOTOS_SOURCE_ID, "photo_found", "approved", ev("v2", F("b"), "promoter", "Twin Alpha"), null);
  p.run(12, WEB_PHOTOS_SOURCE_ID, "photo_found", "approved", ev("v3", F("b"), "promoter", "Twin Beta"), null);
  p.run(13, WEB_PHOTOS_SOURCE_ID, "photo_found", "approved", ev("v4", F("c"), "promoter", "Card Fighter"), null);
  p.run(14, WEB_PHOTOS_SOURCE_ID, "photo_found", "approved", ev("v5", F("d"), "body", "BOLT HOLDER", "https://wba.example/belt-holder-smithers.jpg") /* round 273: "BELT HOLDER JR" is the same name now (nameReadAgrees) */, null);
  p.run(15, WEB_PHOTOS_SOURCE_ID, "photo_found", "approved", ev("v6", F("e"), "news", "Story Person"), null);
  // round 271's removal, as it was written on production
  p.run(16, WEB_PHOTOS_SOURCE_ID, "photo_found", "rejected", ev("v8", F("f"), "news", "Rival Smithers"), "removed by photos:news (round 271): the news picture may show someone else");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r272-"));
  for (const c of "abcdef") fs.writeFileSync(path.join(dir, F(c)), "x");
  return { main, acc, dir };
}
const photo = (main: DatabaseSync, slug: string) => (main.prepare("SELECT photo_url p FROM boxers WHERE slug = ?").get(slug) as { p: string | null }).p;
const status = (acc: DatabaseSync, id: number) => (acc.prepare("SELECT status s FROM proposals WHERE id = ?").get(id) as { s: string }).s;

test("the web pictures are listed with what is against them first; Commons pictures are not listed", () => {
  const { main, acc } = dbs();
  const l = listWebPhotos(main, acc, { today: "2026-12-26" });
  assert.deepEqual(l.map((p) => p.slug).sort(), ["belt-holder", "carded", "clean-one", "storied", "twin-a", "twin-b"]);
  const w = Object.fromEntries(l.map((p) => [p.slug, p.warnings.join(" | ")]));
  assert.equal(w["clean-one"], "", "a hashed file name is not held against a promoter's picture");
  assert.match(w["twin-a"], /same picture is on another fighter \(Twin Beta\)/);
  assert.match(w["carded"], /fight card's page/);
  assert.match(w["belt-holder"], /the page named them "BOLT HOLDER"/);
  assert.match(w["belt-holder"], /another fighter's surname \(smithers\)/);
  assert.match(w["storied"], /news story's picture/);
  assert.equal(l.at(-1)!.slug, "clean-one", "the clean one comes last");
  assert.deepEqual(listWebPhotos(main, acc, { kind: "body" }).map((p) => p.slug), ["belt-holder"]);
});

test("a file name saying two people, or naming another fighter, is said; a plain one is not", () => {
  assert.deepEqual(pictureWarnings("https://x/9f3a1c.jpg", "Clean One", new Set(["smithers"])), []);
  assert.match(pictureWarnings("https://x/one-vs-smithers.jpg", "Clean One", new Set(["smithers"])).join(), /two people.*vs.*another fighter's surname \(smithers\)/);
});

test("removing takes the picture off, rejects its approval and logs it; restoring puts both back", () => {
  const { main, acc, dir } = dbs();
  const r = removeWebPhotos(main, acc, ["twin-a", "commons", "nobody"], { by: "photos:list", now: "2026-12-26T10:00:00Z" });
  assert.deepEqual(r, { removed: ["twin-a"], notListed: ["commons", "nobody"] });
  assert.equal(photo(main, "twin-a"), null);
  assert.ok(photo(main, "twin-b"), "the other fighter with the same picture keeps it until named");
  assert.equal(status(acc, 11), "rejected");
  assert.equal(status(acc, 12), "approved");
  assert.equal((acc.prepare("SELECT COUNT(*) n FROM audit WHERE action = 'photo.remove'").get() as { n: number }).n, 1);
  const removed = listRemovedPhotos(main, acc, { dir });
  assert.deepEqual(removed.map((x) => x.slug).sort(), ["rival", "twin-a"], "round 271's removals are found too");
  const back = restoreWebPhotos(main, acc, ["twin-a", "rival", "clean-one"], { by: "photos:list", dir, now: "2026-12-26T11:00:00Z" });
  assert.deepEqual(back, { restored: ["twin-a", "rival"], notRemoved: ["clean-one"], hasPhoto: [], fileGone: [] });
  assert.equal(photo(main, "twin-a"), `/api/fighter-photo/${F("b")}`);
  assert.equal(photo(main, "rival"), `/api/fighter-photo/${F("f")}`);
  assert.equal(status(acc, 11), "approved", "a reload (replayPhotos) keeps it");
  assert.equal(status(acc, 16), "approved");
  assert.match(JSON.parse((main.prepare("SELECT photo_credit c FROM boxers WHERE slug = 'rival'").get() as { c: string }).c).source, /News story/);
  assert.deepEqual(listRemovedPhotos(main, acc, { dir }), []);
});

test("a removed picture is not put back over another photo, or when its file is gone", () => {
  const { main, acc, dir } = dbs();
  removeWebPhotos(main, acc, ["twin-a", "carded"], { by: "photos:list" });
  main.prepare("UPDATE boxers SET photo_url = '/api/fighter-photo/9999999999999999.webp' WHERE slug = 'twin-a'").run();
  fs.rmSync(path.join(dir, F("c")));
  const back = restoreWebPhotos(main, acc, ["twin-a", "carded"], { by: "photos:list", dir });
  assert.deepEqual(back, { restored: [], notRemoved: [], hasPhoto: ["twin-a"], fileGone: ["carded"] });
  assert.equal(status(acc, 11), "rejected");
});

test("photos:news refuses --remove-all-except with no names; --restore and --removed work; photos:list checks --source", async () => {
  const { main, acc, dir } = dbs();
  const out: string[] = [], err: string[] = [];
  const run = (argv: string[], command: "photos:list" | "photos:news" = "photos:news") => runPhotoReview(main, "test.db", argv, { command, accounts: acc, dir, print: (s) => out.push(s), fail: (s) => err.push(s) });
  assert.equal(await run(["--remove-all-except"]), 1);
  assert.match(err.join(), /Name the fighters to keep/);
  assert.ok(photo(main, "storied"), "nothing was changed");
  assert.equal(await run(["--remove-all-except", ""]), 1);
  assert.equal(await run(["--remove", "storied"]), 0);
  assert.equal(photo(main, "storied"), null);
  out.length = 0;
  assert.equal(await run(["--removed"]), 0);
  assert.match(out.join("\n"), /Story Person[\s\S]*Rival Smithers/);
  assert.equal(await run(["--restore", "https://ringsidedb.app/boxers/storied"]), 0);
  assert.ok(photo(main, "storied"));
  assert.equal(await run(["--restore", "storied", "--remove", "x"]), 1, "one action at a time");
  assert.equal(await run(["--source", "x"], "photos:list"), 1);
  out.length = 0;
  assert.equal(await run(["--warnings"], "photos:list"), 0);
  assert.doesNotMatch(out.join("\n"), /Clean One/);
  assert.match(out.join("\n"), /! the same picture/);
});

test("the queue is summed up by source, kind and age", () => {
  const acc = new DatabaseSync(":memory:");
  acc.exec("CREATE TABLE proposals (id INTEGER PRIMARY KEY, source TEXT, kind TEXT, status TEXT, first_seen TEXT, checked_at TEXT)");
  const p = acc.prepare("INSERT INTO proposals (source, kind, status, first_seen, checked_at) VALUES (?,?,?,?,?)");
  const now = Date.parse("2026-12-26T12:00:00Z");
  p.run("wikipedia:history", "fight_added", "pending", "2026-12-25T00:00:00Z", null);
  p.run("wikipedia:history", "fight_added", "pending", "2026-12-10T00:00:00Z", "2026-12-20");
  p.run("wikipedia:history", "fight_added", "pending", "2026-10-01T00:00:00Z", null);
  p.run("news:team", "team_ended", "pending", "2026-12-24T00:00:00Z", null);
  p.run("news:team", "team_ended", "approved", "2026-01-01T00:00:00Z", null);
  const b = queueBacklog(acc, now);
  assert.deepEqual({ total: b.total, week: b.week, month: b.month, older: b.older, oldest: b.oldest }, { total: 4, week: 2, month: 1, older: 1, oldest: "2026-10-01T00:00:00Z" });
  assert.deepEqual(b.rows[0], { source: "wikipedia:history", kind: "fight_added", count: 3, week: 1, month: 1, older: 1, checked: 1, oldest: "2026-10-01T00:00:00Z" });
  const empty = new DatabaseSync(":memory:");
  empty.exec("CREATE TABLE proposals (id INTEGER, source TEXT, kind TEXT, status TEXT, first_seen TEXT, checked_at TEXT)");
  assert.deepEqual(queueBacklog(empty, now), { total: 0, week: 0, month: 0, older: 0, oldest: null, rows: [] });
});

test("memory: /proc/meminfo is read, low memory said once in five minutes, a hold-up of seconds every time", () => {
  const m = parseMeminfo("MemTotal:        2014000 kB\nMemFree:  10000 kB\nMemAvailable:     120000 kB\nSwapTotal:       1048572 kB\nSwapFree:         900000 kB\n")!;
  assert.deepEqual(m, { totalMb: 1967, availableMb: 117, swapTotalMb: 1024, swapFreeMb: 879 });
  assert.equal(lowMemory(m), true);
  assert.equal(lowMemory({ ...m, availableMb: 600 }), false);
  assert.equal(parseMeminfo("nothing"), null);
  const st: { lastLowAt?: number } = {};
  assert.match(watchLines(st, 0, m, 10, 900).join(), /"event":"memory_low","availableMb":117,"totalMb":1967,"swapUsedMb":145,"siteRssMb":900/);
  assert.deepEqual(watchLines(st, 60_000, m, 10, 900), [], "not again within five minutes");
  assert.equal(watchLines(st, 5 * 60_000, m, 10, 900).length, 1);
  assert.match(watchLines({}, 0, null, STALL_MS + 500, 900).join(), /"event":"site_held_up","ms":3500/);
});

test("swap is set at the top of fly.toml; the watch starts in production; the health check shows memory", () => {
  const toml = fs.readFileSync("fly.toml", "utf8");
  const top = toml.slice(0, toml.search(/^\[/m));
  assert.match(top, /^swap_size_mb = 1024$/m, "a key under a table header would belong to that table");
  assert.match(fs.readFileSync("instrumentation.ts", "utf8"), /NODE_ENV === "production"\) \(await import\("\.\/lib\/mem-watch"\)\)\.startMemoryWatch\(\)/);
  const health = fs.readFileSync("app/api/health/route.ts", "utf8");
  assert.equal((health.match(/\.\.\.\(memory \? \{ memory \} : \{\}\)/g) ?? []).length, 2);
  assert.match(health, /const memory = machine \? memoryNow\(\) : null/, "off a host the answer stays as it was (tests/health.test.ts)");
  assert.match(fs.readFileSync("components/kind-title.ts", "utf8"), /^"use client";/, "its words must reach the browser's dictionary");
  const pkg = fs.readFileSync("package.json", "utf8");
  assert.match(pkg, /"photos:list": "tsx scripts\/photos-list\.ts"/);
});

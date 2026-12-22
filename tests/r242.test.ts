import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backupDatabases, pictureFolders, unpackFolder, verifyBackup } from "../lib/backup";

/** Round 242: the picture folders go into every backup, and can be put back. */
test("the fighter and news pictures are packed into the backup, checked, and put back without replacing a file", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "r242-"));
  const data = path.join(root, "data");
  fs.mkdirSync(path.join(data, "fighter-photos"), { recursive: true });
  fs.writeFileSync(path.join(data, "fighter-photos", "aaaaaaaaaaaaaaaa.webp"), "pic-a");
  fs.writeFileSync(path.join(data, "fighter-photos", "bbbbbbbbbbbbbbbb.webp"), "pic-b");
  const db = new DatabaseSync(path.join(data, "ringside.db"));
  db.exec("CREATE TABLE boxers (id INT); CREATE TABLE bouts (id INT); CREATE TABLE events (id INT); CREATE TABLE prediction_snapshots (id INT);"); db.close();
  const r = backupDatabases({ root: path.join(data, "backups"), files: [{ name: "ringside", path: path.join(data, "ringside.db") }], folders: pictureFolders(data) });
  assert.deepEqual(r.files.map((f) => [f.name, f.integrity]), [["ringside", "ok"], ["pictures-fighter-photos", "ok"]]);
  assert.match(r.skipped.join(" "), /news-images \(no folder/);
  assert.deepEqual(verifyBackup(r.dir, { requireChecksums: true }), []);
  assert.match(fs.readFileSync(path.join(r.dir, "checksums.sha256"), "utf8"), /pictures-fighter-photos\.db/);
  // the volume loses one picture, and another is changed by hand: only the missing one comes back
  fs.rmSync(path.join(data, "fighter-photos", "aaaaaaaaaaaaaaaa.webp"));
  fs.writeFileSync(path.join(data, "fighter-photos", "bbbbbbbbbbbbbbbb.webp"), "newer");
  assert.deepEqual(unpackFolder(path.join(r.dir, "pictures-fighter-photos.db"), path.join(data, "fighter-photos")), { written: 1, present: 1, bad: 0 });
  assert.equal(fs.readFileSync(path.join(data, "fighter-photos", "aaaaaaaaaaaaaaaa.webp"), "utf8"), "pic-a");
  assert.equal(fs.readFileSync(path.join(data, "fighter-photos", "bbbbbbbbbbbbbbbb.webp"), "utf8"), "newer");
});

test("while the vendor's allowance is used up (as the last night said, with its reset time) the update is not asked, the night is not a failure, and the other steps run", async () => {
  const { runNightly, describeNightly } = await import("../lib/nightly");
  const { publicNightly, readStatus, statusPath, writeStatus } = await import("../lib/nightly-status");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r242n-"));
  const dbPath = path.join(dir, "ringside.db");
  const db = new DatabaseSync(dbPath); db.exec("CREATE TABLE boxers (id INT); CREATE TABLE bouts (id INT); CREATE TABLE events (id INT); CREATE TABLE prediction_snapshots (id INT);"); db.close();
  const file = statusPath({ DATABASE_PATH: dbPath });
  const said = "Boxing Data API quota used up on /v2/fights/: You have exceeded the MONTHLY quota for Requests on your current plan, BASIC. Waiting will not help. The allowance resets at 2027-01-03T13:02Z (the gateway's count).";
  const failedNight = (started: string) => ({ version: 1 as const, started, finished: started, result: "failed" as const, exitCode: 2, exitMeaning: "x", next: null, steps: [{ name: "update" as const, exitCode: 2, ok: false, message: said, meaning: "the vendor", seconds: 1 }] });
  writeStatus(file, failedNight("2026-12-22T03:31:53.965Z"));
  const marker = path.join(dir, "asked.txt");
  const run = (iso: string) => runNightly({ env: { DATABASE_PATH: dbPath, ACCOUNTS_DB_PATH: path.join(dir, "accounts.db"), RINGSIDE_LOCK_DIR: dir, BOXING_API_KEY: "k".repeat(40), PATH: process.env.PATH }, settings: {}, log: () => {},
    updateCommand: { file: process.execPath, args: ["-e", `require("fs").writeFileSync(${JSON.stringify(marker)}, "x")`] }, now: () => new Date(iso), root: process.cwd() });
  await run("2026-12-23T03:30:00Z");
  assert.ok(!fs.existsSync(marker), "the vendor was not asked");
  const st = readStatus(file)!;
  const upd = st.steps.find((x) => x.name === "update")!;
  assert.deepEqual([upd.ok, upd.skipped], [true, true]);
  assert.notEqual(st.result, "failed");
  const p = publicNightly(st)!;
  assert.deepEqual([p.cause, p.allowanceResetsAt], ["vendor-allowance", "2027-01-03T13:02Z"]);
  assert.match(describeNightly(p)!, /did everything but the update: the vendor's request allowance is used up until 2027-01-03 13:02 UTC/);
  // the next night still waits (the skipped night carries the date on); once the time has passed, the update is asked again
  await run("2026-12-24T03:30:00Z");
  assert.ok(!fs.existsSync(marker));
  await run("2027-01-04T03:30:00Z");
  assert.ok(fs.existsSync(marker), "after the reset the update runs");
});

test("the plain address of a name goes to the best known fighter of that name, and only when one stands alone", async () => {
  const { giveFamousSlugs } = await import("../lib/slug-owner");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, slug TEXT UNIQUE, name TEXT, wikipedia_title TEXT, ibhof_id TEXT);
    INSERT INTO boxers VALUES (1,'muhammad-ali','Muhammad Ali',NULL,NULL),(2,'muhammad-ali-2','Muhammad Ali','Muhammad Ali (boxer, born 1996)',NULL),(3,'muhammad-ali-3','Muhammad Ali','Muhammad Ali','ali'),
      (4,'john-smith','John Smith','John Smith (boxer)',NULL),(5,'john-smith-2','John Smith',NULL,NULL),
      (6,'jose-lopez','José López',NULL,NULL),(7,'jose-lopez-2','José López','José López (boxer)',NULL),(8,'jose-lopez-3','José López','José López (boxer, 1990)',NULL);`);
  assert.equal(giveFamousSlugs(db), 1);
  const slug = (id: number) => (db.prepare("SELECT slug FROM boxers WHERE id = ?").get(id) as { slug: string }).slug;
  assert.equal(slug(3), "muhammad-ali", "the Hall of Famer, over a namesake with an article");
  assert.equal(slug(1), "muhammad-ali-3");
  assert.equal(slug(4), "john-smith", "a holder as well known stays");
  assert.equal(slug(6), "jose-lopez", "two namesakes with articles: neither is guessed");
  assert.equal(giveFamousSlugs(db), 0, "nothing twice");
});

test("three more promoters are read: Salita's labelled pictures, Matchroom's cards, BOXXER's fighters (not its videos)", async () => {
  const { parseSalita, parseMatchroom, parseBoxxer, boxxerDivisions } = await import("../lib/photos/web");
  assert.deepEqual(parseSalita(`<img alt="Troy Isley, Salita Promotions boxer" decoding="async" srcSet="/_next/image?url=%2Fmedia%2Flegacy%2Fisley.webp&amp;w=256&amp;q=85 256w"><img alt="Logo" srcSet="/_next/image?url=%2Flogo.png&amp;w=1">`),
    [{ name: "Troy Isley", imageUrl: "https://www.salitapromotions.com/media/legacy/isley.webp", pageUrl: "https://www.salitapromotions.com/boxers", credit: "Salita Promotions", kind: "promoter" }]);
  assert.deepEqual(parseMatchroom(`<div class="boxer-card" href="https://www.matchroomboxing.com/boxers/aaron-bowen/">
    <div class="image"><img class="lazyloaded" src="https://www.matchroomboxing.com/app/uploads/a.jpg"  sizes="33vw"></div><div class="text"><h2 data-text="">Aaron<br />Bowen</h2></div>`).map((f) => [f.name, f.imageUrl, f.pageUrl]),
    [["Aaron Bowen", "https://www.matchroomboxing.com/app/uploads/a.jpg", "https://www.matchroomboxing.com/boxers/aaron-bowen/"]]);
  const divisions = boxxerDivisions(JSON.stringify([{ id: 163, name: "Heavyweight" }, { id: 156, name: "Documentary" }]));
  const media = (u: string) => ({ "wp:featuredmedia": [{ source_url: u, media_details: { sizes: { medium_large: { source_url: u.replace(".jpg", "-768.jpg") } } } }] });
  assert.deepEqual(parseBoxxer(JSON.stringify([
    { title: { rendered: "FRAZER CLARKE" }, link: "https://www.boxxer.com/media/frazer-clarke/", portfolio_category: [163], _embedded: media("https://www.boxxer.com/u/fc.jpg") },
    { title: { rendered: "MIKAEL LAWAL" }, link: "https://www.boxxer.com/media/mikael-lawal/", portfolio_category: [156], _embedded: media("https://www.boxxer.com/u/5.jpg") },
  ]), divisions).map((f) => [f.name, f.imageUrl]), [["Frazer Clarke", "https://www.boxxer.com/u/fc-768.jpg"]]);
});

test("another language's article gives the lead picture when the English one gave none, in order of preference, through the same checks", async () => {
  const { resolveOtherWikipediaLeads } = await import("../lib/media/resolve");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikidata_id TEXT, wikipedia_title TEXT, photo_url TEXT, photo_credit TEXT, rating REAL);
    CREATE TABLE boxer_media (boxer_id INTEGER PRIMARY KEY, status TEXT, reason TEXT, wikidata_id TEXT, file_title TEXT, thumb_url TEXT, page_url TEXT, license TEXT, license_url TEXT, credit TEXT, checked_at TEXT);
    INSERT INTO boxers VALUES (1,'Kosei Tanaka','Q1',NULL,NULL,NULL,1600),(2,'Juan Díaz','Q2','Juan Díaz (boxer)',NULL,NULL,1500),(3,'Not Looked','Q3','Not Looked',NULL,NULL,1400),(4,'Nobody','Q4',NULL,NULL,NULL,1300);
    INSERT INTO boxer_media (boxer_id, status, reason) VALUES (2,'no_match','wikipedia lead: no free picture leads the article');`);
  const articles = async () => new Map([["Q1", new Map([["es", "Kosei Tanaka"], ["ja", "田中恒成"]])], ["Q2", new Map([["es", "Juan Díaz"]])], ["Q4", new Map()]]);
  const lookup = async (titles: string[], lang: string) => new Map(titles.filter(() => lang === "ja" || lang === "es").map((t) => [t, lang === "ja" ? "Tanaka.jpg" : t === "Juan Díaz" ? "Diaz_two.jpg" : ""]).filter(([, f]) => f) as [string, string][]);
  const image = async (f: string) => ({ fileTitle: f, thumbUrl: `https://upload.wikimedia.org/${f}`, pageUrl: `https://commons.wikimedia.org/wiki/File:${f}`, license: "CC BY 4.0", licenseUrl: null, credit: "x" });
  const r = await resolveOtherWikipediaLeads(db, { articles: articles as never, lookup, image, refused: new Map([["Diaz two.jpg", "two men"]]) });
  assert.deepEqual(r, { checked: 3, matched: 1, noMatch: 2, errors: 0 }, "Not Looked waits for the English run first");
  const rows = db.prepare("SELECT b.id, b.photo_url, m.reason FROM boxers b LEFT JOIN boxer_media m ON m.boxer_id = b.id ORDER BY b.id").all() as { id: number; photo_url: string | null; reason: string | null }[];
  assert.equal(rows[0].photo_url, "https://upload.wikimedia.org/Tanaka.jpg", "Spanish has none, Japanese has one");
  assert.match(rows[0].reason!, /the ja article's own free picture/);
  assert.match(rows[1].reason!, /refused on review: two men/);
  assert.match(rows[3].reason!, /no article in another language/);
  assert.equal((await resolveOtherWikipediaLeads(db, { articles: async () => { throw new Error("asked again"); }, lookup, image, refused: new Map() })).checked, 0);
});

test("a news picture is offered only when its own file name names the fighter and no one else", async () => {
  const { pictureNames } = await import("../lib/photos/web");
  const others = new Set(["joshua", "ortiz", "fury", "wilder"]);
  assert.equal(pictureNames("https://x/u/2026/10/Jaron-Ennis.jpg", "Jaron Ennis", others), true);
  assert.equal(pictureNames("https://x/u/tank-davis-training-1024x683.jpg?w=1", "Gervonta Davis", others), true);
  assert.equal(pictureNames("https://x/u/Barboza-Jr-ring.jpg", "Arnold Barboza Jr.", others), true);
  assert.equal(pictureNames("https://x/u/tyson-fury-next-to-anthony-joshua.jpg", "Tyson Fury", others), false, "two people");
  assert.equal(pictureNames("https://x/u/mayweather-ortiz-hbo-1-min.jpg", "Floyd Mayweather", others), false, "another fighter's name");
  assert.equal(pictureNames("https://x/u/usyk-vs-wilder.jpg", "Oleksandr Usyk", others), false);
  assert.equal(pictureNames("https://x/u/MANC-KHANvBROOK-92.jpg", "Amir Khan", others), false, "the file does not give his name as a word");
  assert.equal(pictureNames("https://x/u/IMG_2231.jpg", "Amir Khan", others), false, "a file name that says nothing");
  assert.equal(pictureNames(null, "Amir Khan"), false);
});

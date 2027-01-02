import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import sharp from "sharp";
import { applyPhoto, CREDIT_SOURCE, photoChanges, webPhotosSource } from "../lib/photos/web";
import { commonsCandidates, commonsPicks, readAsked } from "../lib/photos/commons";
import { listWebPhotos } from "../lib/photos/review";
import { sourceOf } from "../lib/photo-coverage";
import { groupOf } from "../lib/watch/group-key";
import { gapReport } from "../lib/watch/gap-report";
import { preflight } from "../lib/vendor-preflight";
import type { NightlyStatus } from "../lib/nightly-status";

/** Round 274: a page for the web pictures (option 1), a dry run of the gap approvals (2), memory looked into (3), Commons categories (4), the 3 January night (5). */

const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

function world() {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, wikidata_id TEXT, birth_year INT, weight_class TEXT, rating REAL, photo_url TEXT, photo_credit TEXT, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);
    CREATE TABLE news_items (id INTEGER PRIMARY KEY, source TEXT, guid TEXT, title TEXT, url TEXT, published TEXT);
    INSERT INTO boxers (id, external_id, slug, name, wikidata_id, rating) VALUES (1,'b1','ann-able','Ann Able','Q1',1700),(2,'b2','bea-best','Bea Best','Q2',1600),(3,'b3','cy-cole','Cy Cole',NULL,1650),(4,'b4','di-dunn','Di Dunn','Q4',1500),(5,'b5','old-timer','Old Timer','Q5',1800);
    INSERT INTO events VALUES (10,'e10','A card','2025-06-01',NULL,NULL,NULL,NULL),(11,'e11','Long ago','1990-01-01',NULL,NULL,NULL,NULL);
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, rounds, winner_id, method, position) VALUES (100,'v1',10,1,2,10,1,'UD',0),(101,'v2',10,3,4,10,3,'UD',1),(102,'v3',11,5,4,10,5,'UD',0);`);
  return d;
}
const match = (file: string) => ({ status: "matched" as const, match: { wikidataId: "Q", confidence: "high" as const, fileTitle: file, thumbUrl: `https://upload.wikimedia.org/x/${file}`, pageUrl: `https://commons.wikimedia.org/wiki/File:${file}`, license: "CC BY-SA 4.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0", credit: `Jo Photographer, CC BY-SA 4.0` } });

test("Commons categories: the held, recent fighters with a Wikidata item and no photo, highest rated first, each asked once in 45 days", async () => {
  const d = world();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r274-"));
  const file = path.join(dir, "commons-asked.json");
  // Old Timer is the highest rated but has not fought in four years; Cy Cole has no Wikidata item
  assert.deepEqual(commonsPicks(d, {}, { today: "2026-12-26" }).map((p) => p.name), ["Ann Able", "Bea Best", "Di Dunn"]);
  const asked: string[] = [];
  const byCategory = async (q: string, name: string) => { asked.push(name); return name === "Ann Able" ? match("Ann_Able_2024.jpg") : name === "Bea Best" ? match("Bea_Best_refused.jpg") : { status: "no_match" as const, reason: "no Commons category on Wikidata" }; };
  const r = await commonsCandidates(d, { byCategory, today: "2026-12-26", file, refused: new Map([["Bea Best refused.jpg", "two people"]]) });
  assert.deepEqual(r.found.map((f) => [f.name, f.kind, f.license]), [["Ann Able", "commons", "CC BY-SA 4.0"]]);
  assert.deepEqual(Object.keys(readAsked(file)).sort(), ["b1", "b2", "b4"], "every fighter asked is written down, found or not");
  assert.match(readAsked(file).b2.result, /refused on review/);
  asked.length = 0;
  await commonsCandidates(d, { byCategory, today: "2027-01-10", file });
  assert.deepEqual(asked, [], "not asked again within 45 days");
  await commonsCandidates(d, { byCategory, today: "2027-03-01", file, record: false });
  assert.equal(asked.length, 3, "asked again after 45 days");
  assert.equal(readAsked(file).b1.at.slice(0, 10), "2026-12-26", "a dry run writes nothing down");
  assert.match((await commonsCandidates(d, { contact: "" })).skipped ?? "", /WIKIMEDIA_CONTACT is not set/);
});

test("a Commons category's picture waits in its own group, keeps its licence, and never beats a promoter's", async () => {
  const d = world();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r274-"));
  let n = 0;
  const img = async () => sharp({ create: { width: 300, height: 400, channels: 3, background: `#44${(n++).toString(16).padStart(2, "0")}88` } }).png().toBuffer();
  const commons = { name: "Ann Able", imageUrl: "https://upload.wikimedia.org/x/Ann_Able_2024.jpg", pageUrl: "https://commons.wikimedia.org/wiki/File:Ann_Able_2024.jpg", credit: "Jo Photographer, CC BY-SA 4.0", kind: "commons" as const, license: "CC BY-SA 4.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0" };
  const r = await photoChanges(d, [commons, { ...commons, name: "Bea Best", imageUrl: "https://upload.wikimedia.org/x/Bea_Best.jpg" }, { name: "Bea Best", imageUrl: "https://www.toprank.com/x/bea-best.jpg", pageUrl: "https://www.toprank.com/fighters/bea-best", credit: "Top Rank", kind: "promoter" }], { dir, today: "2026-12-26", fetchImage: img });
  const byKey = Object.fromEntries(r.changes.map((c) => [c.targetKey, c]));
  assert.deepEqual(Object.keys(byKey).sort(), ["commons|b1", "photo|b2"], "Commons keeps its own key (outside the nightly scope); the promoter's wins for Bea Best");
  const ev = byKey["commons|b1"].evidence as { kind: string; apply: { license?: string; kind: string } };
  assert.equal(ev.apply.license, "CC BY-SA 4.0");
  assert.equal(groupOf("photo_found", "commons|b1", ev), "photo.commons");
  assert.equal(webPhotosSource.autoApply!.when({ kind: "photo_found", evidence: ev } as Parameters<NonNullable<typeof webPhotosSource.autoApply>["when"]>[0]), false, "it waits for a look");
  assert.deepEqual(applyPhoto(d, { kind: "photo_found", evidence: ev }, dir), { ok: true, changed: true });
  const credit = JSON.parse((d.prepare("SELECT photo_credit c FROM boxers WHERE id = 1").get() as { c: string }).c);
  assert.equal(credit.license, "CC BY-SA 4.0");
  assert.equal(credit.source, CREDIT_SOURCE.commons);
  assert.equal(sourceOf({ photoUrl: "/api/fighter-photo/x.webp", photoCredit: credit }), "commons", "counted with the other Commons pictures on the coverage page");
  assert.deepEqual(listWebPhotos(d, null).map((p) => [p.slug, p.kind]), [["ann-able", "commons"]], "listed with the web pictures, so it can be taken off");
  // a Commons picture hot-linked by media:resolve (source "Wikimedia Commons") is not a web picture
  d.prepare("UPDATE boxers SET photo_url = 'https://upload.wikimedia.org/y.jpg', photo_credit = ? WHERE id = 3").run(JSON.stringify({ text: "x", source: "Wikimedia Commons" }));
  assert.equal(listWebPhotos(d, null).length, 1);
  // the nightly run asks the categories through `commons`, and a skipped ask is said
  const run = await webPhotosSource.run!({ main: d, fetch: {}, log: () => {}, fetchText: async () => { throw new Error("offline"); }, commons: async () => ({ found: [], asked: 0, skipped: "Commons categories not asked: WIKIMEDIA_CONTACT is not set" }) } as unknown as Parameters<NonNullable<typeof webPhotosSource.run>>[0]);
  assert.ok(run.refused.some((x) => x.scope === "commons" && /WIKIMEDIA_CONTACT/.test(x.reason)));
});

test("the web pictures page: administrators only, one fighter a change, asked twice, written in the audit log under their name", () => {
  const route = src("app/api/review/photos/web/route.ts");
  assert.equal((route.match(/isRole\(user, "admin"\)/g) ?? []).length, 2, "GET and POST");
  assert.match(route, /removeWebPhotos\(main, acc, \[b\.slug\], \{ by: "\/review\/photos\/web", actor: user\.username \}\)/);
  assert.match(route, /restoreWebPhotos\(main, acc, \[b\.slug\], \{ by: "\/review\/photos\/web", actor: user\.username \}\)/);
  assert.match(route, /limits\(\)\.write\.take/);
  assert.match(route, /noteDataChanged\(\)/);
  assert.match(src("lib/photos/review.ts"), /log\?\.run\(now, opts\.actor \?\? null, "photo\.remove"/);
  const ui = src("components/WebPhotoReview.tsx");
  assert.match(ui, /^"use client";/);
  assert.match(ui, /t\("Take it off\?"\)/);
  assert.match(ui, /<caption className="sr-only">\{t\("Web pictures on fighters' pages"\)\}<\/caption>/);
  assert.match(ui, /<ScrollRegion label=\{t\("Removed pictures"\)\}>/);
  assert.match(src("components/EditorTools.tsx"), /me\?\.role === "admin" \? \[\{ href: "\/review\/photos\/web"/);
  assert.match(src("app/[locale]/review/photos/web/page.tsx"), /noindex: true/);
  assert.ok(src("lib/nav.ts").includes('"/review/photos/web"'));
});

function queue() {
  const main = new DatabaseSync(":memory:");
  main.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INT, red_id INT, blue_id INT, winner_id INT, method TEXT, end_round INT, rounds INT, status TEXT);
    INSERT INTO boxers VALUES (1,'A','Ann',3,0,0,0),(2,'B','Bea',0,2,0,0),(3,'C','Cy',NULL,NULL,NULL,0);`);
  main.exec("ALTER TABLE boxers ADD COLUMN birth_year INT"); // round 276: the two-people check reads it
  const acc = new DatabaseSync(":memory:");
  acc.exec("CREATE TABLE proposals (id INTEGER PRIMARY KEY, source TEXT, kind TEXT, target_key TEXT, label TEXT, old_json TEXT, new_json TEXT, status TEXT, evidence_json TEXT, first_seen TEXT, checked_note TEXT)");
  const ins = acc.prepare("INSERT INTO proposals (id, source, kind, target_key, label, status, evidence_json, first_seen) VALUES (?, 'wikipedia:history', 'fight_added', ?, ?, 'pending', ?, '2026-12-20')");
  const fight = (id: number, red: string, blue: string, winner: string | null, method: string) => ins.run(id, `fight|${red}|${blue}|2021-0${id}-01`, `${red} v ${blue} (${id})`, JSON.stringify({ corroboration: "one fighter's article", apply: { newCard: { date: `2021-0${id}-01` }, redExternalId: red, blueExternalId: blue, winnerExternalId: winner, method } }));
  fight(1, "A", "B", "A", "KO"); fight(2, "A", "B", "A", "UD"); fight(3, "A", "B", "A", "TKO"); fight(4, "A", "C", "A", "UD");
  return { main, acc };
}

test("updates:gap: what the gap button would approve, group by group, with the gap each sample fills; nothing decided", () => {
  const { main, acc } = queue();
  const before = acc.prepare("SELECT COUNT(*) n FROM proposals WHERE status = 'pending'").get();
  const rep = gapReport(main, acc, { samples: 5, random: () => 0.5 });
  assert.equal(rep.length, 1);
  assert.deepEqual([rep[0].field, rep[0].waiting, rep[0].fills], ["fight.one_article", 4, 2]);
  assert.deepEqual(rep[0].samples.map((s) => [s.label, s.why]), [["A v B (1)", "Ann: 3 wins missing of 3; Bea: 2 losses missing of 2"], ["A v B (2)", "Ann: 2 wins missing of 3; Bea: 1 loss missing of 2"]]);
  assert.deepEqual(acc.prepare("SELECT COUNT(*) n FROM proposals WHERE status = 'pending'").get(), before);
  const pkg = JSON.parse(src("package.json")) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts["updates:gap"], "tsx scripts/updates-gap.ts");
  assert.equal(pkg.scripts["vendor:preflight"], "tsx scripts/vendor-preflight.ts");
  assert.match(src("scripts/updates-gap.ts"), /readOnly: true/);
});

test("vendor:preflight: the first night after the reset, where it starts, how many nights, and the doctor's backup and disk", () => {
  const d = world();
  d.exec("UPDATE boxers SET external_id = 'bda-f-' || external_id"); // round 355: the vendor's own fighters, or the check says the update would refuse them
  d.exec("INSERT INTO events VALUES (12,'bda-e-1','Vendor card','2026-12-12',NULL,NULL,NULL,NULL),(13,'wikipedia:x','Watch card','2026-12-28',NULL,NULL,NULL,NULL); INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, rounds, winner_id, method, position) VALUES (103,'v4',12,1,3,10,1,'UD',0),(104,'v5',13,2,4,10,2,'UD',0);");
  const status = { version: 1, started: "2026-12-26T03:34:27Z", finished: "2026-12-26T03:42:37Z", result: "ok", exitCode: 0, exitMeaning: "", next: null,
    steps: [{ name: "update", exitCode: null, ok: true, skipped: true, seconds: 0, meaning: "", message: "not asked: the vendor's request allowance is used up until 2027-01-03 13:03 UTC (the allowance resets at 2027-01-03T13:03Z); the site keeps its data", allowance: { remaining: 0, limit: 10000, resetsAt: "2027-01-03T13:03Z", at: "2026-12-19T03:40:00Z" }, peakMemoryMb: 412 }] } as unknown as NightlyStatus;
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "r274-")), "real.db");
  const p = preflight({ db: d, dbFile, env: { NIGHTLY_SCHEDULE: "03:30", NIGHTLY_UPDATE_FIGHTERS: "2" }, status, now: new Date("2026-12-26T18:00:00Z"),
    doctor: [{ level: "ok", id: "backup", message: "Newest backup is from 2026-12-26." }, { level: "info", id: "provider", message: "not kept" }], memory: { rssMb: 690, availableMb: 1112 } });
  assert.equal(p.night, "2027-01-04T03:30:00.000Z", "the first scheduled start after 13:03 on 3 January");
  assert.equal(p.since, "2026-11-28", "the newest vendor card less 14 days; the Wikipedia card does not count");
  assert.equal(p.fighters, 4);
  assert.equal(p.nights, 2);
  assert.match(p.lines.join("\n"), /used up until 2027-01-03 13:03 UTC/);
  assert.match(p.lines.join("\n"), /Nothing needs typing/);
  assert.match(p.lines.join("\n"), /0 of 10000 requests left/);
  assert.deepEqual(p.findings.map((f) => f.id), ["memory", "backup"]);
  assert.equal(p.findings[0].level, "ok");
  const low = preflight({ db: d, dbFile, env: {}, status: null, now: new Date("2026-12-26T18:00:00Z"), doctor: [], memory: { rssMb: 1500, availableMb: 200 } });
  assert.deepEqual(low.findings.map((f) => [f.id, f.level]), [["schedule", "warn"], ["memory", "warn"]]);
});

test("memory (option 3): what was found is written down where the owner looks", () => {
  const cap = src("docs/capacity.md");
  assert.match(cap, /### Where the site's memory goes \(round 274\)/);
  assert.match(cap, /share pictures/);
  assert.match(src("docs/operator-handbook.md"), /vendor:preflight/);
  assert.match(src("docs/operator-handbook.md"), /\/review\/photos\/web/);
});

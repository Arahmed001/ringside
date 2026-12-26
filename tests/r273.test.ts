import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import sharp from "sharp";
import { fileNamesThem, nameReadAgrees, parseQueensberry, photoChanges, pictureDoubts, pictureWarnings, sameSurnameInitial, webPhotosSource } from "../lib/photos/web";
import { groupOf } from "../lib/watch/group-key";
import { GAP_NOTE, gapFillIds } from "../lib/watch/gap-fill";
import { lineOf } from "../scripts/memory-watch";

/** Round 273: the doubtful pictures checked at their source (option 1), fewer false alarms (2), doubtful pictures wait (3), fights that fill a gap (4), memory watched (5). */

const S = (...w: string[]) => new Set(w);

test("false alarms of round 272 are quiet: a site's codes, a compressor's ending, Spanish weights, 'with belt', a nickname, a short form of the own name", () => {
  // the real file names of the owner's list (26 December)
  assert.deepEqual(pictureWarnings("https://queensberry.co.uk/cdn/shop/files/Royston_Bareny-Smith_9efe756a-ce74-4ba4-9d25-a078f2438e1f.png?v=1", "Royston Barney Smith", S("efe", "smith")), [], "a UUID is no surname");
  assert.deepEqual(pictureWarnings("https://api.toprank.com/storage/uploads/1/xander-zayas-min.jpg", "Xander Zayas", S("min")), []);
  assert.deepEqual(pictureWarnings("https://wbcboxing.com/wp-content/uploads/malajika-mosca.jpg", "Ricardo Malajika", S("mosca")), []);
  assert.deepEqual(pictureWarnings("https://www.salitapromotions.com/media/pagan-with-belt.webp", "Joshua Pagan", S("with")), []);
  assert.deepEqual(pictureWarnings("https://www.salitapromotions.com/media/caro-with-belt.webp", "Caroline Veyre", S("caro")), []);
  assert.deepEqual(pictureWarnings("https://www.salitapromotions.com/media/bomba.webp", "Jonathan Gonzalez", S("bomba"), { nickname: "Bomba" }), []);
  // still said: the two wrong pictures, two people
  assert.match(pictureWarnings("https://queensberry.co.uk/cdn/shop/files/Sam-Noakes-2_ff12a198-7477-4598-a274-c071e9ad2a0d.png?v=1", "Henry Turner", S("noakes", "sam")).join(), /another fighter's surname \(sam, noakes\)/);
  assert.match(pictureWarnings("https://queensberry.co.uk/cdn/shop/files/Jared-Anderson.png", "Lawrence Okolie", S("anderson")).join(), /\(anderson\)/);
  assert.match(pictureWarnings("https://x/turner-with-noakes.jpg", "Henry Turner", S("noakes")).join(), /two people or a crowd \(with\)/);
});

test("Golden Boy's file names name the fighter, capitals run together included; a page's fuller or shorter name agrees", () => {
  assert.equal(fileNamesThem("https://www.goldenboy.com/wp-content/uploads/2024/01/FOXWebProfile-1200x1200.png", "Alantez Fox"), true);
  assert.equal(fileNamesThem("https://www.goldenboy.com/wp-content/uploads/fighter-profile-main-angel-acosta-1200x1200.png", "Ángel Acosta"), true);
  assert.equal(fileNamesThem("https://www.goldenboy.com/wp-content/uploads/RUIZWebProfile-1200x1200.png", "Alantez Fox"), false);
  for (const [a, b] of [["Kevin Hayler Brown", "Kevin Brown"], ["Edith Matthysse", "Edith Soledad Matthysse"], ["Louie Odoherty", "Louie O'Doherty"], ["Raul Curiel", "Raúl Curiel Garcia"], ["Mehmet Unal", "Mehmet Nadir Ünal"]])
    assert.equal(nameReadAgrees(a, b), true, `${a} / ${b}`);
  for (const [a, b] of [["Sam Noakes", "Henry Turner"], ["Jared Anderson", "Lawrence Okolie"], ["Jyunya Shimada", "Junya Shimada"], ["Kevin Brown", "Kevin Smith"]]) assert.equal(nameReadAgrees(a, b), false, `${a} / ${b}`);
  assert.equal(sameSurnameInitial("Jazza Dickens", "James Dickens"), true);
  assert.equal(sameSurnameInitial("Sam Noakes", "Sean Noakes"), true, "the same surname and initial is accepted (a sibling is the price)");
  assert.equal(sameSurnameInitial("Jack Turner", "Henry Turner"), false);
});

test("Queensberry: a card whose shown name disagrees with its link is skipped (the Henry Turner and Lawrence Okolie cards)", () => {
  const card = (slug: string, title: string, file: string) => `<div class="fighter-card"><div class="fighter-card-wrapper"><a href="/pages/${slug}" class="image-item-x fighter-card-links"><div class="image-bg-x fighter-page-image-wrapper"><img loading="lazy" src="//queensberry.co.uk/cdn/shop/files/${file}?v=1" alt=""></div><div class="image-title-x fighter-title-wrapper"> Lightweight </div><div class="image-button-x fighter-button-title-wrapper"> ${title} </div><div class="fighter-report-card"><p>6-0-0</p></div></a></div></div>`;
  const html = [card("henry-turner", "SAM NOAKES", "Sam-Noakes-2.png"), card("lawrence-okolie", "Jared Anderson", "Jared-Anderson.png"), card("lawrence-okolie", "LAWRENCE OKOLIE", "Lawrence-Okolie.png"),
    card("james-dickens", "Jazza Dickens", "Jazza-Dickens_1.png"), card("pierce-oleary", "PIERCE O'LEARY", "Pierce_O_Leary.png"), card("tony-curtis", "Tony Curtis Jr", "Tony-Curtis-Jr_1.png")].join("\n");
  const qb = parseQueensberry(html);
  assert.deepEqual(qb.map((x) => [x.name, x.imageUrl!.split("/").pop()]), [["Lawrence Okolie", "Lawrence-Okolie.png?v=1"], ["James Dickens", "Jazza-Dickens_1.png?v=1"], ["Pierce Oleary", "Pierce_O_Leary.png?v=1"], ["Tony Curtis", "Tony-Curtis-Jr_1.png?v=1"]]);
});

function world() {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, birth_year INT, weight_class TEXT, rating REAL, photo_url TEXT, photo_credit TEXT, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);
    CREATE TABLE news_items (id INTEGER PRIMARY KEY, source TEXT, guid TEXT, title TEXT, url TEXT, published TEXT);
    CREATE TABLE news_images (source TEXT, guid TEXT, image_url TEXT);
    INSERT INTO boxers (id, external_id, name, nickname, rating) VALUES (1,'b1','Henry Turner',NULL,1500),(2,'b2','Sam Noakes',NULL,1500),(3,'b3','Alantez Fox',NULL,1500),(4,'b4','Erik Ruiz',NULL,1500),(5,'b5','Jonathan Gonzalez','Bomba',1500);
    INSERT INTO events VALUES (10,'e10','A card','2025-06-01',NULL,NULL,NULL,NULL);
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, rounds, winner_id, method, position) VALUES (100,'v1',10,1,2,10,1,'UD',0),(101,'v2',10,3,4,10,3,'UD',1),(102,'v3',10,5,2,10,5,'UD',2);`);
  return d;
}

test("the nightly run: a doubtful picture carries its doubts and waits; a clean one goes on by itself", async () => {
  const d = world();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r273-"));
  let n = 0;
  const img = async () => sharp({ create: { width: 300, height: 400, channels: 3, background: `#88${(n++).toString(16).padStart(2, "0")}22` } }).png().toBuffer();
  const r = await photoChanges(d, [
    { name: "Henry Turner", imageUrl: "https://queensberry.co.uk/cdn/shop/files/Sam-Noakes-2.png", pageUrl: "https://www.queensberry.co.uk/pages/henry-turner", credit: "Queensberry Promotions", kind: "promoter" },
    { name: "Alantez Fox", imageUrl: "https://www.goldenboy.com/wp-content/uploads/FOXWebProfile-1200x1200.png", pageUrl: "https://www.goldenboy.com/the-event/january-27-munguia-vs-ryder/", credit: "Golden Boy Promotions", kind: "promoter" },
    { name: "Erik Ruiz", imageUrl: "https://www.goldenboy.com/wp-content/uploads/2024/01/IMG_2231.png", pageUrl: "https://www.goldenboy.com/the-event/january-27-munguia-vs-ryder/", credit: "Golden Boy Promotions", kind: "promoter" },
    { name: "Jonathan Gonzalez", imageUrl: "https://www.salitapromotions.com/media/bomba.webp", pageUrl: "https://www.salitapromotions.com/boxers", credit: "Salita Promotions", kind: "promoter" },
  ], { dir, today: "2026-12-26", fetchImage: img });
  const ev = Object.fromEntries(r.changes.map((c) => [c.targetKey, c.evidence as { kind: string; doubts?: string[] }]));
  assert.match(ev["photo|b1"].doubts!.join(), /another fighter's surname \(noakes\)/, "the run holds surnames only");
  assert.equal(ev["photo|b3"].doubts, undefined, "a fight card's picture named after the fighter is clean");
  assert.match(ev["photo|b4"].doubts!.join(), /fight card's page, and the file name does not name them/);
  assert.equal(ev["photo|b5"].doubts, undefined, "the fighter's own nickname");
  const auto = (e: unknown) => webPhotosSource.autoApply!.when({ kind: "photo_found", evidence: e } as Parameters<NonNullable<typeof webPhotosSource.autoApply>["when"]>[0]);
  assert.deepEqual(["photo|b1", "photo|b3", "photo|b4", "photo|b5"].map((k) => auto(ev[k])), [false, true, false, true]);
  assert.equal(groupOf("photo_found", "photo|b1", ev["photo|b1"]), "photo.doubt");
  assert.equal(groupOf("photo_found", "photo|b3", ev["photo|b3"]), "photo.promoter");
  assert.deepEqual(pictureDoubts({ imageUrl: "https://www.goldenboy.com/wp-content/uploads/fighter-profile-main-angel-acosta-1200x1200.png", pageUrl: "https://www.goldenboy.com/the-event/july-6-zepeda-vs-cabrera/" }, "Ángel Acosta", S()), []);
});

test("the queue shows the doubts; the doubtful group has its own heading", () => {
  const q = fs.readFileSync(path.join(process.cwd(), "components/UpdateQueue.tsx"), "utf8"), g = fs.readFileSync(path.join(process.cwd(), "components/UpdateGroups.tsx"), "utf8");
  assert.match(q, /ev\.doubts\?\.length \? <p className="text-gold">\{t\("Waiting for a look:"\)\}/);
  assert.match(g, /field === "photo\.doubt"\) return t\("Fighter pictures with something against them/);
  assert.match(g, /\/api\/review\/updates\/gap", "POST", \{ source: g\.source, kind: g\.kind, field: g\.field, expectCount: g\.fillsGap \}/);
  assert.match(fs.readFileSync(path.join(process.cwd(), "app/api/review/updates/groups/route.ts"), "utf8"), /g\.fillsGap = gapFillIds\(main, acc, g\.source, g\.kind, g\.field\)\.length/);
  const route = fs.readFileSync(path.join(process.cwd(), "app/api/review/updates/gap/route.ts"), "utf8");
  assert.match(route, /isRole\(user, "admin"\)/);
  assert.match(route, /if \(ids\.length !== expectCount\) return fail\("group_changed", 409\)/);
});

function queue() {
  const main = new DatabaseSync(":memory:");
  main.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INT, red_id INT, blue_id INT, winner_id INT, method TEXT, end_round INT, rounds INT, status TEXT);
    -- A: 3-0 officially, holds 1-0; B: 0-2, holds 0-0; C: no total; D: disputed; E: 1-0-1, holds 1-0; F: 0-0-1, holds 0-0; Z: total of nothing
    INSERT INTO boxers VALUES (1,'A','Ann',3,0,0,0),(2,'B','Bea',0,2,0,0),(3,'C','Cy',NULL,NULL,NULL,0),(4,'D','Di',5,5,0,1),(5,'E','Ed',1,0,1,0),(6,'F','Fa',0,0,1,0),(7,'Z','Zed',0,0,0,0),(8,'G','Gus',0,9,0,0);
    INSERT INTO events VALUES (1,'ev1','2020-01-01');
    INSERT INTO bouts VALUES (1,1,1,8,1,'UD',NULL,10,NULL),(2,1,5,8,5,'UD',NULL,10,NULL);`);
  main.exec("ALTER TABLE boxers ADD COLUMN birth_year INT"); // round 276: the two-people check reads it
  const acc = new DatabaseSync(":memory:");
  acc.exec("CREATE TABLE proposals (id INTEGER PRIMARY KEY, source TEXT, kind TEXT, target_key TEXT, status TEXT, evidence_json TEXT, checked_note TEXT)");
  const ins = acc.prepare("INSERT INTO proposals (id, source, kind, target_key, status, evidence_json) VALUES (?, 'wikipedia:history', 'fight_added', ?, 'pending', ?)");
  const fight = (id: number, red: string, blue: string, winner: string | null, method: string, date = "2021-0" + (id % 9 + 1) + "-01", corroboration = "one fighter's article") =>
    ins.run(id, `fight|${red}|${blue}|${date}`, JSON.stringify({ corroboration, apply: { newCard: { date }, redExternalId: red, blueExternalId: blue, winnerExternalId: winner, method } }));
  fight(1, "A", "B", "A", "KO"); // fills: A has 2 wins to find, B 2 losses
  fight(2, "A", "B", "A", "UD"); // fills: the second place on both sides
  fight(3, "A", "B", "A", "TKO"); // no: both places are used up by 1 and 2
  fight(4, "A", "C", "A", "UD"); // no: C has no total
  fight(5, "A", "D", "A", "UD"); // no: D is disputed
  fight(6, "B", "A", "A", "NC"); // no: a no contest
  fight(7, "E", "F", null, "DRAW"); // fills: a draw missing from both
  fight(8, "E", "F", null, "MD"); // no: a majority draw is left to a look
  fight(9, "A", "Z", "A", "UD"); // no: a total of nothing is no total
  fight(10, "A", "G", "A", "UD", "2020-01-02"); // no: the site holds this fight (A beat G within three days)
  fight(11, "A", "B", "A", "UD", "2021-05-05", "both fighters' articles agree"); // another group
  return { main, acc };
}

test("fights that fill a gap: both fighters' official totals say one of this result is missing; never past a total", () => {
  const { main, acc } = queue();
  assert.deepEqual(gapFillIds(main, acc, "wikipedia:history", "fight_added", "fight.one_article"), [1, 2, 7]);
  assert.deepEqual(gapFillIds(main, acc, "wikipedia:history", "fight_added", "fight.both_articles"), [11], "each group on its own (the page approves one group at a time)");
  assert.deepEqual(gapFillIds(main, acc, "wikipedia:history", "fight_added", "fight.disputed"), []);
  assert.deepEqual(gapFillIds(main, acc, "news:results", "result_set", "result_set"), []);
  assert.match(GAP_NOTE, /both fighters' official records/);
});

test("memory:watch: a line per sample, marked when the machine is low, the answer slow, or there was none", () => {
  assert.equal(lineOf({ at: "16:51:09", ms: 442, status: 200, rssMb: 847, heapMb: 418, availableMb: 933, swapUsedMb: 0 }), "16:51:09  site 847 MB (heap 418)  free 933 MB  swap 0 MB  answer 442 ms");
  assert.match(lineOf({ at: "x", ms: 4100, status: 200, rssMb: 1500, heapMb: 900, availableMb: 120, swapUsedMb: 300 }), /<- machine low on memory, slow answer$/);
  assert.match(lineOf({ at: "x", ms: 20000, status: null }), /no answer \(failed\).*the site did not answer/);
  assert.match(lineOf({ at: "x", ms: 50, status: 200 }), /no memory in the answer/);
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8")) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts["memory:watch"], "tsx scripts/memory-watch.ts");
  assert.match(fs.readFileSync(path.join(process.cwd(), "docs/capacity.md"), "utf8"), /grep -E 'memory_low\|site_held_up'/);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import sharp from "sharp";
import { parseTopRankFighter, topRankPages, parseQueensberry, parseGoldenBoy, namesIn, newsCandidates, photoChanges, applyPhoto, replayPhotos, WEB_PHOTOS_SOURCE_ID } from "../lib/photos/web";
import { resolveWikipediaLeads } from "../lib/media/resolve";
import { groupOf } from "../lib/watch/group-key";

/** Round 239: more fighter pictures (promoters' pages, news stories' pictures, Wikipedia lead pictures). */

function world() {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, birth_year INT, weight_class TEXT, rating REAL, photo_url TEXT, photo_credit TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);
    CREATE TABLE news_items (id INTEGER PRIMARY KEY, source TEXT, guid TEXT, title TEXT, url TEXT, published TEXT);
    CREATE TABLE news_images (source TEXT, guid TEXT, image_url TEXT);
    CREATE TABLE boxer_media (boxer_id INTEGER PRIMARY KEY, status TEXT, reason TEXT, wikidata_id TEXT, file_title TEXT, thumb_url TEXT, page_url TEXT, license TEXT, license_url TEXT, credit TEXT, checked_at TEXT);
    INSERT INTO boxers (id, external_id, name, wikipedia_title, rating, photo_url) VALUES (1,'b1','Bruce Carrington','Bruce Carrington',1800,NULL),(2,'b2','Moses Itauma',NULL,1900,NULL),
      (3,'b3','Gabriela Fundora',NULL,1700,'https://upload.wikimedia.org/x.jpg'),(4,'b4','Manny Pacquiao','Manny Pacquiao',2000,NULL),(5,'b5','Amir Khan','Amir Khan (boxer)',1950,NULL),(6,'b6','Opponent One',NULL,1500,NULL);
    INSERT INTO events VALUES (10,'e10','A card','2025-06-01',NULL,NULL,NULL,NULL),(11,'e11','Old card','2019-04-20',NULL,NULL,NULL,NULL);
    INSERT INTO bouts (id, external_id, event_id, red_id, blue_id, rounds, winner_id, method, position) VALUES (100,'v1',10,1,6,10,1,'UD',0),(101,'v2',10,2,6,10,2,'KO',1),(102,'v3',10,3,6,10,3,'UD',2),(103,'v4',10,4,6,12,4,'UD',3),(104,'v5',11,5,6,12,5,'TKO',0);
    INSERT INTO news_items VALUES (1,'boxing-news','g1','Amir Khan Rules Out December Manny Pacquiao Fight','https://www.boxingnewsonline.net/a','2026-12-20'),
      (2,'boxing-news','g2','Manny Pacquiao eyes one more title','https://www.boxingnewsonline.net/b','2026-12-21'),
      (3,'boxing-news','g3','Bruce Carrington vs Opponent One set','https://www.boxingnewsonline.net/c','2026-12-21');
    INSERT INTO news_images VALUES ('boxing-news','g1','https://x/khan.jpg'),('boxing-news','g2','https://x/manny-pacquiao.jpg'),('boxing-news','g3','https://x/x.jpg');`);
  return d;
}
const png = (w = 300, h = 400) => sharp({ create: { width: w, height: h, channels: 3, background: "#884422" } }).png().toBuffer();

test("the promoters' pages are read: Top Rank's sitemap and labelled pictures, Queensberry's cards, Golden Boy's items", () => {
  assert.deepEqual(topRankPages("<loc>https://www.toprank.com/fighters/bruce-carrington</loc><loc>https://www.toprank.com/about-us</loc>"), ["https://www.toprank.com/fighters/bruce-carrington"]);
  const tr = parseTopRankFighter(`<img alt="Background image: fighter profile for Bruce Carrington" src="/_ipx/bg.jpg"><img alt="Bruce Carrington" srcset="https://api.toprank.com/storage/uploads/743/conversions/BC-thumb.webp 1x" src="x">`, "https://www.toprank.com/fighters/bruce-carrington");
  assert.deepEqual(tr && [tr.name, tr.imageUrl, tr.credit], ["Bruce Carrington", "https://api.toprank.com/storage/uploads/743/conversions/BC-thumb.webp", "Top Rank"]);
  const qb = parseQueensberry(`<a href="/pages/moses-itauma" class="image-item-x fighter-card-links"><div><img loading="lazy" src="//queensberry.co.uk/cdn/shop/files/Moses.png?v=1" alt=""></div></a>`);
  assert.deepEqual(qb.map((x) => [x.name, x.imageUrl, x.pageUrl]), [["Moses Itauma", "https://queensberry.co.uk/cdn/shop/files/Moses.png?v=1", "https://www.queensberry.co.uk/pages/moses-itauma"]]);
  const gb = parseGoldenBoy(`<img src="https://www.goldenboy.com/wp-content/uploads/gf.png" class="fighter-image">\n<a href="https://www.goldenboy.com/fighter-profile/gabriela-fundora/"><div class="overlay-text"><h5 class="fighter-name">Gabriela <span class="text-primary">Fundora </span></h5>`);
  assert.deepEqual(gb.map((x) => x.name), ["Gabriela Fundora"]);
  assert.deepEqual(namesIn("Amir Khan Rules Out December Manny Pacquiao Fight").filter((n) => n.split(" ").length === 2).slice(0, 3), ["Amir Khan", "Khan Rules", "Rules Out"]);
});

test("news pictures: only a headline naming one fighter we hold, of any era, and no fight", () => {
  const d = world();
  const got = newsCandidates(d, undefined, "2026-12-22", () => true);
  assert.deepEqual(got.map((x) => [x.name, x.newsId]), [["Manny Pacquiao", 2]], "Khan in the first headline (not active, still ours) and a 'vs' in the third rule them out");
});

test("a picture is proposed only for a fighter with none, saved shrunk under its hash; approval writes it with the credit; a photo since is never replaced; a replay puts it back", async () => {
  const d = world();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r239-"));
  const img = await png();
  const r = await photoChanges(d, [
    { name: "Bruce Carrington", imageUrl: "https://api.toprank.com/a.webp", pageUrl: "https://www.toprank.com/fighters/bruce-carrington", credit: "Top Rank", kind: "promoter" },
    { name: "Gabriela Fundora", imageUrl: "https://www.goldenboy.com/g.png", pageUrl: "https://www.goldenboy.com/fighter-profile/gabriela-fundora/", credit: "Golden Boy Promotions", kind: "promoter" },
    { name: "Nobody Weknow", imageUrl: "https://x/y.png", pageUrl: "https://x/", credit: "Top Rank", kind: "promoter" },
  ], { dir, today: "2026-12-22", fetchImage: async () => img });
  assert.deepEqual(r.changes.map((c) => c.targetKey), ["photo|b1"]);
  assert.match(r.refused.map((x) => x.reason).join(" "), /1: the fighter has a photo already/);
  const ev = r.changes[0].evidence as { apply: { file: string } };
  assert.match(ev.apply.file, /^[a-f0-9]{16}\.webp$/);
  assert.ok((await sharp(fs.readFileSync(path.join(dir, ev.apply.file))).metadata()).width! <= 480);
  assert.equal(groupOf("photo_found", r.changes[0].targetKey, r.changes[0].evidence), "photo.promoter");
  assert.deepEqual(applyPhoto(d, r.changes[0], dir), { ok: true, changed: true });
  const row = d.prepare("SELECT photo_url, photo_credit FROM boxers WHERE id = 1").get() as { photo_url: string; photo_credit: string };
  assert.equal(row.photo_url, `/api/fighter-photo/${ev.apply.file}`);
  assert.deepEqual(JSON.parse(row.photo_credit), { text: "Top Rank", license: "", licenseUrl: null, pageUrl: "https://www.toprank.com/fighters/bruce-carrington", source: "Promoter's website (not licensed)" });
  assert.deepEqual(applyPhoto(d, r.changes[0], dir), { ok: true, changed: false });
  d.exec("UPDATE boxers SET photo_url = 'https://upload.wikimedia.org/z.jpg' WHERE id = 1");
  assert.deepEqual(applyPhoto(d, r.changes[0], dir), { ok: false, error: "stale" }, "a free photo found since stays");
  // a reload starts the fighter over; the replay puts the approved picture back
  d.exec("UPDATE boxers SET photo_url = NULL, photo_credit = NULL WHERE id = 1");
  const acc = new DatabaseSync(":memory:");
  acc.exec("CREATE TABLE proposals (source TEXT, kind TEXT, status TEXT, evidence_json TEXT)");
  acc.prepare("INSERT INTO proposals VALUES (?, 'photo_found', 'approved', ?)").run(WEB_PHOTOS_SOURCE_ID, JSON.stringify(r.changes[0].evidence));
  assert.deepEqual(replayPhotos(d, acc, dir), { applied: 1, alreadyThere: 0, skipped: 0 });
});

test("Wikipedia lead pictures: the article's free picture for a fighter with none, through the same licence check; refused files and none recorded", async () => {
  const d = world();
  const r = await resolveWikipediaLeads(d, {
    lookup: async (titles) => new Map(titles.filter((t) => t !== "Amir Khan (boxer)").map((t) => [t, `${t}.jpg`])),
    image: async (f) => (f.startsWith("Manny") ? { reject: "image too small" } : { fileTitle: f, thumbUrl: `https://upload.wikimedia.org/thumb/${f}`, pageUrl: `https://commons.wikimedia.org/wiki/File:${f}`, license: "CC BY-SA 4.0", licenseUrl: null, credit: "A. Photographer, CC BY-SA 4.0" }),
  });
  assert.deepEqual(r, { checked: 3, matched: 1, noMatch: 2, errors: 0 });
  assert.equal((d.prepare("SELECT photo_url FROM boxers WHERE id = 1").get() as { photo_url: string }).photo_url, "https://upload.wikimedia.org/thumb/Bruce Carrington.jpg");
  assert.deepEqual((d.prepare("SELECT reason FROM boxer_media ORDER BY boxer_id").all() as { reason: string }[]).map((x) => x.reason),
    ["wikipedia lead: the article's own free picture", "wikipedia lead: image too small", "wikipedia lead: no free picture leads the article"]);
  assert.equal((await resolveWikipediaLeads(d, { lookup: async () => { throw new Error("asked again"); } })).checked, 0, "an article looked at is not asked again");
});

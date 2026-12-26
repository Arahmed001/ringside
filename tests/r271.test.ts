import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { listNewsPhotos, removeNewsPhotos } from "../lib/photos/news-review";
import { CREDIT_SOURCE, WEB_PHOTOS_SOURCE_ID } from "../lib/photos/web";

/** Round 271: news pictures listed for the owner, removed on their word, never put back by a reload; no longer proposed. */
function dbs() {
  const main = new DatabaseSync(":memory:");
  main.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, slug TEXT, name TEXT, external_id TEXT, photo_url TEXT, photo_credit TEXT);
    CREATE TABLE news_items (source TEXT, guid TEXT, title TEXT, url TEXT, published TEXT, snippet TEXT, fetched_at TEXT);`);
  const credit = (source: string, page: string) => JSON.stringify({ text: "Boxing News 24", license: "", licenseUrl: null, pageUrl: page, source });
  const ins = main.prepare("INSERT INTO boxers (id, slug, name, external_id, photo_url, photo_credit) VALUES (?,?,?,?,?,?)");
  ins.run(1, "liam-paro", "Liam Paro", "v1", "/api/fighter-photo/08b806f24013f7f8.webp", credit(CREDIT_SOURCE.news, "https://www.boxingnews24.com/haney-paro/"));
  ins.run(2, "good-news", "Good News", "v2", "/api/fighter-photo/aaaaaaaaaaaaaaaa.webp", credit(CREDIT_SOURCE.news, "https://www.boxingnews24.com/good/"));
  ins.run(3, "promoted", "Promoted Fighter", "v3", "/api/fighter-photo/bbbbbbbbbbbbbbbb.webp", credit(CREDIT_SOURCE.promoter, "https://www.toprank.com/fighters/x"));
  main.prepare("INSERT INTO news_items (source, guid, title, url) VALUES ('bn24','g1','Bill Haney warns Liam Paro over VADA testing dispute','https://www.boxingnews24.com/haney-paro/')").run();
  const acc = new DatabaseSync(":memory:");
  acc.exec(`CREATE TABLE proposals (id INTEGER PRIMARY KEY, source TEXT, kind TEXT, status TEXT, evidence_json TEXT, decided_at TEXT, note TEXT)`);
  const p = acc.prepare("INSERT INTO proposals (id, source, kind, status, evidence_json) VALUES (?,?,?,?,?)");
  p.run(10, WEB_PHOTOS_SOURCE_ID, "photo_found", "approved", JSON.stringify({ apply: { ext: "v1", kind: "news" } }));
  p.run(11, WEB_PHOTOS_SOURCE_ID, "photo_found", "approved", JSON.stringify({ apply: { ext: "v2", kind: "news" } }));
  return { main, acc };
}

test("the list holds only news pictures, with the story's headline", () => {
  const { main } = dbs();
  const l = listNewsPhotos(main);
  assert.deepEqual(l.map((p) => p.slug), ["good-news", "liam-paro"]);
  assert.equal(l.find((p) => p.slug === "liam-paro")!.headline, "Bill Haney warns Liam Paro over VADA testing dispute");
});

test("removing takes the picture off and rejects its proposal; a fighter kept, or not from news, is left alone", () => {
  const { main, acc } = dbs();
  const r = removeNewsPhotos(main, acc, ["liam-paro", "promoted"]);
  assert.deepEqual(r, { removed: ["liam-paro"], notNews: ["promoted"] });
  const photo = (id: number) => (main.prepare("SELECT photo_url p FROM boxers WHERE id = ?").get(id) as { p: string | null }).p;
  assert.equal(photo(1), null);
  assert.ok(photo(2) && photo(3));
  const st = (id: number) => (acc.prepare("SELECT status s FROM proposals WHERE id = ?").get(id) as { s: string }).s;
  assert.equal(st(10), "rejected", "a reload (replayPhotos reads approved ones) does not put it back");
  assert.equal(st(11), "approved");
});

test("news stories are no longer read for pictures", () => {
  const s = fs.readFileSync("lib/photos/web.ts", "utf8");
  assert.match(s, /const news: Found\[\] = \[\];/);
  assert.doesNotMatch(s.slice(s.indexOf("export const webPhotosSource")), /newsCandidates\(/);
  assert.match(fs.readFileSync("package.json", "utf8"), /"photos:news": "tsx scripts\/photos-news\.ts"/);
});

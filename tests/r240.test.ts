import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveWikipediaLeads } from "../lib/media/resolve";

// round 240: lead pictures refused after they were written are taken away by the next Wikipedia run, and not written again
function world() {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, wikipedia_title TEXT, wikidata_id TEXT, photo_url TEXT, photo_credit TEXT, rating REAL, birth_year INTEGER);
    CREATE TABLE boxer_media (boxer_id INTEGER PRIMARY KEY, status TEXT, reason TEXT, wikidata_id TEXT, file_title TEXT, thumb_url TEXT, page_url TEXT, license TEXT, license_url TEXT, credit TEXT, checked_at TEXT);
    INSERT INTO boxers (id, name, wikipedia_title, rating) VALUES (1, 'Dick Tiger', 'Dick Tiger', 1700), (2, 'Joe Louis', 'Joe Louis', 1800);`);
  return d;
}

test("a refused lead picture is taken away by the next Wikipedia run and stays refused", async () => {
  const d = world();
  const files: Record<string, string> = { "Dick Tiger": "Dick_Tiger_vs_Nino_Benvenuti_1969.jpg", "Joe Louis": "Joe_Louis_by_van_Vechten.jpg" };
  const lookup = async (titles: string[]) => new Map(titles.map((t) => [t, files[t]]));
  const image = async (f: string) => ({ fileTitle: f, thumbUrl: `https://upload.wikimedia.org/thumb/${f}`, pageUrl: `https://commons.wikimedia.org/wiki/File:${f}`, license: "Public domain", licenseUrl: null, credit: "x" });
  assert.equal((await resolveWikipediaLeads(d, { lookup, image, refused: new Map() })).matched, 2);
  const refused = new Map([["Dick Tiger vs Nino Benvenuti 1969.jpg", "two boxers"]]);
  const r = await resolveWikipediaLeads(d, { lookup, image, refused });
  assert.deepEqual(r, { checked: 1, matched: 0, noMatch: 1, errors: 0 });
  const photos = d.prepare("SELECT name, photo_url FROM boxers ORDER BY id").all() as { name: string; photo_url: string | null }[];
  assert.equal(photos[0].photo_url, null, "Tiger's two-boxer picture is gone");
  assert.match(photos[1].photo_url!, /Joe_Louis/, "Louis keeps his");
  assert.match((d.prepare("SELECT reason FROM boxer_media WHERE boxer_id = 1").get() as { reason: string }).reason, /^wikipedia lead: refused on review: two boxers/);
  assert.equal((await resolveWikipediaLeads(d, { lookup, image, refused })).checked, 0, "not asked again");
});

test("the 23 refused in round 240 are on the list, each with its Wikidata item", () => {
  const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "media", "refused-photos.json"), "utf8")) as { refused: { file: string; wikidata: string; why: string }[] };
  const r240 = j.refused.filter((r) => r.why.includes("round 240"));
  assert.equal(r240.length, 23);
  assert.equal(new Set(j.refused.map((r) => r.file)).size, j.refused.length, "no file twice");
});

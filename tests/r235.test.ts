import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dropRefusedPhotos, refusedPhotos } from "../lib/media/resolve";

/** Round 235: photos refused on review; (more below as the round goes on). */

test("the reviewed list is well formed: every entry names a file, its fighter, its Wikidata item and why", () => {
  const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "media", "refused-photos.json"), "utf8")) as { refused: { file: string; wikidata: string; fighter: string; why: string }[] };
  assert.ok(j.refused.length >= 20);
  for (const r of j.refused) { assert.match(r.file, /\.(jpe?g|png|gif|svg|tiff?|webp)$/i, r.file); assert.match(r.wikidata, /^Q\d+$/); assert.ok(r.fighter && r.why.length > 10); }
  assert.ok(refusedPhotos().get("Hughie Fury - 2016-04-30.jpg")?.includes("Hughie Fury"), "Fred Kassi's picture of Hughie Fury is refused");
});

test("a refused file is taken away from the fighter shown with it, and the photo is cleared; others are untouched", () => {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT, photo_url TEXT, photo_credit TEXT);
    CREATE TABLE boxer_media (boxer_id INTEGER PRIMARY KEY, status TEXT, reason TEXT, wikidata_id TEXT, file_title TEXT, thumb_url TEXT, page_url TEXT, license TEXT, license_url TEXT, credit TEXT, checked_at TEXT);
    INSERT INTO boxers VALUES (1,'Fred Kassi','https://x/hughie.jpg','{}'),(2,'Kept','https://x/kept.jpg','{}');
    INSERT INTO boxer_media VALUES (1,'matched',NULL,'Q1','Hughie_Fury_-_2016-04-30.jpg','https://x/hughie.jpg',NULL,'CC BY 2.0',NULL,'c','2026-12-21'),(2,'matched',NULL,'Q2','Kept.jpg','https://x/kept.jpg',NULL,'CC0',NULL,'c','2026-12-21');`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r235-")), file = path.join(dir, "refused.json");
  fs.writeFileSync(file, JSON.stringify({ refused: [{ file: "Hughie Fury - 2016-04-30.jpg", wikidata: "Q1", fighter: "Fred Kassi", why: "the file is a photograph of Hughie Fury" }] }));
  assert.equal(dropRefusedPhotos(d, refusedPhotos(file)), 1);
  assert.deepEqual({ ...(d.prepare("SELECT status, reason, thumb_url FROM boxer_media WHERE boxer_id = 1").get() as object) }, { status: "no_match", reason: "refused on review: the file is a photograph of Hughie Fury", thumb_url: null });
  assert.equal((d.prepare("SELECT photo_url FROM boxers WHERE id = 1").get() as { photo_url: string | null }).photo_url, null);
  assert.equal((d.prepare("SELECT photo_url FROM boxers WHERE id = 2").get() as { photo_url: string }).photo_url, "https://x/kept.jpg");
  assert.equal(dropRefusedPhotos(d, refusedPhotos(file)), 0);
  assert.equal(refusedPhotos(path.join(dir, "missing.json")).size, 0);
});

test("long jobs write in batches and a never-quiet writer forces a rebuild only every ten minutes (the 21 December slowdown)", async () => {
  const { BATCH } = await import("../lib/media/resolve");
  const { MAX_WAIT_MS } = await import("../lib/world");
  assert.equal(BATCH, 250);
  assert.equal(MAX_WAIT_MS, 600_000);
  const src = fs.readFileSync(path.join(process.cwd(), "lib", "importers", "social.ts"), "utf8");
  assert.equal(src.match(/BEGIN IMMEDIATE/g)?.length, 1, "the social import commits once");
});

test("historic fights: with no title note, the division is the one both boxers' nearest held fights within two years are in", async () => {
  const { historySource } = await import("../lib/watch/history");
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, birth_year INT, weight_class TEXT, rating REAL);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);
    INSERT INTO boxers VALUES (1,'b1','Alan Holder',NULL,NULL,'Alan Holder',1990,'Middleweight',1600),(2,'b2','Bert Opponent',NULL,NULL,NULL,1990,'Light Heavyweight',1500),(3,'b3','Carl Other',NULL,NULL,NULL,1990,'Welterweight',1500);
    INSERT INTO events VALUES (10,'e10','A','2015-06-01',NULL,NULL,NULL,NULL),(11,'e11','B','2015-07-01',NULL,NULL,NULL,NULL);
    INSERT INTO bouts VALUES (100,'v100',10,1,3,'Super Middleweight',10,1,'UD',10,0,NULL),(101,'v101',11,2,3,'Super Middleweight',10,2,'UD',10,0,NULL);`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r235-h-"));
  const wikitext = "==Professional boxing record==\n{| class=\"wikitable\"\n! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes\n|-\n| 9 || Win || 9–0 || Bert Opponent || TKO || 4 (8) || Mar 1, 2015 || Leeds, England ||\n|}";
  fs.writeFileSync(path.join(dir, "Alan_Holder.json"), JSON.stringify({ page: "Alan_Holder", revision: "1", wikitext }));
  const r = await historySource.run!({ main: d, fetch: { cacheDir: dir }, log: () => {} });
  assert.equal(r.changes.length, 1, JSON.stringify(r.refused));
  assert.equal((r.changes[0].new as { division: string }).division, "Super Middleweight", "the stored divisions (middle, light heavy) differ; the fights around it settle it");
  assert.match((r.changes[0].evidence as { divisionFrom: string }).divisionFrom, /nearest held fights/);
});

test("the approval page splits added fights into those both fighters' articles tell the same way and those from one article", async () => {
  const { groupOf } = await import("../lib/watch/group-key");
  assert.equal(groupOf("fight_added", "history|x", { corroboration: "both fighters' articles agree" }), "fight.both_articles");
  assert.equal(groupOf("fight_added", "history|x", JSON.stringify({ corroboration: "single unofficial source" })), "fight.one_article");
  assert.equal(groupOf("fight_added", "history|x"), "fight.one_article");
  assert.equal(groupOf("result_change", "r|1"), "result", "other kinds unchanged");
  const { proposalGroups } = await import("../lib/watch/groups");
  const acc = new DatabaseSync(":memory:");
  acc.exec(`CREATE TABLE proposals (id INTEGER PRIMARY KEY, source TEXT, kind TEXT, target_key TEXT, label TEXT, old_json TEXT, new_json TEXT, evidence_json TEXT, first_seen TEXT, status TEXT, checked_note TEXT);
    INSERT INTO proposals VALUES (1,'wikipedia:history','fight_added','history|a','A',NULL,'{}','{"corroboration":"both fighters'' articles agree"}','2026-12-22','pending',NULL),
      (2,'wikipedia:history','fight_added','history|b','B',NULL,'{}','{"corroboration":"single unofficial source"}','2026-12-22','pending',NULL),
      (3,'wikipedia:history','fight_added','history|c','C',NULL,'{}','{"corroboration":"both fighters'' articles agree"}','2026-12-22','pending',NULL);`);
  const g = proposalGroups(acc).map((x) => [x.field, x.count]);
  assert.deepEqual(g, [["fight.both_articles", 2], ["fight.one_article", 1]]);
});

test("new fighters from Wikidata: Hall of Famers and world champions we do not hold, proposed; approved ones get their fights from the history reader", async () => {
  const { newBoxerChanges, applyNewBoxer, wikidataTwins } = await import("../lib/watch/new-boxers");
  const { historySource } = await import("../lib/watch/history");
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, slug TEXT UNIQUE, name TEXT, nickname TEXT, aliases TEXT, country TEXT, birth_year INT, height_cm INT, birth_date TEXT, wikidata_id TEXT, wikipedia_title TEXT, sex TEXT, active INT, weight_class TEXT, rating REAL DEFAULT 1500);
    CREATE TABLE wikidata_boxers (qid TEXT PRIMARY KEY, name TEXT, birth_date TEXT, birth_year INT, country TEXT, height_cm INT, ibhof_id TEXT, enwiki TEXT, nickname TEXT, death_date TEXT, matched_boxer_id INT, match_method TEXT);
    CREATE TABLE title_reigns (id INTEGER PRIMARY KEY, org TEXT, division TEXT, name TEXT, wikidata_id TEXT, boxer_id INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);
    INSERT INTO boxers (id, external_id, slug, name, birth_year) VALUES (1,'v1','carlos-ortiz','Carlos Ortiz',1936);
    INSERT INTO wikidata_boxers VALUES ('Q1','Sugar Ray Leonard','1956-05-17',1956,'United States',178,'modern/leonardray','Sugar Ray Leonard','Sugar',NULL,NULL,NULL),
      ('Q2','Marvelous Marvin Hagler','1954-05-23',1954,'United States',175,'modern/hagler','Marvelous Marvin Hagler','Marvelous',NULL,NULL,NULL),
      ('Q3','Carlos Ortíz','1936-09-09',1936,'Puerto Rico',NULL,'modern/ortiz','Carlos Ortiz (boxer)',NULL,NULL,NULL,NULL),
      ('Q4','Q4',NULL,1975,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL),
      ('Q5','Not Notable',NULL,1990,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL),
      ('Q6','Roberto Durán',NULL,1951,'Argentina',NULL,'modern/duran',NULL,NULL,NULL,NULL,NULL);
    INSERT INTO title_reigns VALUES (1,'WBC','Middleweight','Marvin Hagler','Q2',NULL),(2,'WBA','Super Middleweight','?','Q4',NULL);
    ALTER TABLE wikidata_boxers ADD COLUMN weight_kg REAL; UPDATE wikidata_boxers SET weight_kg = 66 WHERE qid = 'Q1'; UPDATE wikidata_boxers SET weight_kg = 61 WHERE qid = 'Q6';
    ALTER TABLE title_reigns ADD COLUMN start_date TEXT;`);
  const b = (q: string, p: string, v: string, label?: string) => ({ b: { value: `http://www.wikidata.org/entity/${q}` }, s: { value: `http://www.wikidata.org/entity/${v}` }, p: { value: `http://www.wikidata.org/prop/direct/${p}` }, ...(label ? { cLabel: { value: label } } : {}) });
  const fetchRows = async (q: string) => q.includes("altLabel") ? [{ b: { value: "http://www.wikidata.org/entity/Q2" }, a: { value: "Marvin Hagler" } }, { b: { value: "http://www.wikidata.org/entity/Q2" }, a: { value: "Hagler" } }]
    : q.includes("P21")
    ? ["Q1", "Q2", "Q3", "Q4", "Q6"].map((x) => b(x, "P21", "Q6581097"))
    : [b("Q1", "P27", "x", "United States of America"), b("Q2", "P27", "x", "United States of America"), b("Q6", "P1532", "x", "United States of America"), b("Q6", "P27", "x", "Argentina")];
  const r = await newBoxerChanges(d, { fetchRows });
  assert.deepEqual(r.changes.filter((c) => c.kind === "boxer_added").map((c) => (c.new as { name: string }).name).sort(), ["Marvelous Marvin Hagler", "Roberto Durán", "Sugar Ray Leonard"]);
  // round 237: the one namesake we hold, born the same year: a link, not a refusal
  assert.deepEqual(r.changes.filter((c) => c.kind === "boxer_linked").map((c) => c.targetKey), ["link|v1|Q3"]);
  assert.match(r.refused.find((x) => x.scope === "Q4")!.reason, /no name/);
  const country = (n: string) => (r.changes.find((c) => (c.new as { name: string }).name === n)!.new as { country: string | null }).country;
  assert.equal(country("Sugar Ray Leonard"), "United States");
  assert.equal(country("Roberto Durán"), null, "country for sport and citizenship disagree: left blank");
  const div = (n: string) => (r.changes.find((c) => (c.new as { name: string }).name === n)!.new as { weightClass: string }).weightClass;
  assert.deepEqual([div("Marvelous Marvin Hagler"), div("Sugar Ray Leonard"), div("Roberto Durán")], ["Middleweight", "Welterweight", "Lightweight"], "round 236: from the reign, else the Wikidata weight");

  for (const c of r.changes.filter((c) => c.kind === "boxer_added" && /Leonard|Hagler/.test(c.label))) assert.deepEqual(applyNewBoxer(d, c), { ok: true, changed: true });
  const hagler = d.prepare("SELECT id, slug, sex, wikidata_id, wikipedia_title, active FROM boxers WHERE external_id = 'wikidata:Q2'").get() as Record<string, unknown>;
  assert.deepEqual({ ...hagler, id: undefined }, { id: undefined, slug: "marvelous-marvin-hagler", sex: "male", wikidata_id: "Q2", wikipedia_title: "Marvelous Marvin Hagler", active: 0 });
  assert.equal((d.prepare("SELECT aliases FROM boxers WHERE external_id = 'wikidata:Q2'").get() as { aliases: string }).aliases, '["Marvin Hagler"]', "Wikidata's English alias, one-word ones left out");
  assert.equal((d.prepare("SELECT boxer_id FROM title_reigns WHERE id = 1").get() as { boxer_id: number }).boxer_id, hagler.id, "the reign points to the new fighter");
  assert.equal(applyNewBoxer(d, r.changes.find((c) => /Hagler/.test(c.label))!).ok, true);

  // their fight follows: Leonard's article has Hagler, and both are now held
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r235-nb-"));
  const table = (rows: string[]) => `==Professional boxing record==\n{| class="wikitable"\n! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes\n${rows.map((x) => `|-\n| ${x}`).join("\n")}\n|}`;
  fs.writeFileSync(path.join(dir, "Sugar_Ray_Leonard.json"), JSON.stringify({ page: "Sugar_Ray_Leonard", revision: "1", wikitext: table(["34 || Win || 34–1 || Marvin Hagler || SD || 12 || Apr 6, 1987 || Caesars Palace, Paradise, Nevada, US || Won WBC middleweight title"]) }));
  fs.writeFileSync(path.join(dir, "Marvelous_Marvin_Hagler.json"), JSON.stringify({ page: "Marvelous_Marvin_Hagler", revision: "1", wikitext: table(["67 || Loss || 62–3–2 || Sugar Ray Leonard || SD || 12 || Apr 6, 1987 || Caesars Palace, Paradise, Nevada, US || Lost WBC middleweight title"]) }));
  const h = await historySource.run!({ main: d, fetch: { cacheDir: dir }, log: () => {} });
  assert.equal(h.changes.length, 1, JSON.stringify(h.refused));
  assert.match(h.changes[0].label, /Sugar Ray Leonard won by SD, round 12 of 12/);
  assert.equal((h.changes[0].evidence as { corroboration: string }).corroboration, "both fighters' articles agree");

  // a vendor fighter of the same name and year arriving later is reported, never merged here
  d.exec("INSERT INTO boxers (id, external_id, slug, name, birth_year) VALUES (99,'v99','sugar-ray-leonard-2','Sugar Ray Leonard',1956)");
  assert.deepEqual(wikidataTwins(d).map((t) => t.vendor), ["Sugar Ray Leonard (v99)"]);
});

import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { kanaToRomaji, romaKey } from "../lib/names/roma";
import { readHeld } from "../lib/watch/fights";
import { heldBoxer, nameIndex } from "../lib/watch/fixtures";
import { parseGoldenBoyEvent, parseOhashi, parseWbaChampionRows } from "../lib/photos/web";
import { compareChampions, compareRatings, parseWbaChampions, parseWbcChampions, parseWbcRatings, parseWboChampions, type BodyChampion } from "../lib/titles/bodies-check";
import { allowanceWaitNow } from "../lib/nightly-status";
import { spotLog } from "../lib/watch/groups";

/** Round 247: the owner's options 1-6 of 2026-12-24. */
const work = fs.mkdtempSync(path.join(os.tmpdir(), "r247-"));
after(() => fs.rmSync(work, { recursive: true, force: true }));

function db(boxers: [number, string, string | null][], reigns: [string, string, string][] = []) {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, birth_year INT, weight_class TEXT, slug TEXT, photo_url TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);
    CREATE TABLE title_reigns (id INTEGER PRIMARY KEY, org TEXT, division TEXT, category TEXT DEFAULT '', name TEXT, status TEXT, start_date TEXT, current INT, source TEXT DEFAULT '');
    INSERT INTO events VALUES (1, 'e1', 'Card', '2026-06-01', NULL, NULL, NULL, 'completed');`);
  const ins = d.prepare("INSERT INTO boxers (id, external_id, name, weight_class, slug) VALUES (?, ?, ?, ?, ?)");
  for (const [id, name, wc] of boxers) { ins.run(id, `b${id}`, name, wc, name.toLowerCase().replace(/ /g, "-")); d.prepare("INSERT INTO bouts (external_id, event_id, red_id, blue_id, status) VALUES (?, 1, ?, 999, 'completed')").run(`x${id}`, id); }
  for (const [org, division, name] of reigns) d.prepare("INSERT INTO title_reigns (org, division, name, start_date, current) VALUES (?, ?, ?, '2025-01-01', 1)").run(org, division, name);
  return d;
}

test("option 2: Japanese long vowels fold together, kana reads as romaji, and a name spelled the other way finds the one fighter", () => {
  assert.equal(romaKey("Kenshin Ohshima"), romaKey("Kenshin Oshima"));
  assert.equal(romaKey("Jyunya Shimada"), romaKey("Junya Shimada"));
  assert.equal(romaKey("Yūta Sakai"), romaKey("Yuuta Sakai"));
  assert.equal(kanaToRomaji("いしい たけし"), "ishii takeshi");
  assert.equal(kanaToRomaji("きょうすけ"), "kyousuke");
  assert.equal(kanaToRomaji("まっちゃん"), "matchan");
  assert.equal(kanaToRomaji("テラジ"), "teraji");
  assert.equal(romaKey("Takuma Inoue"), "takuma inoue", "an ou followed by a vowel is two sounds, kept");
  assert.equal(kanaToRomaji("井上"), null, "kanji is not guessed at");
  const d = db([[1, "Kenshin Oshima", "Flyweight"], [2, "John Ohara", null]]);
  const h = readHeld(d), idx = nameIndex(h);
  assert.equal(heldBoxer(h, "Kenshin Ohshima", "2026-12-24", idx)?.id, 1);
  assert.equal(heldBoxer(h, "Kenshin Oshima", "2026-12-24", idx)?.id, 1, "the exact name still finds them first");
  assert.equal(heldBoxer(h, "Kenji Oshima", "2026-12-24", idx), null);
});

test("option 2: Ohashi's rows: the kana reading turned round, checked against the link's code; a reading that disagrees is left", () => {
  const row = (img: string, code: string, h1: string) => `<table class="gymbox"><tr><td class="description"><center><img src="images/${img}"><a href="../boxrec/?pf=2&code=${code}">BOX REC</a></center></td><td class="description"><h1>${h1}</h1></td></tr></table>`;
  const f = parseOhashi(row("ishii_t.jpg", "ishii_t", "石井 武志 (いしい たけし)") + row("sakai.jpg", "sakai", "坂井 優太 (さかい\u3000ゆうた)") + row("mori.jpg", "kimura", "森 且貴 (もり かつき)") + row("inoue_t.jpg", "inoue_n", "井上 拓真 (いのうえ たくま)"));
  assert.deepEqual(f.map((x) => [x.name, x.imageUrl]), [["Takeshi Ishii", "https://www.ohashi-gym.com/boxers/images/ishii_t.jpg"], ["Yuta Sakai", "https://www.ohashi-gym.com/boxers/images/sakai.jpg"]]);
});

test("option 3: a Golden Boy card with several bouts gives each corner with a picture; the placeholder glove gives nothing", () => {
  const corner = (name: string, img: string, c: string) => `<h5 class="text-white ${c === "blue" ? "blue-title " : ""}bout-fighter-name">${name}</h5><img src="${img}" class="bout-fighter-img-${c}">`;
  const up = (n: string) => `https://www.goldenboy.com/wp-content/uploads/2024/08/${n}-1200x1200.png`, glove = "https://www.goldenboy.com/wp-content/themes/goldenboy/assets/images/fighters/fighter-default-crop.png";
  const html = corner("Eric Priest", up("priest"), "red") + corner('Tyler "Hercules" Howard', glove, "blue") + corner("Grant Flores", up("flores"), "red") + corner("David Ramirez", up("ramirez"), "blue");
  assert.deepEqual(parseGoldenBoyEvent(html, "u").map((x) => x.name), ["Eric Priest", "Grant Flores", "David Ramirez"]);
  assert.deepEqual(parseGoldenBoyEvent(html + corner("Odd One", up("odd"), "red"), "u"), [], "an odd shape is not guessed at");
});

test("option 4: the WBA's regional champions pages give the pictured champions, not the no-image placeholder", () => {
  const f = parseWbaChampionRows(`<img src="https://wbaboxing.com/photos/boxers/no-image.jpg" alt="" class="img-circle"><img src="https://wbaboxing.com/photos/boxers/moses-itauma.jpg" alt="MOSES ITAUMA" class="img-circle"><img src="https://wbaboxing.com/photos/boxers/no-image.jpg" alt="SOMEONE" class="img-circle">`, "u");
  assert.deepEqual(f.map((x) => [x.name, x.kind, x.credit]), [["Moses Itauma", "body", "World Boxing Association"]]);
});

test("option 1: the bodies' champions pages (WBA world titles only, WBC's strip, WBO cards without interim), checked against our current reigns", () => {
  const wba = parseWbaChampions(`<td colspan="4"><span class="text-uppercase"> light heavyweight </span></td>
    <a href="https://www.wbaboxing.com/wba-boxer-profile/?id=1" class="text-blue"> DMITRY BIVOL </a> <p class="small text-uppercase" style="x"> WBA Super World </p>
    <a href="https://www.wbaboxing.com/wba-boxer-profile/?id=2" class="text-blue"> SOME GOLD </a> <p class="small text-uppercase" style="x"> WBA Gold </p>`);
  assert.deepEqual(wba.map((c) => [c.division, c.name, c.title]), [["Light Heavyweight", "Dmitry Bivol", "Super champion"]]);
  const wbc = parseWbcChampions(`<a href="https://wbcboxing.com/ratings/varonil/supermedio/" class="champions-marquee__item"> Saul Alvarez Supermedio </a><a href="https://wbcboxing.com/ratings/femenil/medio/" class="champions-marquee__item"> Claressa Shields Medio </a>`);
  assert.deepEqual(wbc.map((c) => [c.division, c.name]), [["Super Middleweight", "Saul Alvarez"]]);
  const card = (key: string, text: string) => `data-bs-toggle="modal" data-bs-target="#${key}Modal"><div>${text}</div> Fighter Profile`;
  const wbo = parseWboChampions(card("MIDDLEWEIGHTVacant", "No Country 0 W 160 LBS MIDDLEWEIGHT Vacant") + card("LTHEAVYWEIGHTCallumSmith", "United Kingdom 31 W INTERIM 175 LBS LT. HEAVYWEIGHT Callum Smith") + card("MINIFLYWEIGHTRyusei", "Japan 9 W 105 LBS MINI-FLYWEIGHT Ryusei Matsumoto"));
  assert.deepEqual(wbo.map((c) => [c.division, c.name]), [["Middleweight", null], ["Minimumweight", "Ryusei Matsumoto"]]);
  const d = db([], [["WBA", "Light Heavyweight", "Dmitrii Bivol"], ["WBC", "Super Middleweight", "Christian M'billi"], ["WBO", "Middleweight", "Denzel Bentley"], ["WBO", "Minimumweight", "Ryusei Matsumoto"]]);
  const r = compareChampions(d, [...wba, ...wbc, ...wbo] as BodyChampion[], [], "2026-12-24T00:00:00Z");
  const by = Object.fromEntries(r.rows.map((x) => [`${x.org} ${x.division}`, x]));
  assert.equal(by["WBA Light Heavyweight"].agree, true, "Dmitry / Dmitrii is the same man");
  assert.equal(by["WBC Super Middleweight"].agree, false);
  assert.equal(by["WBO Middleweight"].note, "the body shows the title vacant");
  assert.equal(by["WBO Minimumweight"].agree, true);
  assert.deepEqual([r.agree, r.differ], [2, 2]);
  assert.equal(r.rows[0].agree, false, "the differences first");
});

test("option 4: the WBC's ratings name fighters we place in another division, the widest gaps first", async () => {
  const html = (rows: [number, string][]) => rows.map(([n, name]) => `<tr><td class="ratings-archive__col-num">${n}.</td> <td class="ratings-archive__col-boxer"> <span class="ratings-archive__boxer-name">${name}</span> </td></tr>`).join("");
  assert.deepEqual(parseWbcRatings(html([[1, "Francisco Rodriguez Jr."], [2, "Thananchai Charunphak"]])), [{ rank: 1, name: "Francisco Rodriguez Jr." }, { rank: 2, name: "Thananchai Charunphak" }]);
  const d = db([[1, "Moses Itauma", "Heavyweight"], [2, "Jai Opetaia", "Heavyweight"], [3, "Nobody Known", null]]);
  const r = compareRatings(d, [{ division: "Heavyweight", rank: 3, name: "Moses Itauma" }, { division: "Cruiserweight", rank: 1, name: "Jai Opetaia" }, { division: "Flyweight", rank: 9, name: "Not Held" }], "2026-12-24");
  assert.deepEqual([r.read, r.held], [3, 2]);
  assert.deepEqual(r.elsewhere.map((x) => [x.name, x.wbcDivision, x.wbcRank, x.ours, x.gap]), [["Jai Opetaia", "Cruiserweight", 1, "Heavyweight", 1]]);
  const { divisionGap } = await import("../lib/titles/bodies-check");
  assert.equal(divisionGap("Bridgerweight", "Heavyweight"), 0, "we file the WBC's bridgerweights under cruiser or heavy");
  assert.equal(divisionGap("Lightweight", "Light Heavyweight"), 6);
  assert.equal(divisionGap("Flyweight", null), null);
});

test("option 5: old data while the nights wait for the vendor's allowance is said as a wait with its end, and not once the time has passed", () => {
  const dir = fs.mkdtempSync(path.join(work, "status-"));
  fs.writeFileSync(path.join(dir, "nightly-status.json"), JSON.stringify({ version: 1, started: "2026-12-24T03:30:00Z", finished: "2026-12-24T03:31:00Z", result: "ok", exitCode: 0,
    steps: [{ name: "update", exitCode: null, ok: true, skipped: true, message: "not asked: the vendor's request allowance is used up until 2027-01-03 13:02 UTC (the allowance resets at 2027-01-03T13:02Z)", seconds: 0 }] }));
  const env = { DATABASE_PATH: path.join(dir, "real.db") };
  assert.equal(allowanceWaitNow(env, Date.parse("2026-12-24T12:00:00Z")), "2027-01-03T13:02Z");
  assert.equal(allowanceWaitNow(env, Date.parse("2027-01-04T00:00:00Z")), null);
  assert.equal(allowanceWaitNow({ DATABASE_PATH: path.join(work, "none", "real.db") }), null);
});

test("option 6: a group decision logs the sampled rows that were shown, only those in the group, at most 100 ids", () => {
  assert.deepEqual(spotLog([1, 2, 3, 4], [2, 2, 4, 99]), { shown: 2, shownIds: [2, 4] });
  assert.deepEqual(spotLog([1, 2], []), {});
  const many = Array.from({ length: 150 }, (_, i) => i + 1);
  assert.equal(spotLog(many, many).shownIds!.length, 100);
});

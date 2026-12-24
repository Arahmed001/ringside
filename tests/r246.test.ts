import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { cpuPacer } from "../lib/jobs";
import { historySource } from "../lib/watch/history";
import { proposalGroups } from "../lib/watch/groups";
import { historySlice, runNightly } from "../lib/nightly";
import { makeTemplate, makeVolume, readStatusFile } from "./nightly-helpers";

/** Round 246: the owner's options 1-4 of 2026-12-23 (long runs kind to the site, saved as they go, a nightly slice, a spot check of big groups). */
const work = fs.mkdtempSync(path.join(os.tmpdir(), "r246-"));
let tpl = "";
before(async () => { tpl = await makeTemplate(work); });
after(() => fs.rmSync(work, { recursive: true, force: true }));

test("option 1: the pacer rests a busy run down to its share of the processor, and not a run that waits on the network", async () => {
  let wall = 0, cpu = 0; const slept: number[] = [];
  const p = cpuPacer({ share: 0.25, env: {}, now: () => wall, cpu: () => cpu, sleep: async (ms) => { slept.push(ms); wall += ms; } });
  cpu += 100; wall += 100; await p.breathe(); // 100 ms of processor in 100 ms: at a quarter share that is 400 ms of wall time, so 300 ms of rest
  assert.deepEqual(slept, [300]);
  cpu += 10; wall += 1500; await p.breathe(); // a fetch: 10 ms of processor in 1.5 s, under the share
  assert.deepEqual(slept, [300]);
  assert.equal(p.restedMs(), 300);
  const off = cpuPacer({ env: { WATCH_CPU_SHARE: "1" }, now: () => wall, cpu: () => cpu, sleep: async (ms) => { slept.push(ms); } });
  cpu += 1000; await off.breathe();
  assert.deepEqual(slept, [300], "WATCH_CPU_SHARE=1 turns it off");
  const tooLow = cpuPacer({ env: { WATCH_CPU_SHARE: "0.001" }, share: 0.5, now: () => wall, cpu: () => cpu, sleep: async (ms) => { slept.push(ms); wall += ms; } });
  cpu += 100; await tooLow.breathe();
  assert.equal(slept.at(-1), 200, "an out-of-range setting falls back to the share given");
});

function held(n: number) {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT, birth_year INT, weight_class TEXT, rating REAL, vendor_wins INT, vendor_losses INT, vendor_draws INT, record_disputed INT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, name TEXT, date TEXT, venue TEXT, city TEXT, country TEXT, status TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, event_id INT, red_id INT, blue_id INT, weight_class TEXT, rounds INT, winner_id INT, method TEXT, end_round INT, position INT, status TEXT);`);
  const dir = fs.mkdtempSync(path.join(work, "pages-"));
  const ins = d.prepare("INSERT INTO boxers VALUES (?,?,?,NULL,NULL,?,1970,'Heavyweight',?,0,0,0,0)");
  // fighter i beat fighter i+1 in 2000: each record has one fight with a held boxer
  for (let i = 1; i <= n; i++) {
    ins.run(i, `b${i}`, `Boxer Number${String.fromCharCode(64 + i)}`, `Boxer Number${String.fromCharCode(64 + i)}`, 2000 - i);
    const next = i < n ? `Boxer Number${String.fromCharCode(65 + i)}` : "Somebody Unheld";
    fs.writeFileSync(path.join(dir, `Boxer_Number${String.fromCharCode(64 + i)}.json`), JSON.stringify({ page: `Boxer_Number${String.fromCharCode(64 + i)}`, revision: "1",
      wikitext: `==Professional boxing record==\n{| class="wikitable"\n! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes\n|-\n| 1 || Win || 1–0 || ${next} || UD || 10 || Jan ${i}, 2000 || Las Vegas, Nevada, US ||\n|}` }));
  }
  return { d, dir };
}

test("option 2: a run saves what it has found every few fighters, records the fighters read, and a --resume run skips them", async () => {
  const { d, dir } = held(6);
  const saves: number[] = []; const done = new Set<number>(); const marked: number[] = [];
  const progress = { done, mark: (id: number) => { marked.push(id); }, reset: () => done.clear(), flush: () => { for (const id of marked.splice(0)) done.add(id); } };
  const r = await historySource.run!({ main: d, fetch: { cacheDir: dir }, log: () => {}, limit: 4, checkpointEvery: 2, progress,
    checkpoint: (soFar) => { saves.push(soFar.changes.length); progress.flush(); } });
  assert.ok(saves.length >= 1, "saved along the way");
  progress.flush();
  assert.equal(done.size, 4, "the four fighters read are recorded");
  assert.ok(r.changes.length >= 1);
  // the next --resume run reads only the two left
  const seen: number[] = [];
  const again = await historySource.run!({ main: d, fetch: { cacheDir: dir }, log: () => {}, progress: { ...progress, mark: (id: number) => { seen.push(id); marked.push(id); } } });
  assert.deepEqual(seen.sort(), [5, 6].filter((id) => !done.has(id)).sort());
  progress.flush();
  assert.equal(done.size, 6);
  // all read: the round starts again
  let reset = false;
  await historySource.run!({ main: d, fetch: { cacheDir: dir }, log: () => {}, limit: 1, progress: { ...progress, reset: () => { reset = true; done.clear(); } } });
  assert.ok(reset);
  assert.ok(again.compared >= 0);
});

test("option 3: the nightly history slice is 200 by default, and its single refusals (exit 3) are a normal night for that step", async () => {
  assert.equal(historySlice(undefined), 200);
  assert.equal(historySlice("500"), 500);
  assert.equal(historySlice("5"), 200);
  assert.equal(historySlice("abc"), 200);
  const v = makeVolume(tpl, "w-history");
  await runNightly({
    env: { DATABASE_PATH: v.db, ACCOUNTS_DB_PATH: v.accounts, BOXING_API_KEY: "test-key-not-real", RINGSIDE_LOCK_DIR: v.lockDir },
    settings: { WATCH_SOURCES: "history:nightly" }, lockDir: v.lockDir, now: () => new Date("2026-12-24T03:30:00Z"), log: () => {},
    updateCommand: { file: process.execPath, args: ["-e", "console.log('loaded: 0 events')"] },
    watchCommand: () => ({ file: process.execPath, args: ["-e", "console.log('  not proposed from A v B, 2001-01-01: the division is not known'); console.log('  proposals: 3 new'); process.exit(3)"] }),
  });
  const w = readStatusFile(v).steps.find((s) => s.name === "watch")!;
  assert.equal(w.ok, true, w.message);
  assert.match(fs.readFileSync("fly.toml", "utf8"), /^\s*WATCH_SOURCES = "history:nightly(?:,results:nightly)?"/m);
});

test("option 4: a big group shows a random 20 with the articles' links, a fresh draw each time; a small one its first rows", () => {
  const acc = new DatabaseSync(":memory:");
  acc.exec("CREATE TABLE proposals (id INTEGER PRIMARY KEY, source TEXT, kind TEXT, target_key TEXT, label TEXT, old_json TEXT, new_json TEXT, evidence_json TEXT, first_seen TEXT, status TEXT, checked_note TEXT)");
  const add = acc.prepare("INSERT INTO proposals (source, kind, target_key, label, old_json, new_json, evidence_json, first_seen, status) VALUES ('wikipedia:history','fight_added',?,?,NULL,'{}',?,'2026-12-23','pending')");
  for (let i = 0; i < 120; i++) add.run(`history|${i}`, `A${i} v B${i}, 2000-01-01: A${i} won`, JSON.stringify({ corroboration: "both fighters' articles agree", url: `https://en.wikipedia.org/wiki/A${i}#Professional_boxing_record`, alsoPage: `B ${i}` }));
  for (let i = 0; i < 5; i++) add.run(`history|one|${i}`, `C${i} v D${i}, 2000-01-01: C${i} won`, JSON.stringify({ corroboration: "single unofficial source", url: `https://en.wikipedia.org/wiki/C${i}` }));
  let seed = 1; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const big = proposalGroups(acc, "pending", rnd).find((g) => g.field === "fight.both_articles")!;
  assert.equal(big.spot, true);
  assert.equal(big.samples.length, 20);
  assert.ok(big.samples.some((s) => Number(s.label.slice(1, s.label.indexOf(" "))) >= 20), "drawn from the whole group, not the first 20");
  assert.deepEqual(big.samples[0].links!.length, 2);
  assert.match(big.samples[0].links![1], /^https:\/\/en\.wikipedia\.org\/wiki\/B_\d+$/);
  const again = proposalGroups(acc, "pending", rnd).find((g) => g.field === "fight.both_articles")!;
  assert.notDeepEqual(again.samples.map((s) => s.id), big.samples.map((s) => s.id), "another draw");
  const small = proposalGroups(acc).find((g) => g.field === "fight.one_article")!;
  assert.equal(small.spot, undefined);
  assert.deepEqual(small.samples.map((s) => s.label.slice(0, 2)), ["C0", "C1", "C2", "C3", "C4"]);
});

test("option 5: the sanctioning bodies' pages: WBA profiles (name in capitals), WBC heroes, WBO cards (name from the title, vacant skipped)", async () => {
  const { parseWbaProfile, parseWbcProfile, parseWbo, wbaProfiles, wbcProfiles, readBodies } = await import("../lib/photos/web");
  assert.deepEqual(wbaProfiles(`<a href="https://www.wbaboxing.com/wba-boxer-profile/?id=5636">JAI</a><a href="https://wbaboxing.com/wba-boxer-profile/?id=5636">x</a><a href="https://www.wbaboxing.com/wba-boxer-profile/?id=18060">y</a>`),
    ["https://www.wbaboxing.com/wba-boxer-profile/?id=5636", "https://www.wbaboxing.com/wba-boxer-profile/?id=18060"]);
  const wba = parseWbaProfile(`<img src="https://wbaboxing.com/photos/boxers/logo.png" alt="WBA"><img src="https://wbaboxing.com/photos/boxers/daiya-kira.jpg" alt="DAIYA KIRA" class="img-responsive center-block img-circle bg-darkgray">`, "https://www.wbaboxing.com/wba-boxer-profile/?id=1");
  assert.deepEqual([wba?.name, wba?.imageUrl, wba?.kind, wba?.credit], ["Daiya Kira", "https://wbaboxing.com/photos/boxers/daiya-kira.jpg", "body", "World Boxing Association"]);
  assert.equal(parseWbaProfile(`<img src="https://wbaboxing.com/photos/boxers/default.png" alt="NO ONE" class="center-block">`, "u"), null);
  assert.deepEqual(wbcProfiles(`<a href="https://wbcboxing.com/boxeador/naoya-inoue/"><h5>Naoya Inoue</h5></a><a href="https://wbcboxing.com/boxeadora/seniesa-estrada/">`),
    ["https://wbcboxing.com/boxeador/naoya-inoue/", "https://wbcboxing.com/boxeadora/seniesa-estrada/"]);
  assert.equal(parseWbcProfile(`<img class="boxer-hero__foto" src="https://wbcboxing.com/wp-content/uploads/2026/08/naoya-inoue-profile.png" alt="Naoya Inoue">`, "u")?.name, "Naoya Inoue");
  const card = (img: string, first: string, last: string) => `<div class="champion-image text-start"><img src="${img}" alt="${first} ${last} Lt. Heavyweight Champion"></div><h4 class="card-title"><span class='first-name'>${first}</span> <span class='last-name text-danger'>${last}</span></h4>`;
  const wbo = parseWbo(card("https://wboboxing.com/wp-content/uploads/2022/01/WBO-Champ-Male-32.png", "Dmitrii", "Bivol") + card("https://wboboxing.com/wp-content/uploads/2022/01/vacant-male.png", "Vacant", "Title"), "https://wboboxing.com/male-champions/");
  assert.deepEqual(wbo.map((f) => f.name), ["Dmitrii Bivol"], "the name from the title, not the alt text; the vacant slot skipped");
  // one body failing leaves the others
  const pages: Record<string, string> = { "https://www.wbaboxing.com/wba-ranking": "", "https://wbcboxing.com/": `<a href="https://wbcboxing.com/boxeador/naoya-inoue/">`, "https://wbcboxing.com/boxeador/naoya-inoue/": `<img class="boxer-hero__foto" src="https://wbcboxing.com/wp-content/uploads/a.png" alt="Naoya Inoue">` };
  const r = await readBodies(() => {}, async (u) => { if (u in pages) return pages[u]; throw new Error(`${u} answered 403`); });
  assert.deepEqual(r.found.map((f) => f.name), ["Naoya Inoue"]);
  assert.equal(r.failed.length, 3, "WBA, its regional pages (round 247) and WBO");
  assert.match(r.failed.join(" "), /WBA: no fighters read/);
});

test("option 6: Teiken's list (surname in capitals turned round, a foreign name kept, a card without its own page), and Golden Boy's event corners (nickname dropped)", async () => {
  const { parseTeiken, parseGoldenBoyEvent, goldenBoyEvents } = await import("../lib/photos/web");
  const li = (a: string | null, img: string, en: string) => `<li>${a ? `<a href="${a}">` : ""}<figure><img src="${img}" alt="" class="protect"></figure><div class="name"><div class="nameIn"><p class="jp">x</p><p class="en">${en}</p></div></div>${a ? "</a>" : ""}</li>`;
  const t = parseTeiken(li("ohba.html", "../assets/img/profile/ohba_index.jpg", "OHBA Masao") + li("linares.html", "../assets/img/profile/linares_index.jpg", "Jorge Linares") + li(null, "../assets/img/profile/c_inada_index.jpg", "INADA Chikashi"));
  assert.deepEqual(t.map((f) => [f.name, f.imageUrl, f.pageUrl]), [
    ["Masao Ohba", "https://www.teiken.com/assets/img/profile/ohba_index.jpg", "https://www.teiken.com/profile/ohba.html"],
    ["Jorge Linares", "https://www.teiken.com/assets/img/profile/linares_index.jpg", "https://www.teiken.com/profile/linares.html"],
    ["Chikashi Inada", "https://www.teiken.com/assets/img/profile/c_inada_index.jpg", "https://www.teiken.com/profile/index.html"],
  ]);
  assert.deepEqual(goldenBoyEvents(`<loc>https://www.goldenboy.com/the-event/july-24-ortiz-jr-vs-vargas/</loc><loc>https://www.goldenboy.com/fighters/</loc>`), ["https://www.goldenboy.com/the-event/july-24-ortiz-jr-vs-vargas/"]);
  const ev = `<h5 class="text-white bout-fighter-name ">Arnold Barboza Jr.<img src="flags/us.svg" class="flags"></h5><img src="https://www.goldenboy.com/wp-content/uploads/a-1200x1200.png" class="bout-fighter-img-red">
    <h5 class="text-white blue-title bout-fighter-name"><img src="flags/mx.svg" class="flags">Oscar "La Migrana" Duarte</h5><img src="https://www.goldenboy.com/wp-content/uploads/b-1200x1200.png" class="bout-fighter-img-blue flip-img">`;
  assert.deepEqual(parseGoldenBoyEvent(ev, "u").map((f) => [f.name, f.imageUrl]), [["Arnold Barboza Jr.", "https://www.goldenboy.com/wp-content/uploads/a-1200x1200.png"], ["Oscar Duarte", "https://www.goldenboy.com/wp-content/uploads/b-1200x1200.png"]]);
  assert.deepEqual(parseGoldenBoyEvent(ev.replace("bout-fighter-img-blue", "something-else"), "u"), [], "a page drawn another way is not guessed at");
});

test("options 5-6: a body's picture is its own group, credited to the body, counted apart on the coverage page", async () => {
  const { groupOf } = await import("../lib/watch/group-key");
  const { CREDIT_SOURCE } = await import("../lib/photos/web");
  const { sourceOf } = await import("../lib/photo-coverage");
  assert.equal(groupOf("photo_found", "photo|1", { kind: "body" }), "photo.body");
  assert.equal(groupOf("photo_found", "photo|1", { kind: "promoter" }), "photo.promoter");
  assert.equal(sourceOf({ photoUrl: "/api/fighter-photo/0123456789abcdef.webp", photoCredit: { source: CREDIT_SOURCE.body } }), "body");
  assert.equal(sourceOf({ photoUrl: "/api/fighter-photo/0123456789abcdef.webp", photoCredit: { source: CREDIT_SOURCE.promoter } }), "promoter");
});

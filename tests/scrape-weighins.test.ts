import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PoliteFetcher } from "../lib/research/fetcher";
import { overrideProblems } from "../lib/research/robots-overrides";
import { parseSitemap } from "../lib/scrape/sitemap";
import { claimsFromPage, cleanName, parseWeighLines, publishedDate, readWeight } from "../lib/scrape/weighins";
import { NOT_BOXING_URL, WEIGH_IN_URL } from "../lib/scrape/sites";

function web(pages: Record<string, { status?: number; type?: string; body: string }>) {
  const log: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    log.push(url);
    const p = pages[url];
    if (!p) return new Response("", { status: 404 });
    return new Response(p.body, { status: p.status ?? 200, headers: { "content-type": p.type ?? "text/html; charset=utf-8" } });
  }) as typeof fetch;
  let clock = 0;
  const opts = { contact: "research@example.org", fetchImpl, now: () => clock, sleep: async (ms: number) => { clock += ms; }, delayMs: 3000 };
  return { log, opts };
}

test("weigh-in lines: the list form, with or without kilograms, halves and a missing second weight", () => {
  const got = parseWeighLines([
    "Ryan Garcia (145.5 lbs) vs. Conor Benn (146 lbs)",
    "Leonardo Rubalcava (139lbs / 63.05kg) vs. William Flenoy (136.2lbs / 61.78kg)",
    "Fabian Rojo (146.4lbs / 66.40kg) vs. Daniel Gonzalez",
    "Main event: Naoya Inoue (121½) vs Sam Goodman (122)",
    "Garcia (25-2, 20 KOs) of Victorville, California, came in at 145.5 lbs.",
    "Jai Opetaia (30-0) vs. Noel Mikaelian (28-3)",
    "The odds (150) vs. the bookies (200)",
  ].join("\n"));
  assert.deepEqual(got.map((g) => [g.a.name, g.a.lb, g.b.name, g.b.lb]), [
    ["Ryan Garcia", 145.5, "Conor Benn", 146],
    ["Leonardo Rubalcava", 139, "William Flenoy", 136.2],
    ["Fabian Rojo", 146.4, "Daniel Gonzalez", null],
    ["Naoya Inoue", 121.5, "Sam Goodman", 122],
  ], "records are not weights, and lower-case words are not names");
  const ring = parseWeighLines("Junior welterweight, 12 rounds\nRichardson Hitchins (20-0, 8 KOs), 140 pounds, Brooklyn, New York\nOscar Duarte (30-2-1, 23 KOs), 140 pounds, Parral, Chihuahua, Mexico\nHeavyweight, 6 rounds\nJoshua Edwards (5-0, 5 KOs), 236.5 pounds, Houston, Texas\nBrandon Colantonio (7-1, 1 KO), 236 pounds, Victoria, Canada");
  assert.deepEqual(ring.map((g) => [g.a.name, g.a.lb, g.b.name, g.b.lb]), [["Richardson Hitchins", 140, "Oscar Duarte", 140], ["Joshua Edwards", 236.5, "Brandon Colantonio", 236]], "one boxer a line, two lines a bout");
  assert.equal(ring[0].line, "Richardson Hitchins (20-0, 8 KOs), 140 pounds, Brooklyn, New York Oscar Duarte (30-2-1, 23 KOs), 140 pounds, Parral, Chihuahua, Mexico");
  assert.equal(readWeight("146 ½"), 146.5);
  assert.equal(readWeight("121¾"), 121.75);
  assert.equal(readWeight("236 ¼"), 236.25);
  assert.equal(cleanName("• Co-main: Jesse 'Bam' Rodriguez"), "Jesse 'Bam' Rodriguez");
  assert.equal(cleanName("the winner"), null);
});

test("weigh-in pages: dated, official only, and matched to exactly one bout in the database", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INT, red_id INT, blue_id INT, status TEXT);
    INSERT INTO boxers VALUES (1,'Ryan Garcia'),(2,'Conor Benn'),(3,'Jose Ramirez'),(4,'Alexis Rocha');
    INSERT INTO events VALUES (1,'2026-09-13'),(2,'2025-01-01');
    INSERT INTO bouts VALUES (1,1,2,1,NULL),(2,2,3,4,NULL);`);
  const html = (title: string, date = "2026-09-12T03:54:54+00:00") => `<html><head><meta property="og:title" content="${title}"><meta property="article:published_time" content="${date}"></head><body></body></html>`;
  const text = "Ryan Garcia (145.5 lbs) vs. Conor Benn (146 lbs)\nJose Ramirez (146.5 lbs) vs. Alexis Rocha (146.5 lbs)\nRyan Garcia (145.5 lbs) vs. Conor Benn (146 lbs)";
  const page = { url: "https://example.com/photos-garcia-and-benn-make-weight/", text, site: "Example", accessedAt: "2026-12-15" };
  const r = claimsFromPage(db, { ...page, html: html("Garcia and Benn make weight") });
  assert.equal(r.claims.length, 2, "two boxers, the repeated line counted once; Ramirez-Rocha is not on a card near that date");
  assert.deepEqual(r.unmatched, ["Jose Ramirez (146.5 lbs) vs. Alexis Rocha (146.5 lbs)"]);
  const garcia = r.claims.find((c) => c.fighter === "Ryan Garcia")!;
  assert.deepEqual(garcia.event, { name: "Conor Benn vs Ryan Garcia", date: "2026-09-13", fighters: ["Conor Benn", "Ryan Garcia"] }, "the database's card date and spelling");
  assert.deepEqual(garcia.values, { officialLb: 145.5 });
  assert.equal(garcia.quote, "Ryan Garcia (145.5 lbs) vs. Conor Benn (146 lbs)");
  assert.equal(claimsFromPage(db, { ...page, html: html("Fight night weights: Garcia vs Benn") }).claims.length, 0, "fight-night weights are not the official weigh-in");
  assert.match(claimsFromPage(db, { ...page, html: "<html></html>" }).skipped ?? "", /no publication date/);
  assert.equal(claimsFromPage(db, { ...page, html: html("Garcia and Benn make 30-day pre-weigh-in") }).claims.length, 0, "a WBC check weight is not the weigh-in");
  assert.equal(publishedDate(`<script type="application/ld+json">{"datePublished":"2024-06-28T22:10:00-07:00"}</script>`), "2024-06-29", "UTC date");
});

test("weigh-in pages: a second surname or a one-letter spelling still finds the bout, and the right corner", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE events (id INTEGER PRIMARY KEY, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, event_id INT, red_id INT, blue_id INT, status TEXT);
    INSERT INTO boxers VALUES (1,'Omar Salcido'),(2,'Isaac Cruz'),(3,'Chordale Booker'),(4,'Sebastian Fundora'),(5,'Jermall Charlo'),(6,'Jermell Charlo'),(7,'Anthony Dirrell');
    INSERT INTO events VALUES (1,'2025-07-20'),(2,'2025-07-20');
    INSERT INTO bouts VALUES (1,1,2,1,NULL),(2,1,3,4,NULL),(3,2,5,7,NULL),(4,2,6,7,NULL);`);
  const html = `<html><head><meta property="og:title" content="Cruz and Salcido make weight"><meta property="article:published_time" content="2025-07-19T03:00:00+00:00"></head><body></body></html>`;
  const text = "Isaac Cruz (138.8 lbs) vs. Omar Salcido Gamez (139.4 lbs)\nSebastián Fundora (152.8 lbs) vs. Cordale Booker (152.6 lbs)\nJermal Charlo (160 lbs) vs. Anthony Dirrell (161 lbs)\nJermll Charlo (154 lbs) vs. Anthony Dirrell (154 lbs)";
  const r = claimsFromPage(db, { url: "https://example.com/cruz-salcido-make-weight/", html, text, site: "Example", accessedAt: "2026-12-17" });
  const lb = Object.fromEntries(r.claims.map((c) => [c.fighter, c.values.officialLb]));
  assert.deepEqual(lb, { "Isaac Cruz": 138.8, "Omar Salcido": 139.4, "Sebastian Fundora": 152.8, "Chordale Booker": 152.6, "Jermall Charlo": 160, "Anthony Dirrell": 161 },
    "a second surname and a one-letter spelling match, each weight on its own boxer (Jermal is one letter from Jermall, two from Jermell)");
  assert.match(r.claims.find((c) => c.fighter === "Omar Salcido")!.note ?? "", /spells the name "Omar Salcido Gamez"/);
  assert.deepEqual(r.unmatched, ["Jermll Charlo (154 lbs) vs. Anthony Dirrell (154 lbs)"], "one letter from both Charlo brothers: no guess");
});

test("sitemaps and weigh-in addresses", () => {
  const idx = parseSitemap(`<?xml version="1.0"?><sitemapindex><sitemap><loc>https://x.com/post-sitemap.xml</loc><lastmod>2026-01-01</lastmod></sitemap></sitemapindex>`);
  assert.equal(idx.index, true);
  assert.deepEqual(idx.entries, [{ loc: "https://x.com/post-sitemap.xml", lastmod: "2026-01-01" }]);
  assert.deepEqual(parseSitemap(`<urlset><url><loc><![CDATA[https://x.com/a?b=1&amp;c=2]]></loc></url></urlset>`).entries, [{ loc: "https://x.com/a?b=1&c=2" }]);
  for (const p of ["/photos-garcia-and-benn-make-weight-for-147-pound-title/", "/boxing-news/dazn-weights-estrada-vs-rodriguez/279897", "/weigh-in-results-x", "/news/ryan-garcia-lighter-than-mario-barrios-for-welterweight-title-fight-wyK47d2RAIG95sm3QkMBE", "/zayas-vs-boots-official-for-unified-154-pound-championship/"]) assert.ok(WEIGH_IN_URL.test(p), p);
  for (const p of ["/canelo-talks-weight-classes/", "/news/benn-wins/"]) assert.ok(!WEIGH_IN_URL.test(p), p);
  for (const p of ["/ufc-298-volkanovski-vs-topuria-weigh-in-video/", "/luis-palomino-vs-austin-trout-on-weight-for-165-pound-title-at-bkfc-57-hollywood/"]) assert.ok(NOT_BOXING_URL.test(p), p);
  assert.ok(!NOT_BOXING_URL.test("/photos-garcia-and-benn-make-weight-for-147-pound-title/"));
});

test("robots override: only for the owner's sites, logged once, and a refusal still ends it", async () => {
  const robots = { body: "User-agent: *\nDisallow: /\n", type: "text/plain" };
  const page = { body: "<p>Ryan Garcia (145.5 lbs) vs. Conor Benn (146 lbs)</p>" };
  const plain = web({ "https://a.com/robots.txt": robots, "https://a.com/x": page });
  assert.equal((await new PoliteFetcher(plain.opts).get("https://a.com/x")).ok, false, "robots.txt is obeyed by default");

  const seen: string[] = [];
  const over = web({ "https://a.com/robots.txt": robots, "https://a.com/x": page, "https://a.com/y": page });
  const f = new PoliteFetcher({ ...over.opts, robotsOverride: ["a.com"], onOverride: (h) => seen.push(h) });
  const r = await f.get("https://a.com/x");
  assert.ok(r.ok && r.robotsOverridden);
  assert.ok((await f.get("https://a.com/y")).ok);
  assert.deepEqual(seen, ["a.com"], "logged once per site per run");

  const shut = web({ "https://b.com/robots.txt": robots, "https://b.com/x": { status: 403, body: "no" }, "https://b.com/y": page });
  const g = new PoliteFetcher({ ...shut.opts, robotsOverride: ["b.com"] });
  assert.equal((await g.get("https://b.com/x")).ok, false);
  const again = await g.get("https://b.com/y");
  assert.ok(!again.ok && again.reason === "blocked" && /earlier request/.test(again.detail));
  assert.ok(!shut.log.includes("https://b.com/y"), "after a refusal the site is not asked again this run");

  const never = new PoliteFetcher({ ...web({}).opts, robotsOverride: ["boxrec.com"] });
  assert.equal((await never.get("https://boxrec.com/en/box-pro/1")).ok, false, "the never-fetch list wins over an override");
  assert.ok(overrideProblems([{ host: "boxrec.com", approvedOn: "2026-12-14", by: "owner", why: "x" }])[0].includes("never-fetch"));
  assert.deepEqual(overrideProblems([{ host: "ringtv.com", approvedOn: "2026-12-14", by: "owner", why: "card results" }]), []);
});

test("raw mode reads sitemaps (XML) and fills the text cache the checker reads", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scrape-"));
  const w = web({ "https://c.com/robots.txt": { body: "", type: "text/plain" }, "https://c.com/s.xml": { body: "<urlset><url><loc>https://c.com/a</loc></url></urlset>", type: "application/xml" }, "https://c.com/a": { body: "<p>Hello</p>" } });
  const f = new PoliteFetcher({ ...w.opts, cacheDir: dir });
  assert.equal((await f.get("https://c.com/s.xml")).ok, false, "XML only when asked for raw");
  const sm = await f.get("https://c.com/s.xml", { raw: true });
  assert.ok(sm.ok && sm.raw?.includes("<loc>"));
  const a = await f.get("https://c.com/a", { raw: true });
  assert.ok(a.ok && a.raw === "<p>Hello</p>" && a.text === "Hello");
  const n = w.log.length;
  const again = await new PoliteFetcher({ ...w.opts, cacheDir: dir }).get("https://c.com/a");
  assert.ok(again.ok && again.fromCache && again.text === "Hello" && w.log.length === n, "the checker's later visit comes from the cache");
  fs.rmSync(dir, { recursive: true });
});

test("two fetchers sharing a cache keep the gap to a site between them", async () => {
  // a made-up clock: sleeps wait on it rather than on real time, so a slow or busy machine cannot shorten a gap;
  // the gap is longer than the 250 ms a waiting fetcher polls the lock at, so a short gap cannot hide behind the polling
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scrape-gap-"));
  let clock = 1_000_000;
  const timers: { due: number; seq: number; done: () => void }[] = [];
  let seq = 0, pumping = false;
  const pump = () => {
    if (pumping) return;
    pumping = true;
    setImmediate(() => {
      pumping = false;
      timers.sort((x, y) => x.due - y.due || x.seq - y.seq);
      const t = timers.shift();
      if (!t) return;
      clock = Math.max(clock, t.due);
      t.done();
      if (timers.length) pump();
    });
  };
  const sleep = (ms: number) => new Promise<void>((done) => { timers.push({ due: clock + ms, seq: seq++, done }); pump(); });
  const times: number[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    if (!String(input).endsWith("robots.txt")) times.push(clock);
    return new Response(String(input).endsWith("robots.txt") ? "" : "<p>x</p>", { headers: { "content-type": String(input).endsWith("robots.txt") ? "text/plain" : "text/html" } });
  }) as typeof fetch;
  const mk = () => new PoliteFetcher({ contact: "research@example.org", fetchImpl, cacheDir: dir, delayMs: 1000, sharedGap: true, sleep, now: () => clock });
  const a = mk(), b = mk();
  const got = await Promise.all([a.get("https://d.com/1"), b.get("https://d.com/2"), a.get("https://d.com/3"), b.get("https://d.com/4")]);
  assert.ok(got.every((g) => g.ok && !g.fromCache), "all four pages fetched from the site");
  assert.equal(times.length, 4);
  times.sort((x, y) => x - y);
  for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 1000, `gap ${times[i] - times[i - 1]} ms`);
  // the stamp the two share is in the fetchers' own clock, not real time
  assert.ok(Math.abs(Number(fs.readFileSync(path.join(dir, "hosts", "d.com.last"), "utf8")) - clock) < 1000);
  fs.rmSync(dir, { recursive: true });
});

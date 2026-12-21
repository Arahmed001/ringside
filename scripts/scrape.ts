/**
 * Scrapers that turn whole pages of boxing sites into research claims. They write claims only: nothing reaches the database until
 * `npm run research -- check` has confirmed every quote on the live page and a second site agrees (docs/research.md, docs/scraping.md).
 *
 *   npm run scrape -- weigh-ins [--site fightmag,thering,boxing247,boxingnews,wbc,badlefthook,matchroom,queensberry,toprank,goldenboy,boxingnews24,boxinginsider] [--since 2015-01-01] [--limit 200] [--database ~/ringside-real/real.db]
 *       walks each site's sitemaps for weigh-in articles and writes data/research/inbox/scraped-weigh-ins-<site>.jsonl
 *   npm run scrape -- purses [same options]   purse stories -> data/research/inbox/scraped-purses-<site>.jsonl (prose, US dollars, nothing hedged)
 *   --cards    (weigh-ins) instead, pages that name both boxers of a bout whose weights are not yet verified, from another site, dated within three
 *              days of it (lib/scrape/card-pages.ts); written to scraped-weigh-ins-cards-<site>.jsonl, keeping what earlier runs found
 *   --reread   read every page again from the cache, however old (after a change to a reader); only pages never fetched are asked for
 *       (lines whose two boxers are not on a card in the database go to data/research/scrape-reports/, for a person to look at)
 *
 * The fetcher is the research fetcher: it says who it is (RESEARCH_CONTACT), waits between requests (RESEARCH_DELAY_MS, 3 s by default), obeys
 * robots.txt except on sites the owner listed in data/research/robots-overrides.json, and stops asking a site anything after its first refusal.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PoliteFetcher } from "../lib/research/fetcher";
import { loadOverrides, overrideLogger } from "../lib/research/robots-overrides";
import { loadEnv } from "../lib/i18n/translate";
import { parseSitemap } from "../lib/scrape/sitemap";
import { claimsFromPage } from "../lib/scrape/weighins";
import { NOT_BOXING_URL, PURSE_URL, SITES, WEIGH_IN_URL } from "../lib/scrape/sites";
import { cardDateOf, directDownload, followRedirects, sheetLink } from "../lib/scrape/bout-sheets";
import { purseClaimsFromPage } from "../lib/scrape/purse-pages";
import { boutsWanting, cardPageBout, indexBouts } from "../lib/scrape/card-pages";
import type { ResearchFact } from "../lib/research/types";
import { inboxClaims, parseInbox } from "../lib/scrape/inbox";
import { MAX_POST_PAGES, POSTS_PER_PAGE, parsePosts, postsFrom, postsPageUrl } from "../lib/scrape/wp-posts";

const DIR = process.env.RESEARCH_DIR ?? path.join(process.cwd(), "data", "research");

const argv = process.argv.slice(2);
const flag = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };

interface Job { name: string; url: RegExp; extract: (db: DatabaseSync, page: { url: string; html: string; text: string; site: string; accessedAt: string; undated?: boolean; via?: string; cardDate?: string }) => { claims: ResearchFact[]; lines: number; unmatched: string[]; skipped?: string } }
const JOBS: Record<string, Job> = {
  "weigh-ins": { name: "weigh-ins", url: WEIGH_IN_URL, extract: claimsFromPage },
  purses: { name: "purses", url: PURSE_URL, extract: purseClaimsFromPage },
};

async function scrape(job: Job) {
  loadEnv();
  if (!process.env.RESEARCH_CONTACT) throw new Error("Set RESEARCH_CONTACT (an email address or website where site owners can reach you) in .env.local: it goes in the scraper's User-Agent.");
  const dbPath = (flag("database") ?? process.env.DATABASE_PATH ?? "").replace(/^~(?=\/)/, os.homedir());
  if (!dbPath || !fs.existsSync(dbPath)) throw new Error("Give the database whose cards the weights are matched to: --database ~/ringside-real/real.db (or DATABASE_PATH).");
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const sites = (flag("site") ?? Object.keys(SITES).join(",")).split(",").map((s) => s.trim()).filter(Boolean);
  for (const s of sites) if (!SITES[s]) throw new Error(`unknown site ${s}: one of ${Object.keys(SITES).join(", ")}`);
  const since = flag("since") ?? "2000-01-01", limit = Number(flag("limit") ?? Infinity);
  // a run that reads only some pages keeps the claims of the pages it did not read (lib/scrape/inbox.ts)
  const cards = job.name === "weigh-ins" && argv.includes("--cards");
  const partial = cards || flag("since") !== undefined || flag("limit") !== undefined;
  const wanted = cards ? indexBouts(boutsWanting(fs.readFileSync(path.join(DIR, "checked.jsonl"), "utf8"))) : null;
  const pick = (loc: string, lastmod: string | undefined) => wanted ? !NOT_BOXING_URL.test(new URL(loc).pathname) && !!cardPageBout(loc, lastmod, wanted)
    : job.url.test(new URL(loc).pathname) && !NOT_BOXING_URL.test(new URL(loc).pathname) && (!lastmod || lastmod.slice(0, 10) >= since);
  const run = `scrape ${job.name} ${new Date().toISOString()}`;
  const f = new PoliteFetcher({
    contact: process.env.RESEARCH_CONTACT, cacheDir: path.join(DIR, "cache"), delayMs: Number(process.env.RESEARCH_DELAY_MS ?? 3000),
    // --reread: pages already in the cache are read again whatever their age (after a change to a reader), and only pages never fetched are asked for
    ...(argv.includes("--reread") ? { cacheTtlMs: Number.POSITIVE_INFINITY } : {}),
    extraBlocked: (process.env.RESEARCH_BLOCKLIST ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    robotsOverride: loadOverrides(DIR).map((o) => o.host), onOverride: overrideLogger(DIR, run),
  });
  const today = new Date().toISOString().slice(0, 10);
  fs.mkdirSync(path.join(DIR, "scrape-reports"), { recursive: true });
  // round 231: where each post's bout-sheet link leads, kept so a re-read does not go through the click counter again
  const sheetsFile = path.join(DIR, "bout-sheets.json");
  const sheets: Record<string, string> = fs.existsSync(sheetsFile) ? JSON.parse(fs.readFileSync(sheetsFile, "utf8")) : {};
  const sheetFor = async (post: string, html: string): Promise<string | null> => {
    if (sheets[post]) return sheets[post];
    const link = sheetLink(html);
    if (!link) return null;
    const to = await followRedirects(link, process.env.RESEARCH_CONTACT ?? "");
    if (!to) return null;
    sheets[post] = directDownload(to);
    fs.writeFileSync(sheetsFile, JSON.stringify(sheets, null, 1) + "\n");
    return sheets[post];
  };

  for (const key of sites) {
    const site = SITES[key];
    console.log(`\n${site.name}: reading the sitemaps`);
    const idx = await f.get(site.index, { raw: true });
    if (!idx.ok) { console.log(`  stopped: ${idx.reason}: ${idx.detail}`); continue; }
    const articleMaps = site.flat ? [{ loc: site.index, lastmod: undefined as string | undefined }] : parseSitemap(idx.raw ?? "").entries.filter((e) => site.child.test(e.loc));
    const children = articleMaps.filter((e) => !e.lastmod || e.lastmod.slice(0, 10) >= since);
    const pages: string[] = [];
    let refused = "";
    for (const c of children) {
      const sm = await f.get(c.loc, { raw: true });
      if (!sm.ok) { if (sm.reason === "blocked") { refused = sm.detail; break; } console.log(`  ${c.loc}: ${sm.reason}: ${sm.detail}`); continue; }
      for (const e of parseSitemap(sm.raw ?? "").entries) if (pick(e.loc, e.lastmod)) pages.push(e.loc);
    }
    // what the site published after its sitemaps were last updated, from its own list of posts (lib/scrape/wp-posts.ts)
    let listed = 0;
    if (site.posts && !refused) {
      const from = postsFrom(since, articleMaps.map((e) => e.lastmod));
      for (let n = 1; n <= MAX_POST_PAGES; n++) {
        const pg = await f.get(postsPageUrl(site.posts, from, n), { raw: true, maxAgeMs: 6 * 3600_000 });
        if (!pg.ok) { if (pg.reason === "blocked") refused = pg.detail; else if (n === 1) console.log(`  the list of posts: ${pg.reason}: ${pg.detail}`); break; }
        const posts = parsePosts(pg.raw ?? "");
        listed += posts.length;
        for (const p of posts) if (wanted ? pick(p.link, p.date) : job.url.test(new URL(p.link).pathname) && !NOT_BOXING_URL.test(new URL(p.link).pathname) && p.date.slice(0, 10) >= since) pages.push(p.link);
        if (posts.length < POSTS_PER_PAGE) break;
      }
      console.log(`  the list of posts after ${from}: ${listed} posts`);
    }
    if (refused) { console.log(`  stopped: ${refused}`); continue; }
    // round 229: --cards picks pages by what is still unverified, which changes; the pages its file already holds are always read again, so a later reader
    // fix reaches their claims too
    if (cards) { const file = path.join(DIR, "inbox", `scraped-${job.name}-cards-${key}.jsonl`); if (fs.existsSync(file)) for (const c of parseInbox(fs.readFileSync(file, "utf8"))) if (c.sourceUrl) pages.push(c.sourceUrl); }
    const todo = [...new Set(pages)].slice(0, limit);
    console.log(`  ${children.length} sitemaps, ${todo.length} ${job.name} articles to read`);

    const claims: ResearchFact[] = [], unmatched: string[] = [], skipped: string[] = [];
    let read = 0, withLines = 0, failed = 0;
    const readUrls = new Set<string>();
    for (const url of todo) {
      const r = await f.get(url, { raw: true });
      if (!r.ok) {
        failed++;
        if (r.reason === "blocked") { console.log(`  stopped after ${read} pages: ${r.detail}`); break; }
        continue;
      }
      read++; readUrls.add(url);
      // round 231: a site whose weigh-ins are in a linked PDF bout sheet (Golden Boy): the sheet is read, the post gives the title and the date
      let page = { url, html: r.raw ?? "", text: r.text, site: site.name, accessedAt: today, undated: site.undated, via: undefined as string | undefined, cardDate: undefined as string | undefined };
      if (site.sheets && job.name === "weigh-ins") {
        const sheet = await sheetFor(url, r.raw ?? "");
        if (!sheet) { skipped.push(`${url}\tno bout sheet linked`); continue; }
        const s = await f.get(sheet);
        if (!s.ok) { failed++; skipped.push(`${url}\tthe bout sheet ${sheet} was not read: ${s.detail ?? s.reason}`); continue; }
        page = { ...page, url: sheet, text: s.text, via: url, cardDate: cardDateOf(r.text) ?? undefined };
      }
      const res = job.extract(db, page);
      if (res.skipped) skipped.push(`${url}\t${res.skipped}`);
      if (res.lines) withLines++;
      claims.push(...res.claims);
      unmatched.push(...res.unmatched.map((l) => `${url}\t${l}`));
      if (read % 50 === 0) console.log(`  ${read}/${todo.length} pages, ${claims.length} claims so far`);
    }
    const out = path.join(DIR, "inbox", `scraped-${job.name}${cards ? "-cards" : ""}-${key}.jsonl`);
    const earlier = partial && fs.existsSync(out) ? parseInbox(fs.readFileSync(out, "utf8")) : [];
    const kept = inboxClaims(earlier, readUrls, claims, partial);
    fs.writeFileSync(out, kept.map((c) => JSON.stringify(c)).join("\n") + (kept.length ? "\n" : ""));
    fs.writeFileSync(path.join(DIR, "scrape-reports", `${job.name}${cards ? "-cards" : ""}-${key}-unmatched.tsv`), unmatched.join("\n") + "\n");
    fs.writeFileSync(path.join(DIR, "scrape-reports", `${job.name}${cards ? "-cards" : ""}-${key}-skipped.tsv`), skipped.join("\n") + "\n");
    const bouts = new Set(claims.map((c) => `${c.event!.date}|${c.event!.fighters.join("+")}`)).size;
    console.log(`  ${read} pages read (${failed} not fetched), ${withLines} with lines read, ${skipped.length} skipped (${job.name === "weigh-ins" ? "not the official weigh-in, or undated" : "undated"})`);
    console.log(`  ${claims.length} claims for ${bouts} bouts -> ${path.relative(process.cwd(), out)}${partial ? ` (${kept.length} in the file with the ${kept.length - claims.length} kept from pages not read this time)` : ""}; ${unmatched.length} lines with no matching bout in the database`);
  }
}

const job = JOBS[argv[0] ?? ""];
if (job) scrape(job).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
else { console.error("usage: npm run scrape -- weigh-ins|purses [--site fightmag,thering,boxing247,boxingnews,wbc,badlefthook,matchroom,queensberry,toprank,goldenboy,boxingnews24,boxinginsider] [--since YYYY-MM-DD] [--limit N] [--database PATH]"); process.exit(1); }

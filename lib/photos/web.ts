import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { readHeld, sameName } from "../watch/fights";
import { kanaToRomaji, romaKey } from "../names/roma";
import { heldBoxer, nameIndex } from "../watch/fixtures";
import { readNewsImage, shrink } from "../news/images";
import { NEWS_SOURCES } from "../news/sources";
import type { ApplyOutcome, Change, WatchContext, WatchResult, WatchSource } from "../watch/types";

/**
 * Round 239 (the owner, 2026-12-22: "images still not showing for as many fighters as possible, we agreed to grab images from internet, social media etc";
 * chose promoter photos, news pictures and more Commons). Pictures of fighters who have none, from:
 *  - the promoters' own fighter pages (Top Rank, Queensberry, Golden Boy), each picture labelled with the fighter's name by the page itself;
 *  - the pictures of news stories the news job already saved, when the headline names one fighter we hold and no fight ("vs").
 * These are not licensed: the pictures belong to the promoters, the outlets and their photographers, and are shown by the owner's choice with a credit and a
 * link to where they were found (as the outlets' pictures on the news page, round 196). Instagram, Facebook and X are not read: they refuse every crawler and
 * keep profiles behind sign-in. Every picture is a proposal an administrator approves seeing it (`photo_found`); a fighter with a photo is never changed.
 * The picture is saved here, shrunk (480 px, WebP), so a visitor's browser asks no one else for it.
 */
export const WEB_PHOTOS_SOURCE_ID = "web:photos";
export const PHOTO_ROUTE = "/api/fighter-photo/";
export const PHOTO_FILE = /^[a-f0-9]{16}\.webp$/;
export const MAX_DOWNLOADS = 400;
export const photosDir = () => path.join(path.dirname(process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "ringside.db")), "fighter-photos");

export interface Found { name: string; imageUrl: string | null; newsId?: number; pageUrl: string; credit: string; /** round 246: "body", a sanctioning body's own page */ kind: "promoter" | "news" | "body" | "commons"; headline?: string; /** round 274: a Commons file's licence, for the credit */ license?: string; licenseUrl?: string | null }

const decode = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;|&#x27;|&rsquo;|&#8217;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;|&#160;/g, " ").replace(/\s+/g, " ").trim();
const abs = (u: string, base: string) => { try { return new URL(u.startsWith("//") ? `https:${u}` : u, base).toString(); } catch { return null; } };
const titleCase = (slug: string) => slug.split("-").filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");

/**
 * Round 275 (the owner's option 2): Most Valuable Promotions' athletes page, a card per fighter (`athlete-card`, `data-name`) with the picture labelled with
 * their name. A card whose picture is labelled with somebody else's name is skipped, as on Queensberry's page (round 273).
 */
export function parseMvp(html: string): Found[] {
  const out: Found[] = [];
  for (const m of html.matchAll(/<div[^>]*\bathlete-card\b[^>]*\bdata-name="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const page = m[2].match(/<a href="(https:\/\/www\.mostvaluablepromotions\.com\/athlete\/[a-z0-9-]+\/)"/)?.[1];
    const img = m[2].match(/<img\b[^>]*\bsrc="([^"]+)"[^>]*\balt="([^"]*)"/);
    if (!page || !img || !/\/wp-content\/uploads\//.test(img[1])) continue;
    const name = decode(img[2]) || titleCase(decode(m[1]).replace(/\s+/g, "-"));
    const card = titleCase(decode(m[1]).replace(/\s+/g, "-"));
    if (!nameReadAgrees(name, card) && !sameName(name, card)) continue;
    out.push({ name, imageUrl: abs(img[1], page), pageUrl: page, credit: "Most Valuable Promotions", kind: "promoter" });
  }
  return out;
}

/** Round 275: No Limit's fighters page (Sydney), each picture's alt text "Profile image of <name>", the picture itself on Sanity's image server. */
export function parseNoLimit(html: string, base = "https://nolimitboxing.com.au/fighters"): Found[] {
  const out: Found[] = [];
  for (const m of html.matchAll(/<a\b[^>]*href="\/fighters\/([a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const img = m[2].match(/<img\b[^>]*\balt="Profile image of ([^"]+)"[^>]*\bsrcSet="\/_next\/image\?url=([^&"]+)/);
    if (!img) continue;
    let src: string;
    try { src = decodeURIComponent(img[2]); } catch { continue; }
    if (!/^https:\/\/cdn\.sanity\.io\//.test(src)) continue;
    const name = decode(img[1]), linked = titleCase(m[1]);
    if (!nameReadAgrees(name, linked) && !sameName(name, linked)) continue;
    out.push({ name, imageUrl: src, pageUrl: new URL(`/fighters/${m[1]}`, base).toString(), credit: "No Limit Boxing", kind: "promoter" });
  }
  return out;
}

/** Top Rank: the fighter pages its sitemap lists; on each, the picture whose alt text is the fighter's name. */
export const topRankPages = (sitemap: string): string[] => [...new Set([...sitemap.matchAll(/<loc>(https:\/\/www\.toprank\.com\/fighters\/[a-z0-9-]+)<\/loc>/g)].map((m) => m[1]))];
export function parseTopRankFighter(html: string, pageUrl: string): Found | null {
  for (const m of html.matchAll(/<img\b[^>]*>/g)) {
    const alt = m[0].match(/\balt="([^"]+)"/)?.[1];
    const src = m[0].match(/\bsrcset="([^" ]+)/)?.[1] ?? m[0].match(/\bsrc="([^"]+)"/)?.[1];
    if (!alt || !src || /background|profile picture of|logo/i.test(alt) || !/api\.toprank\.com\/storage\/uploads\//.test(src)) continue;
    return { name: decode(alt), imageUrl: abs(src, pageUrl), pageUrl, credit: "Top Rank", kind: "promoter" };
  }
  return null;
}

/**
 * Queensberry: the boxers page, a card per fighter linking to /pages/<name>, with the picture. Round 273: the card's shown name must agree with its link; the
 * page has had cards linking to one fighter while showing another's name and picture (/pages/henry-turner titled "SAM NOAKES" with Sam Noakes' picture, one
 * of two /pages/lawrence-okolie cards titled "Jared Anderson"), which put the wrong pictures on Henry Turner and Lawrence Okolie. Such a card is skipped.
 */
export function parseQueensberry(html: string, pageUrl = "https://www.queensberry.co.uk/pages/boxers"): Found[] {
  const out: Found[] = [];
  for (const m of html.matchAll(/<a href="\/pages\/([a-z0-9-]+)"[^>]*fighter-card-links[^>]*>([\s\S]*?)<\/a>/g)) {
    const src = m[2].match(/<img[^>]*\bsrc="([^"]+)"/)?.[1], url = src ? abs(src, pageUrl) : null;
    if (!url) continue;
    const linked = titleCase(m[1].replace(/-\d+$/, ""));
    const shown = decode(m[2].match(/fighter-button-title-wrapper[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "");
    // a card with no shown name keeps the link's (as before round 273); one naming somebody else is not this fighter's
    if (shown && !nameReadAgrees(shown, linked) && !sameName(shown, linked) && !sameSurnameInitial(shown, linked)) continue;
    out.push({ name: linked, imageUrl: url, pageUrl: `https://www.queensberry.co.uk/pages/${m[1]}`, credit: "Queensberry Promotions", kind: "promoter" });
  }
  return out;
}

/** Golden Boy: the fighters page, an item per fighter: the picture, then the link and the name. */
export function parseGoldenBoy(html: string): Found[] {
  const out: Found[] = [];
  for (const m of html.matchAll(/<img src="([^"]+)" class="fighter-image">\s*<a href="(https:\/\/www\.goldenboy\.com\/fighter-profile\/[a-z0-9-]+\/?)">[\s\S]*?<h5 class="fighter-name">([\s\S]*?)<\/h5>/g))
    out.push({ name: decode(m[3]), imageUrl: m[1], pageUrl: m[2], credit: "Golden Boy Promotions", kind: "promoter" });
  return out;
}

/** Round 242: Salita, the boxers page: each picture's alt text is "<name>, Salita Promotions boxer"; the file is the one Next's image route is asked for. */
export function parseSalita(html: string): Found[] {
  const out: Found[] = [];
  for (const m of html.matchAll(/<img alt="([^"]+?), Salita Promotions boxer"[^>]*?srcSet="\/_next\/image\?url=([^&"]+)/g)) {
    const file = decodeURIComponent(m[2]);
    if (!/^\/media\/[\w/.-]+\.(?:webp|jpe?g|png)$/i.test(file)) continue;
    out.push({ name: decode(m[1]), imageUrl: `https://www.salitapromotions.com${file}`, pageUrl: "https://www.salitapromotions.com/boxers", credit: "Salita Promotions", kind: "promoter" });
  }
  return out;
}

/** Round 242: Matchroom, the all-boxers page: a card per boxer with its picture, the name (first and last name split by a line break) and the boxer's page. */
export function parseMatchroom(html: string): Found[] {
  const out: Found[] = [];
  for (const m of html.matchAll(/<div class="boxer-card" href="(https:\/\/www\.matchroomboxing\.com\/boxers\/[a-z0-9-]+\/)">\s*<div class="image">\s*<img[^>]*?src="([^"]+)"[\s\S]*?<h2[^>]*>([\s\S]*?)<\/h2>/g)) {
    const name = decode(m[3].replace(/<br\s*\/?>/g, " ").replace(/\s+/g, " ").trim());
    if (name) out.push({ name, imageUrl: m[2], pageUrl: m[1], credit: "Matchroom Boxing", kind: "promoter" });
  }
  return out;
}

/**
 * Round 242: Boxxer, its fighters as WordPress gives them (the fighters page draws the same list with a script): the title and the featured picture. The same
 * list holds videos and fight nights; a fighter is an entry filed under a weight class (`divisions`: the ids of the categories named "...weight").
 */
export const boxxerDivisions = (json: string): Set<number> =>
  new Set((JSON.parse(json) as { id: number; name: string }[]).filter((c) => /weight$/i.test(c.name)).map((c) => c.id));
export function parseBoxxer(json: string, divisions: Set<number>): Found[] {
  const rows = JSON.parse(json) as { title?: { rendered?: string }; link?: string; portfolio_category?: number[]; _embedded?: { "wp:featuredmedia"?: { source_url?: string; media_details?: { sizes?: Record<string, { source_url?: string }> } }[] } }[];
  const title = (t: string) => (t === t.toUpperCase() ? t.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : t);
  const out: Found[] = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!(r.portfolio_category ?? []).some((c) => divisions.has(c))) continue;
    const media = r._embedded?.["wp:featuredmedia"]?.[0];
    const img = media?.media_details?.sizes?.medium_large?.source_url ?? media?.media_details?.sizes?.large?.source_url ?? media?.source_url;
    const name = decode(r.title?.rendered ?? "").trim();
    if (name && img && r.link?.startsWith("https://www.boxxer.com/")) out.push({ name: title(name), imageUrl: img, pageUrl: r.link, credit: "BOXXER", kind: "promoter" });
  }
  return out;
}

/** The names of held boxers a headline holds, longest first (two to four capitalised words in a row). */
export function namesIn(headline: string): string[] {
  const words = headline.replace(/[’']s\b/g, "").split(/[\s,:;!?"“”()]+/).filter(Boolean);
  const out: string[] = [];
  for (let n = 4; n >= 2; n--) for (let i = 0; i + n <= words.length; i++) {
    const w = words.slice(i, i + n);
    if (w.every((x) => /^[\p{Lu}][\p{L}.'’-]*$/u.test(x) || /^(?:de|la|del|van|von|da|dos|Jr\.?)$/.test(x))) out.push(w.join(" "));
  }
  return out;
}

/**
 * Round 242: the words of a picture's file name ("/uploads/2026/10/Tyson-Fury_Press-02.jpg" -> tyson fury press), folded. Round 273: a code the site added
 * (a UUID, a hex hash, a size like 1200x1200 or any word with a digit in it) is dropped first, so "Royston_Bareny-Smith_9efe756a-ce74-..." no longer reads
 * "efe" as somebody's surname.
 */
const fileWords = (url: string | null): string[] => {
  const stem = decodeURIComponent((url ?? "").split("?")[0].split("/").pop() ?? "").replace(/\.[a-z0-9]+$/i, "")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, " ")
    // a surname in capitals run into the next word ("FOXWebProfile", Golden Boy's fight cards): split where the capitals end (McCann stays whole)
    .replace(/([A-Z]{2,})([A-Z][a-z])/g, "$1 $2");
  return stem.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^a-z0-9]+/).filter((x) => x && !/\d/.test(x));
};
const TWO = new Set(["vs", "v", "versus", "and", "with", "next", "face", "faceoff", "off", "meets", "against", "beats", "press", "presser", "conference", "crowd"]);
/** Round 273: "with" before one of these is one fighter holding something ("pagan-with-belt"), not two people. */
const HELD = new Set(["belt", "belts", "title", "titles", "trophy", "medal", "medals", "gloves"]);
const twoWords = (w: string[]) => w.filter((x, i) => TWO.has(x) && !(x === "with" && HELD.has(w[i + 1] ?? "")));
/**
 * Words a picture's file name often holds that are also somebody's surname, so they say nothing about whose picture it is (round 272, from lib/photos/review.ts;
 * round 273 adds the endings image tools leave, "-min" from a compressor, and the Spanish weight classes the WBC files pictures under, "mosca").
 */
export const FILE_WORDS = new Set(["boxing", "boxer", "boxers", "fight", "fighter", "fighters", "night", "day", "photo", "official", "press", "new", "main", "event", "card", "king", "young", "love", "white", "black", "gold", "golden", "rose", "may", "june", "march", "august", "head", "shot", "media", "team", "world", "title", "belt", "ring", "sport", "sports", "promo", "profile", "image", "picture", "web", "large", "small", "final", "edit", "copy", "png", "jpg", "jpeg", "webp", "scaled", "crop", "cropped",
  "min", "thumb", "thumbnail", "resized", "rev", "webprofile", "portrait", "headshot",
  "mosca", "minimosca", "supermosca", "gallo", "supergallo", "pluma", "superpluma", "ligero", "superligero", "welter", "superwelter", "medio", "supermedio", "semicompleto", "crucero", "completo", "pesado", "peso", "campeon", "campeona"]);
const nameParts = (name: string) => name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^a-z]+/).filter((x) => x.length > 1 && !/^(jr|sr|ii|iii|iv)$/.test(x));
/** Round 273: the picture's file name has the fighter's surname in it ("FOXWebProfile" does not; "fighter-profile-main-angel-acosta" does). */
export const fileNamesThem = (url: string | null, name: string): boolean => { const s = nameParts(name).at(-1); return !!s && fileWords(url).includes(s); };
/** The picture is this fighter's by its own name: their surname (or each word of a two-word surname) is in it, and no word saying two people or a crowd. */
export function pictureNames(url: string | null, name: string, otherSurnames: { has(s: string): boolean } = new Set<string>()): boolean {
  const w = fileWords(url);
  if (!w.length || twoWords(w).length) return false;
  const parts = nameParts(name);
  const surname = parts.at(-1);
  if (!surname || !w.includes(surname)) return false;
  // another fighter's surname in it ("benn-strickland.jpg", "mayweather-ortiz-hbo.jpg"): two people, or the other one
  return !w.some((x) => x.length > 2 && !parts.includes(x) && otherSurnames.has(x));
}

/**
 * Round 272 (option 3): what a listed picture's own file name says against it, for the owner's review (lib/photos/review.ts). Unlike `pictureNames`, a file name
 * that says nothing (a number, a hash) is not held against the picture: most promoters' pictures are named that way. Round 273: a word file names are made of
 * (FILE_WORDS) and the fighter's own nickname ("bomba" for Jonathan Gonzalez) are not taken for another fighter's surname. The nightly run uses the same check
 * (photoChanges): a picture with something against it waits for a look instead of going on by itself.
 */
export function pictureWarnings(url: string | null, name: string, otherSurnames: { has(s: string): boolean } = new Set<string>(), opts: { nickname?: string | null } = {}): string[] {
  const w = fileWords(url);
  const out: string[] = [];
  const two = twoWords(w);
  if (two.length) out.push(`the picture's file name says two people or a crowd (${two.join(", ")})`);
  const parts = nameParts(name), nick = new Set(nameParts(opts.nickname ?? ""));
  // a short form of their own name ("caro" for Caroline) is theirs too
  const own = (x: string) => parts.some((p) => p === x || p.startsWith(x));
  const others = [...new Set(w.filter((x) => x.length > 2 && !own(x) && !nick.has(x) && !FILE_WORDS.has(x) && !TWO.has(x) && otherSurnames.has(x)))];
  if (others.length) out.push(`the picture's file name has another fighter's surname (${others.join(", ")})`);
  return out;
}

/**
 * Round 273: the name a page gave is the fighter's, written more fully or more shortly ("Kevin Hayler Brown", "Edith Matthysse" for Edith Soledad Matthysse,
 * "Louie Odoherty" for Louie O'Doherty): one name's words are all in the other, sharing at least two, or the two are the same letters without spaces.
 */
export function nameReadAgrees(read: string, ours: string): boolean {
  const f = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/['’`.]/g, "").replace(/[^a-z]+/g, " ").trim();
  const a = f(read), b = f(ours);
  if (a === b || a.replace(/ /g, "") === b.replace(/ /g, "")) return true;
  const A = new Set(a.split(" ")), B = new Set(b.split(" "));
  const shared = [...A].filter((x) => B.has(x)).length;
  return shared >= 2 && (shared === A.size || shared === B.size);
}

/** Round 273: the same surname and the same first letter ("Jazza Dickens" on the card linking to /pages/james-dickens). */
export function sameSurnameInitial(a: string, b: string): boolean {
  const pa = nameParts(a), pb = nameParts(b);
  return pa.length > 1 && pb.length > 1 && pa.at(-1) === pb.at(-1) && pa[0][0] === pb[0][0];
}

/** The surnames of fighters who fought in the last four years (a picture named after one of them may be theirs), less the words file names are made of. */
export function recentSurnames(main: DatabaseSync, today: string): Set<string> {
  const since = `${Number(today.slice(0, 4)) - 4}${today.slice(4)}`;
  const names = main.prepare("SELECT b.name FROM boxers b WHERE EXISTS (SELECT 1 FROM bouts x JOIN events e ON e.id = x.event_id WHERE (x.red_id = b.id OR x.blue_id = b.id) AND e.date >= ?)").all(since) as { name: string }[];
  const out = new Set<string>();
  for (const { name } of names) { const w = nameParts(name).at(-1); if (w && w.length > 2 && !FILE_WORDS.has(w)) out.add(w); }
  return out;
}

/**
 * Round 273 (the owner's option 3): what is against a picture the nightly run found, before it goes on by itself: its file name (`pictureWarnings`), and a
 * fight card's page whose file name does not name the fighter (the card sets both corners side by side). A picture with any of these waits in the approval
 * queue, with them shown, instead of going on by itself.
 */
export function pictureDoubts(f: Pick<Found, "imageUrl" | "pageUrl">, name: string, surnames: { has(s: string): boolean }, nickname: string | null = null): string[] {
  const out = pictureWarnings(f.imageUrl, name, surnames, { nickname });
  if (/goldenboy\.com\/the-event\//.test(f.pageUrl) && !fileNamesThem(f.imageUrl, name)) out.push("from a fight card's page, and the file name does not name them");
  return out;
}

/** The news stories with a saved picture whose headline names exactly one held boxer and no fight between two. */
export function newsCandidates(main: DatabaseSync, held = readHeld(main), today = new Date().toISOString().slice(0, 10), hasImage: (id: number) => boolean = (id) => !!readNewsImage(id)): Found[] {
  const idx = nameIndex(held);
  const rows = main.prepare(`SELECT i.id, i.title, i.url, i.source, m.image_url img FROM news_items i JOIN news_images m ON m.source = i.source AND m.guid = i.guid ORDER BY i.published DESC`).all() as { id: number; title: string; url: string; source: string; img: string | null }[];
  const outlet = new Map(NEWS_SOURCES.map((x) => [x.id, x.name]));
  const out: Found[] = [];
  for (const r of rows) {
    if (/\bvs?\.?\s|\bversus\b|\brematch\b|\btrilogy\b/i.test(r.title) || !hasImage(r.id)) continue;
    const hits = new Map<number, string>();
    for (const n of namesIn(r.title)) { const b = heldBoxer(held, n, today, idx); if (b && ![...hits.values()].some((x) => x.includes(n))) hits.set(b.id, n); }
    // any other boxer we hold named in full, of any era (Amir Khan in "Amir Khan Rules Out December Manny Pacquiao Fight"), and the picture may be theirs
    const anyEra = new Set<number>();
    for (const n of namesIn(r.title)) for (const b of idx.get(n.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(" ").at(-1) ?? "") ?? []) if ([b.name, ...b.aliases].some((x) => sameName(x, n))) anyEra.add(b.id);
    if (hits.size !== 1 || anyEra.size > 1) continue;
    const [[, name]] = [...hits];
    // round 242 (option 7): the picture's own file name must name this fighter and no one else ("tyson-fury-next-to-anthony-joshua.jpg", "usyk-vs-wilder.jpg" and
    // "MANC-KHANvBROOK.jpg" are not one fighter's picture); the one news picture looked at before showed someone else entirely
    if (!pictureNames(r.img, name, idx)) continue;
    out.push({ name, imageUrl: null, newsId: r.id, pageUrl: r.url, credit: outlet.get(r.source) ?? r.source, kind: "news", headline: r.title });
  }
  return out;
}

export const userAgent = () => `RingsidePhotos/0.1 (+${process.env.RESEARCH_CONTACT || "https://ringsidedb.app"})`;
async function fetchBytes(url: string, accept = "text/html"): Promise<Buffer> {
  const r = await fetch(url, { headers: { "user-agent": userAgent(), accept }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  const b = Buffer.from(await r.arrayBuffer());
  await new Promise((res) => setTimeout(res, 1000));
  return b;
}

export interface PhotoDeps { /** round 274: tonight's Commons category pictures (lib/photos/commons.ts); tests give their own */ commons?: (main: DatabaseSync) => Promise<{ found: Found[]; asked: number; skipped?: string }>; fetchText?: (url: string) => Promise<string>; fetchImage?: (url: string) => Promise<Buffer>; dir?: string; today?: string; hasNewsImage?: (id: number) => boolean; readNews?: (id: number) => Buffer | null }

/** Round 246: a name the page writes in capitals ("JAI OPETAIA") in the usual case ("Jai Opetaia"); one already mixed is kept. */
const fromCaps = (t: string) => (t === t.toUpperCase() ? t.toLowerCase().replace(/(^|[\s'.-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : t);

/**
 * Round 246 (the owner's option 5, 2026-12-23): the sanctioning bodies' own pictures of the fighters they rate, each labelled with the fighter's name by the
 * page (robots.txt allows these paths; read with the honest User-Agent). The IBF has only a placeholder glove for every champion, so it is not read.
 * WBA: the ranking page links a profile per rated fighter (`wba-boxer-profile/?id=`), and each profile's picture carries the name as its alt text.
 */
export const wbaProfiles = (html: string): string[] => [...new Set([...html.matchAll(/https?:\/\/(?:www\.)?wbaboxing\.com\/wba-boxer-profile\/\?id=(\d+)/g)].map((m) => `https://www.wbaboxing.com/wba-boxer-profile/?id=${m[1]}`))];
export function parseWbaProfile(html: string, pageUrl: string): Found | null {
  for (const m of html.matchAll(/<img\b[^>]*>/g)) {
    const src = m[0].match(/\bsrc="(https:\/\/(?:www\.)?wbaboxing\.com\/photos\/boxers\/[\w.-]+\.(?:jpe?g|png|webp))"/i)?.[1], alt = m[0].match(/\balt="([^"]+)"/)?.[1];
    if (!src || !alt || !/center-block/.test(m[0]) || /default|no-?(?:photo|image)|avatar|silhouette/i.test(src)) continue;
    return { name: fromCaps(decode(alt)), imageUrl: src, pageUrl, credit: "World Boxing Association", kind: "body" };
  }
  return null;
}
/**
 * Round 247 (option 4): the WBA's champions pages, the world women's and each region's (Africa, Asia, Europe, Fedelatin, NABA...): a row per champion whose
 * picture carries the name as its alt text; the "no-image" placeholder is skipped. Read from the rows themselves, so no profile page is asked for.
 */
export const WBA_REGIONS = ["world_female", "africa", "asia", "continental_americas", "europe", "fedelatin", "naba", "oceania", "ibero_mediterranean"];
export const wbaChampionsUrl = (org: string) => `https://www.wbaboxing.com/current-wba-champions?org=${org}`;
export function parseWbaChampionRows(html: string, pageUrl: string): Found[] {
  const out: Found[] = [];
  for (const m of html.matchAll(/<img src="(https:\/\/(?:www\.)?wbaboxing\.com\/photos\/boxers\/[\w.-]+\.(?:jpe?g|png|webp))" alt="([^"]+)" class="img-circle"/gi)) {
    if (/no-?image|default|avatar/i.test(m[1])) continue;
    const name = fromCaps(decode(m[2]));
    if (name && !out.some((f) => f.name === name)) out.push({ name, imageUrl: m[1], pageUrl, credit: "World Boxing Association", kind: "body" });
  }
  return out;
}

/** WBC: the champions its home page links (`/boxeador/<slug>/`, `/boxeadora/<slug>/`); each profile's hero picture carries the name as its alt text. */
export const wbcProfiles = (html: string): string[] => [...new Set([...html.matchAll(/https:\/\/(?:www\.)?wbcboxing\.com\/(boxeadora?)\/([a-z0-9-]+)\//g)].map((m) => `https://wbcboxing.com/${m[1]}/${m[2]}/`))];
export function parseWbcProfile(html: string, pageUrl: string): Found | null {
  const m = html.match(/<img\b[^>]*class="boxer-hero__foto"[^>]*>/);
  const src = m?.[0].match(/\bsrc="(https:\/\/(?:www\.)?wbcboxing\.com\/wp-content\/uploads\/[^"]+\.(?:jpe?g|png|webp))"/i)?.[1], alt = m?.[0].match(/\balt="([^"]+)"/)?.[1];
  return src && alt ? { name: decode(alt), imageUrl: src, pageUrl, credit: "World Boxing Council", kind: "body" } : null;
}
/**
 * WBO: the champions pages, a card per champion with the picture and the name in its title (the alt text is not always the name: "Dmitrii Bivol Lt. Heavyweight
 * Champion"); a vacant title's placeholder is skipped. The files are named by slot ("WBO-Champ-Male-32.png"), so the picture is fetched again each run.
 */
export function parseWbo(html: string, pageUrl: string): Found[] {
  const out: Found[] = [];
  const cards = html.split(/<div class="champion-image/).slice(1);
  for (const c of cards) {
    const src = c.match(/<img\b[^>]*\bsrc="(https:\/\/(?:www\.)?wboboxing\.com\/wp-content\/uploads\/[^"]+\.(?:jpe?g|png|webp))"/i)?.[1];
    const first = c.match(/<span class='first-name'>([^<]*)<\/span>/)?.[1], last = c.match(/<span class='last-name[^']*'>([^<]*)<\/span>/)?.[1];
    const name = decode(`${first ?? ""} ${last ?? ""}`);
    if (!src || /vacant/i.test(src) || !first || !last || /vacant/i.test(name)) continue;
    out.push({ name: fromCaps(name), imageUrl: src, pageUrl, credit: "World Boxing Organization", kind: "body" });
  }
  return out;
}

/** Round 246: the sanctioning bodies' pictures (option 5), each body on its own (one that fails leaves the others). */
export async function readBodies(log: (m: string) => void, get: (url: string) => Promise<string>): Promise<{ found: Found[]; failed: string[] }> {
  const found: Found[] = [], failed: string[] = [];
  const one = async (label: string, f: () => Promise<Found[]>) => { try { const x = await f(); if (!x.length) throw new Error("no fighters read (the page may have changed shape)"); found.push(...x); log(`${label}: ${x.length} fighters with a picture`); } catch (e) { failed.push(`${label}: ${(e as Error).message}`); log(`${label}: ${(e as Error).message}`); } };
  await one("WBA", async () => {
    const out: Found[] = [];
    for (const u of wbaProfiles(await get("https://www.wbaboxing.com/wba-ranking"))) { try { const f = parseWbaProfile(await get(u), u); if (f) out.push(f); } catch { /* one page */ } }
    return out;
  });
  await one("WBA regional and women's champions", async () => {
    const out: Found[] = [];
    for (const org of WBA_REGIONS) { try { for (const f of parseWbaChampionRows(await get(wbaChampionsUrl(org)), wbaChampionsUrl(org))) if (!out.some((x) => x.name === f.name)) out.push(f); } catch { /* one region */ } }
    return out;
  });
  await one("WBC", async () => {
    const out: Found[] = [];
    for (const u of wbcProfiles(await get("https://wbcboxing.com/"))) { try { const f = parseWbcProfile(await get(u), u); if (f) out.push(f); } catch { /* one page */ } }
    return out;
  });
  await one("WBO", async () => [...parseWbo(await get("https://wboboxing.com/male-champions/"), "https://wboboxing.com/male-champions/"), ...parseWbo(await get("https://wboboxing.com/female-champions/"), "https://wboboxing.com/female-champions/")]);
  return { found, failed };
}

/**
 * Round 246 (the owner's option 6): Teiken Promotions (Tokyo), its fighter list: a card per fighter with the picture and the name in English, written
 * surname first in capitals ("OHBA Masao" -> Masao Ohba). Many of the lighter divisions' fighters are Japanese.
 */
export function parseTeiken(html: string, pageUrl = "https://www.teiken.com/profile/index.html"): Found[] {
  const out: Found[] = [];
  // a card is a link to the fighter's page, or (a former champion without one) the picture and the name alone
  for (const m of html.matchAll(/<li>\s*(?:<a href="([a-z0-9_-]*\.html)">\s*)?<figure><img src="([^"]+)"[^>]*><\/figure>\s*<div class="name[^"]*">[\s\S]*?<p class="en">([^<]+)<\/p>/g)) {
    const en = decode(m[3]).split(/\s+/);
    const caps = (w: string) => w.length > 1 && w === w.toUpperCase();
    const sur = en.filter(caps), given = en.filter((w) => !caps(w));
    // a foreign fighter's name is written as at home ("Jorge Linares") and kept so; one written another way only fails to match a fighter we hold
    if (!given.length) continue;
    const name = sur.length ? `${given.join(" ")} ${fromCaps(sur.join(" "))}` : given.join(" ");
    const img = abs(m[2], pageUrl), page = m[1] && m[1] !== ".html" ? abs(m[1], pageUrl) : pageUrl;
    if (img && page) out.push({ name, imageUrl: img, pageUrl: page, credit: "Teiken Promotions", kind: "promoter" });
  }
  return out;
}
/**
 * Golden Boy's event pages (its sitemap; round 246): each bout's two corners, the name then its picture. Round 247: the whole card, not only a page with one
 * bout (older events list every bout the same way); a corner whose picture is Golden Boy's placeholder glove (`fighter-default-crop`) gives nothing.
 */
export const goldenBoyEvents = (sitemap: string): string[] => [...new Set([...sitemap.matchAll(/<loc>(https:\/\/www\.goldenboy\.com\/the-event\/[a-z0-9-]+\/)<\/loc>/g)].map((m) => m[1]))];
export function parseGoldenBoyEvent(html: string, pageUrl: string): Found[] {
  // the name, after the flag in the blue corner; a nickname in quotes is dropped (Oscar "La Migrana" Duarte -> Oscar Duarte)
  const marks = [
    ...[...html.matchAll(/<h5 class="[^"]*\bbout-fighter-name\b[^"]*">([\s\S]*?)<\/h5>/g)].map((m) => ({ at: m.index!, name: decode(m[1]).replace(/\s*["“][^"”]+["”]\s*/g, " ").replace(/\s+/g, " ").trim() })),
    ...[...html.matchAll(/<img src="([^"]+)" class="bout-fighter-img-(red|blue)/g)].map((m) => ({ at: m.index!, src: m[1], corner: m[2] })),
  ].sort((a, b) => a.at - b.at) as { at: number; name?: string; src?: string; corner?: string }[];
  // name, picture, name, picture...: red then blue, bout after bout; a page drawn any other way is not guessed at
  if (!marks.length || marks.length % 4) return [];
  const out: Found[] = [];
  for (let i = 0; i < marks.length; i += 2) {
    const n = marks[i], p = marks[i + 1];
    if (n.name === undefined || !p.src || p.corner !== (i % 4 ? "blue" : "red")) return [];
    if (n.name && /^https:\/\/www\.goldenboy\.com\/wp-content\/uploads\//.test(p.src)) out.push({ name: n.name, imageUrl: p.src, pageUrl, credit: "Golden Boy Promotions", kind: "promoter" });
  }
  return out;
}

/**
 * Round 247 (option 2): the Ohashi gym (Yokohama), its boxers page: a row per boxer with the picture, the name in kanji with its reading in kana
 * ("石井 武志 (いしい たけし)"), and a link carrying the boxer's code ("code=ishii_t"). The reading is turned into romaji (Takeshi Ishii), and kept only when
 * the code's surname agrees with it, so a misread name never stands for a fighter.
 */
export function parseOhashi(html: string, pageUrl = "https://www.ohashi-gym.com/boxers/"): Found[] {
  const out: Found[] = [];
  for (const row of html.split('<table class="gymbox">').slice(1)) {
    const src = row.match(/<img src="(images\/[a-z0-9_]+\.(?:jpe?g|png))">/)?.[1], code = row.match(/code=([a-z]+)(?:_([a-z]+))?"/), kana = row.match(/<h1>[^<(（]*[(（]\s*([^)）]+?)\s*[)）]\s*<\/h1>/)?.[1];
    if (!src || !code || !kana) continue;
    const read = kanaToRomaji(kana);
    if (!read) continue;
    const [sur, ...given] = read.split(" ");
    // the code is the surname, with the first name's initial when two boxers share it (inoue_n, inoue_t)
    if (!given.length || romaKey(sur) !== romaKey(code[1]) || (code[2] && given[0][0] !== code[2][0])) continue;
    // written as English pages write Japanese names, without the long vowels (Yuuta -> Yuta, Takerou -> Takero)
    const cap = (w: string) => { const v = w.replace(/ou(?![aeiou])/g, "o").replace(/uu/g, "u"); /* Inoue keeps its "ou": the u starts "ue" */ return v[0].toUpperCase() + v.slice(1); };
    const img = abs(src, pageUrl), name = `${given.map(cap).join(" ")} ${cap(sur)}`;
    if (img && !out.some((f) => f.name === name)) out.push({ name, imageUrl: img, pageUrl, credit: "Ohashi Boxing Gym", kind: "promoter" });
  }
  return out;
}

/** Every promoter picture found, each page on its own (one that fails leaves the others). */
export async function readPromoters(log: (m: string) => void, get: (url: string) => Promise<string>): Promise<{ found: Found[]; failed: string[] }> {
  const found: Found[] = [], failed: string[] = [];
  const one = async (label: string, f: () => Promise<Found[]>) => { try { const x = await f(); if (!x.length) throw new Error("no fighters read (the page may have changed shape)"); found.push(...x); log(`${label}: ${x.length} fighters with a picture`); } catch (e) { failed.push(`${label}: ${(e as Error).message}`); } };
  await one("Top Rank", async () => {
    const out: Found[] = [];
    for (const u of topRankPages(await get("https://www.toprank.com/sitemap.xml"))) { try { const f = parseTopRankFighter(await get(u), u); if (f) out.push(f); } catch { /* one page */ } }
    return out;
  });
  await one("Queensberry", async () => parseQueensberry(await get("https://www.queensberry.co.uk/pages/boxers")));
  await one("Golden Boy", async () => parseGoldenBoy(await get("https://www.goldenboy.com/fighters/")));
  // round 242: three more promoters with a readable list (Probellum and MTK answer 403, Most Valuable Promotions has no list, Zuffa Boxing draws its page with a script)
  await one("Matchroom", async () => parseMatchroom(await get("https://www.matchroomboxing.com/boxers-2/")));
  await one("Salita", async () => parseSalita(await get("https://www.salitapromotions.com/boxers")));
  // round 246 (option 6): Teiken (Tokyo), and Golden Boy's event pages for the opponents its fighters list does not have
  await one("Teiken", async () => parseTeiken(await get("https://www.teiken.com/profile/index.html")));
  await one("Golden Boy events", async () => {
    const out: Found[] = [];
    for (const u of goldenBoyEvents(await get("https://www.goldenboy.com/the_event-sitemap.xml"))) { try { out.push(...parseGoldenBoyEvent(await get(u), u)); } catch { /* one page */ } }
    return out;
  });
  await one("Ohashi", async () => parseOhashi(await get("https://www.ohashi-gym.com/boxers/"))); // round 247
  // round 275 (the owner's option 2): Most Valuable Promotions has an athletes list now, and No Limit (Australia); Premier Boxing Champions and Probellum
  // answer 403 behind Cloudflare and Wasserman's site does not answer, so they are not read
  await one("Most Valuable Promotions", async () => parseMvp(await get("https://www.mostvaluablepromotions.com/athletes/")));
  await one("No Limit", async () => parseNoLimit(await get("https://nolimitboxing.com.au/fighters")));
  await one("BOXXER", async () => {
    const out: Found[] = [];
    const divisions = boxxerDivisions(await get("https://www.boxxer.com/wp-json/wp/v2/portfolio_category?per_page=100"));
    for (let page = 1; page <= 5; page++) { // WordPress answers 400 past the last page, which ends the loop
      let x: Found[];
      try { x = parseBoxxer(await get(`https://www.boxxer.com/wp-json/wp/v2/portfolio?per_page=100&page=${page}&_embed=wp:featuredmedia`), divisions); } catch (e) { if (page > 1) break; throw e; }
      out.push(...x);
    }
    return out;
  });
  return { found, failed };
}

/** The proposals: one picture for each held fighter without one (a promoter's first, else the newest story's), saved shrunk under its content hash. */
export async function photoChanges(main: DatabaseSync, found: Found[], deps: PhotoDeps & { log?: (m: string) => void } = {}): Promise<{ changes: Change[]; refused: { scope: string; reason: string }[] }> {
  const held = readHeld(main);
  const idx = nameIndex(held);
  const today = deps.today ?? new Date().toISOString().slice(0, 10);
  const rows = main.prepare("SELECT id, COALESCE(photo_url, '') p, nickname FROM boxers").all() as { id: number; p: string; nickname: string | null }[];
  const photo = new Map(rows.map((r) => [r.id, r.p])), nickname = new Map(rows.map((r) => [r.id, r.nickname]));
  const surnames = recentSurnames(main, today); // round 273: for pictureDoubts
  const dir = deps.dir ?? photosDir();
  fs.mkdirSync(dir, { recursive: true });
  const refusedBy = new Map<string, number>(); const refuse = (w: string) => refusedBy.set(w, (refusedBy.get(w) ?? 0) + 1);
  const chosen = new Map<number, Found>();
  for (const f of found) {
    const b = heldBoxer(held, f.name, today, idx);
    if (!b) { refuse(`${f.kind === "news" ? "news" : f.kind === "body" ? "sanctioning body" : "promoter"}: not a fighter we hold who fought in the last four years, or a name fitting more than one`); continue; }
    if (photo.get(b.id)) { refuse("the fighter has a photo already"); continue; }
    // a promoter's or a body's picture first, then a Commons category's (round 274), then a news story's
    const rank = (k: Found["kind"]) => (k === "news" ? 2 : k === "commons" ? 1 : 0);
    if (!chosen.has(b.id) || rank(f.kind) < rank(chosen.get(b.id)!.kind)) chosen.set(b.id, f);
  }
  const changes: Change[] = [];
  let downloads = 0;
  for (const [id, f] of chosen) {
    const b = held.byId.get(id)!;
    let raw: Buffer | null = null;
    try {
      if (f.kind === "news") raw = (deps.readNews ?? ((n: number) => readNewsImage(n)?.bytes ?? null))(f.newsId!);
      else if (downloads++ < MAX_DOWNLOADS) raw = await (deps.fetchImage ?? ((u: string) => fetchBytes(u, "image/*")))(f.imageUrl!);
    } catch (e) { refuse(`picture not fetched (${(e as Error).message.slice(0, 80)})`); continue; }
    if (!raw) { refuse("picture not available"); continue; }
    const small = await shrink(raw);
    if (!small || small.type !== "image/webp") { refuse("not a picture that could be read"); continue; }
    const file = `${createHash("sha256").update(small.bytes).digest("hex").slice(0, 16)}.webp`;
    if (!fs.existsSync(path.join(dir, file))) { const tmp = path.join(dir, `${file}.tmp`); fs.writeFileSync(tmp, small.bytes); fs.renameSync(tmp, path.join(dir, file)); }
    // round 273 (the owner's option 3): what is against the picture; with anything, it waits in the queue (webPhotosSource.autoApply) with this shown
    const doubts = f.kind === "news" ? [] : pictureDoubts(f, b.name, surnames, nickname.get(id) ?? null);
    changes.push({
      // round 274: a Commons category's picture keeps its own key, outside the "photo|" scope, so a night that asks other fighters leaves it waiting
      kind: "photo_found", targetKey: `${f.kind === "commons" ? "commons" : "photo"}|${b.ext}`,
      label: `${b.name}: a picture from ${f.credit}`,
      old: null, new: { fighter: b.name, picture: `${PHOTO_ROUTE}${file}`, from: f.credit },
      evidence: { kind: f.kind, nameRead: f.name, pageUrl: f.pageUrl, imageUrl: f.imageUrl, headline: f.headline ?? null, picture: `${PHOTO_ROUTE}${file}`,
        ...(doubts.length ? { doubts } : {}),
        apply: { ext: b.ext, file, credit: f.credit, pageUrl: f.pageUrl, kind: f.kind, ...(f.license ? { license: f.license, licenseUrl: f.licenseUrl ?? null } : {}) } },
    });
  }
  deps.log?.(`${changes.length} pictures proposed`);
  return { changes, refused: [...refusedBy].map(([reason, n]) => ({ scope: "photos", reason: `${n}: ${reason}` })) };
}

export const CREDIT_SOURCE = { promoter: "Promoter's website (not licensed)", news: "News story (not licensed)", body: "Sanctioning body's website (not licensed)", commons: "Wikimedia Commons (the fighter's category)" } as const;

/** Puts an approved picture on the fighter, unless they have one by now. */
export function applyPhoto(main: DatabaseSync, p: { kind: string; evidence: unknown }, dir = photosDir()): ApplyOutcome {
  const a = ((p.evidence ?? {}) as { apply?: { ext?: string; file?: string; credit?: string; pageUrl?: string; kind?: keyof typeof CREDIT_SOURCE; license?: string; licenseUrl?: string | null } }).apply;
  if (p.kind !== "photo_found" || !a?.ext || !a.file || !PHOTO_FILE.test(a.file) || !a.credit || !a.pageUrl || !/^https:\/\//.test(a.pageUrl)) return { ok: false, error: "bad_proposal" };
  const b = main.prepare("SELECT id, COALESCE(photo_url, '') p FROM boxers WHERE external_id = ?").get(a.ext) as { id: number; p: string } | undefined;
  if (!b) return { ok: false, error: "gone" };
  const url = `${PHOTO_ROUTE}${a.file}`;
  if (b.p === url) return { ok: true, changed: false };
  if (b.p) return { ok: false, error: "stale" };
  if (!fs.existsSync(path.join(dir, a.file))) return { ok: false, error: "gone" };
  main.prepare("UPDATE boxers SET photo_url = ?, photo_credit = ? WHERE id = ?").run(url, JSON.stringify({ text: a.credit, license: a.license ?? "", licenseUrl: a.licenseUrl ?? null, pageUrl: a.pageUrl, source: CREDIT_SOURCE[a.kind && a.kind in CREDIT_SOURCE ? a.kind : "promoter"] }), b.id);
  return { ok: true, changed: true };
}

/** After a reload: every approved picture back on its fighter (those without a photo). */
export function replayPhotos(main: DatabaseSync, acc: DatabaseSync, dir = photosDir()): { applied: number; alreadyThere: number; skipped: number } {
  const rows = acc.prepare("SELECT kind, evidence_json FROM proposals WHERE source = ? AND status = 'approved' AND kind = 'photo_found'").all(WEB_PHOTOS_SOURCE_ID) as { kind: string; evidence_json: string | null }[];
  const out = { applied: 0, alreadyThere: 0, skipped: 0 };
  for (const r of rows) {
    const res = applyPhoto(main, { kind: r.kind, evidence: JSON.parse(r.evidence_json ?? "{}") }, dir);
    if (res.ok && res.changed) out.applied++; else if (res.ok) out.alreadyThere++; else out.skipped++;
  }
  return out;
}

export const webPhotosSource: WatchSource = {
  id: WEB_PHOTOS_SOURCE_ID,
  label: "Fighter pictures (promoters' and sanctioning bodies' fighter pages)",
  kind: "details",
  terms: "Not licensed: shown by the owner's choice (2026-12-22) with a credit and a link to the page, for fighters with no photo (round 274: also free pictures from the fighter's own Wikimedia Commons category, with their licence, waiting for a look). Read with an honest User-Agent; Instagram, Facebook and X are not read (they refuse crawlers and require sign-in). https://www.toprank.com/fighters, https://www.queensberry.co.uk/pages/boxers, https://www.goldenboy.com/fighters/ (round 275: also https://www.mostvaluablepromotions.com/athletes/ and https://nolimitboxing.com.au/fighters; Premier Boxing Champions and Probellum answer 403 and Wasserman does not answer, so they are not read)",
  enabled: true,
  async run(ctx: WatchContext & PhotoDeps): Promise<WatchResult> {
    const get = ctx.fetchText ?? (async (u: string) => (await fetchBytes(u)).toString("utf8"));
    const promoters = await readPromoters(ctx.log, get);
    const bodies = await readBodies(ctx.log, get); // round 246
    const found = [...promoters.found, ...bodies.found], failed = [...promoters.failed, ...bodies.failed];
    // round 271 (the owner, 2026-12-25): news pictures are no longer proposed; a story's picture shows whoever the story is about (Liam Paro's page showed
    // Bill Haney's), which need not be the one fighter its headline names. newsCandidates stays for the tests and a possible return with a better check.
    const news: Found[] = [];
    // round 274 (the owner's option 4): a few fighters' own Commons categories a night; those pictures wait in the queue (autoApply below leaves them).
    // runWatch gives a checkpoint to every run that stores its proposals and none to a dry run, which therefore writes down no fighter as asked
    const commons = await (ctx.commons ?? (async (m: DatabaseSync) => (await import("./commons")).commonsCandidates(m, { log: ctx.log, record: !!ctx.checkpoint })))(ctx.main).catch((e: Error) => ({ found: [] as Found[], asked: 0, skipped: `Commons categories not asked: ${e.message.slice(0, 120)}` }));
    if (commons.skipped) ctx.log(commons.skipped);
    const r = await photoChanges(ctx.main, [...found, ...commons.found, ...news], ctx);
    // a promoter page that could not be read leaves the pending pictures alone
    return { changes: r.changes, scope: failed.length ? [] : ["photo|"], refused: [...failed.map((reason) => ({ scope: "page", reason })), ...(commons.skipped ? [{ scope: "commons", reason: commons.skipped }] : []), ...r.refused], compared: found.length + commons.found.length + news.length };
  },
  apply: (main, p) => applyPhoto(main, p),
  // round 241: the promoters' own pictures, labelled with the fighter's name, go on without review (the owner's choice, 2026-12-22); a news story's picture can show
  // someone else, so those still wait for a look
  // round 273 (the owner's option 3): not one with doubts (pictureDoubts: its file name says two people or names another fighter, or a fight card's page whose
  // file name does not name them); those wait for a look with the doubts shown
  autoApply: { when: (p) => { const e = (p.evidence ?? null) as { kind?: string; doubts?: string[] } | null; return p.kind === "photo_found" && ["promoter", "body"].includes(e?.kind ?? "") && !e?.doubts?.length; }, note: "a promoter's or a sanctioning body's picture, labelled with the fighter's name by its own page, with nothing against it (the owner's choice, 2026-12-22; the bodies from round 246; doubts wait from round 273)" },
};

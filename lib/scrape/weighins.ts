import type { DatabaseSync } from "node:sqlite";
import { nearBoxer, sameBoxer } from "../research/match";
import type { ResearchFact } from "../research/types";
import { candidatesOnPage, proseWeights } from "./weighins-prose";

/**
 * Whole-card weigh-ins from the pages boxing sites publish after a weigh-in. Those pages list every bout in one fixed form:
 *
 *   Ryan Garcia (145.5 lbs) vs. Conor Benn (146 lbs)
 *   Sunny Edwards (112lbs / 50.80kg) vs. Adrian Curiel (112lbs / 50.80kg)
 *
 * Each such line becomes two weigh_in claims (one per boxer) whose quote is the line itself, so `npm run research -- check` confirms it word for word on the
 * live page and a second site's line for the same bout is what makes it publishable. A line is only used when it names two boxers who meet in the database within
 * a few days of the page's publication date: nothing is guessed, and the claim carries the database's spelling so two sites' claims line up.
 */

export interface WeighLine { line: string; a: { name: string; lb: number }; b: { name: string; lb: number | null } }

const UNIT = String.raw`(?:lbs?\.?|pounds|lb)?`;
const KG = String.raw`(?:\s*[\/|,]\s*\d{2,3}(?:\.\d+)?\s*kgs?\.?)?`;
const SIDE = (n: number) => String.raw`\(\s*(?<w${n}>\d{2,3}(?:\.\d+)?(?:\s*[¼½¾])?)\s*${UNIT}${KG}\s*\)`;
const LINE = new RegExp(String.raw`^(?<n1>[^()]{3,60}?)\s*${SIDE(1)}\s*(?:vs\.?|v\.?|versus|-|–)\s*(?<n2>[^()]{3,60}?)\s*(?:${SIDE(2)})?\s*$`, "i");

/** A weight as written: "146.5", "146½", "146 ½", "121¾". */
export function readWeight(s: string): number {
  const frac = s.match(/[¼½¾]/)?.[0];
  const n = Number(s.replace(/[¼½¾]/g, "").trim());
  return n + (frac === "¼" ? 0.25 : frac === "½" ? 0.5 : frac === "¾" ? 0.75 : 0);
}

/** Cleans what precedes a weight into a name: labels ("Main event:"), bullets, belts and records are removed; null when what is left does not look like a name. */
export function cleanName(raw: string): string | null {
  let s = raw.replace(/^[\s•*·\-–—>]+/, "").replace(/^(main event|co-main( event)?|co-feature|undercard|prelims?|chief support|main card|title fight)\s*[:\-–]\s*/i, "").trim();
  s = s.replace(/\s*\[[^\]]*\]\s*/g, " ").replace(/\s+/g, " ").trim();
  const words = s.split(" ");
  if (words.length < 2 || words.length > 6) return null;
  if (!words.every((w) => /^[\p{Lu}'‘’"“”(][\p{L}'‘’"“”.\-)]*$/u.test(w) || /^(de|da|del|la|le|van|von|der|dos|das|di|bin|al|el|y|jr\.?|sr\.?|ii|iii|iv)$/i.test(w))) return null;
  return s;
}

/** One boxer per line, a bout per two lines (The Ring): "Richardson Hitchins (20-0, 8 KOs), 140 pounds, Brooklyn, New York". */
const ONE = /^([^(),]{3,60}?)\s*\(\s*\d+-\d+[^)]*\)\s*,\s*(\d{2,3}(?:\.\d+)?(?:\s*[¼½¾])?)\s*(?:pounds|lbs?\.?)(?:,|\s*$)/i;

/** Round 230: a weight in stones, as British promoters write it: "11st 12lbs 4oz", "9st 14oz", "11st", "10st 13.5lbs". */
const STONE = String.raw`\d{1,2}\s?st(?:\s+\d{1,2}(?:\.\d+)?\s?lbs?)?(?:\s+\d{1,2}\s?oz)?`;
export function readStone(s: string): number | null {
  const m = s.trim().match(/^(\d{1,2})\s?st(?:\s+(\d{1,2}(?:\.\d+)?)\s?lbs?)?(?:\s+(\d{1,2})\s?oz)?$/i);
  if (!m) return null;
  const lb = Number(m[2] ?? 0), oz = Number(m[3] ?? 0);
  return lb < 14 && oz < 16 ? Number(m[1]) * 14 + lb + oz / 16 : null;
}
/** A weight with its unit and no brackets: "175 lbs.", "146½ lbs", or stones. */
const BARE_W = String.raw`(?:${STONE}|\d{2,3}(?:\.\d+)?(?:\s*[¼½¾])?\s*(?:lbs?\.?|pounds))`;
/**
 * Round 230: a line with the weights written after the names and no brackets, as the promoters' own pages have them:
 *   "Artur Beterbiev 175 lbs. vs. Dmitry Bivol 174.1 lbs" (Top Rank), "SOULEYMANE CISSOKHO 156.8 lbs v WLADIMIR HERNANDEZ 162 lbs" (Matchroom),
 *   "LIAM SMITH 11st V LIAM WILLIAMS 10st 13.5lbs" (Queensberry). A unit is required on each weight.
 */
const AS_LB = String.raw`(?:\s*\(\d{2,3}(?:\.\d+)?\s*lbs?\.?\))?`; // "12st (168lb)": the pounds again, in brackets
const BARE = new RegExp(String.raw`^(?<n1>[^()]{3,60}?)\s+(?<w1>${BARE_W})${AS_LB}\s*(?:vs\.?|v\.?|versus)\s+(?<n2>[^()]{3,60}?)(?:\s+(?<w2>${BARE_W})${AS_LB})?\s*(?:\([^)]*\))?\s*$`, "i");
/** Round 230: one boxer to a line with "V" on the line between them (Queensberry): "JAKE PETTITT - 9st 9oz" / "V" / "ELVIS GUILLEN". */
const SOLO = new RegExp(String.raw`^(?<n>[^()]{3,60}?)(?:\s*[-–]\s*(?<w>${BARE_W}))?\s*$`, "i");
/**
 * Round 231: a promoter's bout sheet (Golden Boy's PDFs): the names on one line, then the boxers' towns and records, then both weights.
 *   "Jaime MUNGUIA vs. Tureano JOHNSON" / "Tijuana, MEX Nassau, BHS" / "35-0 (28 KOs) 21-2-1 (15 KOs)" / "Weight: 159.8 lbs. Weight: 159.6 lbs."
 * The weights must follow within three lines, before any other "vs." line. A weight written "146. 8 lbs." is not read; the other side's still is.
 */
const SHEET_NAMES = new RegExp(String.raw`^(?<n1>[^()\d]{3,60}?)\s+vs\.?\s+(?<n2>[^()\d]{3,60}?)$`, "i");
/** Each side's weight, or "" for a side the sheet left blank or wrote broken ("146. 6 lbs.": a space inside the number, as the PDF lays it out). */
const SHEET_WEIGHTS = new RegExp(String.raw`^Weight:\s*(?<w1>\d{2,3}(?:\.\d+)?(?=\s*lbs?\.?(?:\s|$)))?.*?\s*Weight:\s*(?<w2>\d{2,3}(?:\.\d+)?(?=\s*lbs?\.?\s*$))?.*$`, "i");
const bareWeight = (s: string) => readStone(s) ?? readWeight(s.replace(/\s*(?:lbs?\.?|pounds)\s*$/i, ""));
/** Round 233: both weights on the line under the names, joined by "vs" (Seconds Out): "283lbs 7oz vs 237lbs 8oz", "231lbs vs 251lbs", "11st 12lbs v 12st". */
const LB_OZ = String.raw`\d{2,3}(?:\.\d+)?\s?lbs?\.?(?:\s*\d{1,2}\s?oz)?`;
const PAIR_WEIGHTS = new RegExp(String.raw`^(?<w1>${STONE}|${LB_OZ})\s*(?:vs\.?|v\.?)\s*(?<w2>${STONE}|${LB_OZ})$`, "i");
export function readLbOz(s: string): number | null {
  const m = s.trim().match(/^(\d{2,3}(?:\.\d+)?)\s?lbs?\.?(?:\s*(\d{1,2})\s?oz)?$/i);
  return m && Number(m[2] ?? 0) < 16 ? Number(m[1]) + Number(m[2] ?? 0) / 16 : readStone(s);
}

/** Every weigh-in line on a page. Weights outside 95-400 lb are not weights; a line whose second boxer has no weight (missed, or not yet weighed) gives only the first. */
export function parseWeighLines(text: string): WeighLine[] {
  const out: WeighLine[] = [];
  const all = text.split("\n").map((l) => l.trim());
  const ok = (w: number) => w >= 95 && w <= 400;
  for (let i = 0; i + 1 < all.length; i++) {
    const m1 = all[i].match(ONE), m2 = all[i + 1].match(ONE);
    if (!m1 || !m2) continue;
    const a = cleanName(m1[1]), b = cleanName(m2[1]), wa = readWeight(m1[2]), wb = readWeight(m2[2]);
    if (a && b && ok(wa) && ok(wb)) { out.push({ line: `${all[i]} ${all[i + 1]}`, a: { name: a, lb: wa }, b: { name: b, lb: wb } }); i++; }
  }
  for (let i = 0; i + 2 < all.length; i++) {
    if (!/^(?:v|vs\.?|versus)$/i.test(all[i + 1])) continue;
    const m1 = all[i].match(SOLO), m2 = all[i + 2].match(SOLO);
    if (!m1?.groups?.w || !m2?.groups) continue;
    const a = cleanName(m1.groups.n), b = cleanName(m2.groups.n);
    const wa = bareWeight(m1.groups.w), wb = m2.groups.w ? bareWeight(m2.groups.w) : null;
    if (a && b && ok(wa) && (wb === null || ok(wb))) { out.push({ line: `${all[i]} ${all[i + 1]} ${all[i + 2]}`, a: { name: a, lb: wa }, b: { name: b, lb: wb } }); i += 2; }
  }
  for (let i = 0; i + 1 < all.length; i++) {
    const n = all[i].match(SHEET_NAMES)?.groups;
    if (!n) continue;
    for (let j = i + 1; j <= i + 3 && j < all.length; j++) {
      if (SHEET_NAMES.test(all[j])) break;
      const pair = all[j].match(PAIR_WEIGHTS)?.groups;
      const w = pair ? { w1: String(readLbOz(pair.w1) ?? ""), w2: String(readLbOz(pair.w2) ?? "") } : all[j].match(SHEET_WEIGHTS)?.groups;
      if (!w) continue;
      const a = cleanName(n.n1), b = cleanName(n.n2), wa = w.w1 ? Number(w.w1) : null, wb = w.w2 ? Number(w.w2) : null;
      if (!a || !b || (wa !== null && !ok(wa)) || (wb !== null && !ok(wb)) || (wa === null && wb === null)) break;
      // a side whose weight cannot be read gives nothing; the other side is kept (the reader's lines give their first boxer's weight first)
      const line = all.slice(i, j + 1).join(" ");
      out.push(wa !== null ? { line, a: { name: a, lb: wa }, b: { name: b, lb: wb } } : { line, a: { name: b, lb: wb! }, b: { name: a, lb: null } });
      i = j;
      break;
    }
  }
  for (const raw of all) {
    const line = raw.trim();
    if (line.length > 200) continue;
    // the bracketed form first; when its names are not names ("FRANK BUGLIONI 12st (168lb) vs. ..."), the bare form
    const m0 = line.match(LINE);
    const m = m0?.groups && cleanName(m0.groups.n1) && cleanName(m0.groups.n2) ? m0 : null;
    const g = m?.groups ?? line.match(BARE)?.groups;
    if (!g) continue;
    const a = cleanName(g.n1), b = cleanName(g.n2);
    if (!a || !b) continue;
    const read = m ? readWeight : bareWeight;
    const wa = read(g.w1), wb = g.w2 ? read(g.w2) : null;
    if (!ok(wa) || (wb !== null && !ok(wb))) continue;
    out.push({ line, a: { name: a, lb: wa }, b: { name: b, lb: wb } });
  }
  return out;
}

/** Titles that mean the numbers are not the official weigh-in: fight-night or second-day checks, the WBC's 30- and 7-day check weights, ceremonial weigh-ins, rehydration. */
/** A promoter's title for the official results that also mentions the fight night's running order (Matchroom): "Official weigh-in results and fight night running order". */
const OFFICIAL_WITH_RUNNING_ORDER = /official[\s-]weigh-?in[\s-]results/i;
export const notOfficial = (title: string) => NOT_OFFICIAL.test(OFFICIAL_WITH_RUNNING_ORDER.test(title) ? title.replace(/fight[\s-]night(?=[\s-]+running[\s-]order)|\bmanchester[\s-]fight[\s-]night\b|fight night:/gi, "") : title);
export const NOT_OFFICIAL = /on[\s-](?:pace|track)[\s-]to|fight[\s-]night|rehydrat|day[\s-]of[\s-]|second[\s-]day|ceremonial|re-?weigh|hydration|pre-?weigh|\b\d+-day|(seven|fourteen|thirty)[\s-]day|check[\s-]weight/i;

/** The publication date of an article page: the article:published_time meta, else the JSON-LD datePublished. UTC date, or null. */
export function publishedDate(html: string): string | null {
  const m = html.match(/<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i) ?? html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']article:published_time["']/i) ?? html.match(/"datePublished"\s*:\s*"([^"]+)"/);
  if (!m) return null;
  const t = Date.parse(m[1]);
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
}

export function pageTitle(html: string): string {
  const m = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ?? html.match(/<title[^>]*>([^<]*)<\/title>/i);
  return (m?.[1] ?? "").replace(/&#8217;|&rsquo;/g, "'").replace(/&amp;/g, "&").trim();
}

const addDays = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);

export interface BoutHit { date: string; red: string; blue: string }

/**
 * The one bout in the database between these two boxers (the usual name rule, else the near one) from two days before the page to four days after it (a weigh-in story is written the day before the
 * fight, a results story with the weights the day after; a card abroad straddles time zones). Null when there is none or more than one.
 */
export function findBout(db: DatabaseSync, a: string, b: string, published: string): BoutHit | null {
  const rows = db.prepare(`SELECT e.date date, r.name red, u.name blue FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id
    WHERE e.date BETWEEN ? AND ?`).all(addDays(published, -2), addDays(published, 4)) as unknown as BoutHit[];
  const pair = (same: (x: string, y: string) => boolean) => rows.filter((r) => (same(r.red, a) && same(r.blue, b)) || (same(r.red, b) && same(r.blue, a)));
  const strict = pair(sameBoxer);
  const hits = strict.length ? strict : pair(nearBoxer); // the near rule (a second surname, one letter apart) only when the usual one finds nothing
  return hits.length === 1 ? hits[0] : null;
}

/** Which corner of a matched bout a name on the page means: the usual rule, else the near rule when it points at one corner only. */
export function cornerOf(bout: BoutHit, name: string): string | null {
  if (sameBoxer(bout.red, name)) return bout.red;
  if (sameBoxer(bout.blue, name)) return bout.blue;
  const r = nearBoxer(bout.red, name), u = nearBoxer(bout.blue, name);
  return r !== u ? (r ? bout.red : bout.blue) : null;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
/**
 * Round 230: the dates a page dated only "Friday, February 21" (no year: Top Rank) could be: every year from 2008 to today in which that day was that weekday.
 * Which one it is, the page's bouts decide (pageDate).
 */
export function weekdayDates(text: string, today: string): string[] {
  const m = text.match(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday),?\s+(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})\b(?!(?:st|nd|rd|th)?,?\s*\d{4})/i);
  if (!m) return [];
  const wd = WEEKDAYS.indexOf(m[1].toLowerCase()), mon = MONTHS.indexOf(m[2].toLowerCase()), day = Number(m[3]);
  const out: string[] = [];
  for (let y = 2008; y <= Number(today.slice(0, 4)); y++) {
    const d = new Date(Date.UTC(y, mon, day));
    if (d.getUTCMonth() !== mon || d.getUTCDay() !== wd) continue;
    const iso = d.toISOString().slice(0, 10);
    if (iso <= today) out.push(iso);
  }
  return out;
}

const surnameKey = (name: string) => name.trim().split(/\s+/).filter((w) => !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(w)).pop() ?? "";

/** Round 230: the dates of every bout in the database between these two boxers, whenever it was. */
export function pairDates(db: DatabaseSync, a: string, b: string): string[] {
  const sa = surnameKey(a), sb = surnameKey(b);
  if (sa.length < 3 || sb.length < 3) return [];
  const rows = db.prepare(`SELECT e.date date, r.name red, u.name blue FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id
    WHERE (r.name LIKE ? AND u.name LIKE ?) OR (r.name LIKE ? AND u.name LIKE ?)`).all(`%${sa}%`, `%${sb}%`, `%${sb}%`, `%${sa}%`) as unknown as BoutHit[];
  return [...new Set(rows.filter((r) => (sameBoxer(r.red, a) && sameBoxer(r.blue, b)) || (sameBoxer(r.red, b) && sameBoxer(r.blue, a))).map((r) => r.date))];
}

/**
 * Round 230: the date of a page whose own date is missing or not the article's, decided by its lines' bouts. `tries` are the dates it could be (from
 * weekdayDates); with none, any date a line's two boxers met. The date that most lines' bouts fall on (within the usual window) wins; a tie, or a lone
 * match on a page of three or more lines, dates nothing.
 */
export function pageDate(db: DatabaseSync, lines: WeighLine[], tries: string[] | null): string | null {
  const pairs = lines.map((l) => [l.a.name, l.b.name] as const);
  const options = tries ?? [...new Set(pairs.flatMap(([a, b]) => pairDates(db, a, b)))];
  const score = options.map((d) => ({ d, n: new Set(pairs.map(([a, b]) => findBout(db, a, b, d)).filter(Boolean).map((h) => `${h!.date}|${h!.red}|${h!.blue}`)).size }))
    .sort((x, y) => y.n - x.n);
  if (!score.length || score[0].n < (pairs.length >= 3 ? 2 : 1)) return null;
  // two dates that reach the same bouts (a fight's date and the day before it) are one answer: the earlier
  const best = score.filter((x) => x.n === score[0].n);
  const sets = new Set(best.map((x) => pairs.map(([a, b]) => { const h = findBout(db, a, b, x.d); return h ? `${h.date}|${h.red}|${h.blue}` : ""; }).join(";")));
  return sets.size === 1 ? best.map((x) => x.d).sort()[0] : null;
}

/**
 * Round 230: the date of an undated page with no lines (a prose weigh-in report), from its title: the one bout in the database between two boxers whose
 * surnames are both words of the title ("Gary Corcoran Vs. Danny Butler Weigh-In", "Fury-Whyte: It's On!"). Two such bouts (a rematch) date nothing.
 */
export function titleDate(db: DatabaseSync, title: string): string | null {
  const words = [...new Set((title.match(/\p{Lu}[\p{L}'’]+/gu) ?? []).map((w) => w.toLowerCase()))].filter((w) => w.length > 2);
  if (words.length < 2) return null;
  const like = words.map(() => "name LIKE ?").join(" OR ");
  const people = (db.prepare(`SELECT id, name FROM boxers WHERE ${like}`).all(...words.map((w) => `%${w}%`)) as { id: number; name: string }[])
    .filter((p) => words.includes(surnameKey(p.name).toLowerCase()));
  if (people.length < 2) return null;
  const ids = people.map((p) => p.id), q = ids.map(() => "?").join(",");
  const rows = db.prepare(`SELECT e.date date, b.red_id r, b.blue_id u FROM bouts b JOIN events e ON e.id = b.event_id WHERE b.red_id IN (${q}) AND b.blue_id IN (${q}) AND COALESCE(b.status, '') <> 'cancelled'`).all(...ids, ...ids) as { date: string; r: number; u: number }[];
  const sur = new Map(people.map((p) => [p.id, surnameKey(p.name).toLowerCase()]));
  const hits = rows.filter((x) => sur.get(x.r) !== sur.get(x.u));
  return hits.length === 1 ? hits[0].date : null;
}

export interface PageResult { claims: ResearchFact[]; lines: number; unmatched: string[] }

/** The claims one weigh-in page gives: two per line whose bout is in the database, one where only one boxer's weight is listed. */
export function claimsFromPage(db: DatabaseSync, page: { url: string; html: string; text: string; site: string; accessedAt: string; undated?: boolean; /** round 231: the post that links to this page (a bout sheet's) */ via?: string; /** round 231: the card's date as the linking post states it */ cardDate?: string }): PageResult & { skipped?: string } {
  const title = pageTitle(page.html);
  if (notOfficial(title) || notOfficial(page.url)) return { claims: [], lines: 0, unmatched: [], skipped: `not the official weigh-in: ${title || page.url}` };
  const lines = parseWeighLines(page.text);
  // round 230: a page with no date of its own, or whose date is not the article's (`undated`), is dated by its bouts
  const own = page.cardDate ?? (page.undated ? null : publishedDate(page.html));
  const tries = own ? null : page.undated ? null : weekdayDates(page.text, page.accessedAt);
  const published = own ?? (page.undated || tries?.length ? pageDate(db, lines, tries) ?? (page.undated && !lines.length ? titleDate(db, title) : null) : null);
  if (!published) return { claims: [], lines: 0, unmatched: [], skipped: own === null && (page.undated || tries?.length) ? "no single card date from the page's bouts" : "no publication date on the page" };
  const dated = page.cardDate ? `card dated ${published} by the post that links to it` : own ? `published ${published}` : page.undated ? `card dated ${published} by its bouts: the page's own date is not the article's` : `dated ${published} by its bouts and the page's weekday date`;
  const claims: ResearchFact[] = [], unmatched: string[] = [], seen = new Set<string>();
  for (const l of lines) {
    const bout = findBout(db, l.a.name, l.b.name, published);
    if (!bout) { unmatched.push(l.line); continue; }
    const sides = [{ onPage: l.a.name, lb: l.a.lb as number | null }, { onPage: l.b.name, lb: l.b.lb }];
    for (const s of sides) {
      if (s.lb === null) continue;
      const fighter = cornerOf(bout, s.onPage);
      if (!fighter) continue;
      const key = `${bout.date}|${bout.red}|${bout.blue}|${fighter}`;
      if (seen.has(key)) continue; // the same weights listed twice on one page are one claim
      seen.add(key);
      claims.push({
        kind: "weigh_in",
        event: { name: `${bout.red} vs ${bout.blue}`, date: bout.date, fighters: [bout.red, bout.blue] },
        fighter, values: { officialLb: s.lb }, basis: "reported", source: page.site, sourceUrl: page.url, quote: l.line, accessedAt: page.accessedAt,
        note: `official weigh-in as listed on the page (${dated})${page.via ? `; the bout sheet linked from ${page.via}` : ""}${s.onPage !== fighter ? `; the page spells the name "${s.onPage}"` : ""}`,
        agent: "scraper:weigh-ins",
      });
    }
  }
  // then the prose, for boxers the lists did not already give
  for (const p of proseWeights(page.text, candidatesOnPage(db, page.text, published))) {
    const key = `${p.bout.date}|${p.bout.red}|${p.bout.blue}|${p.fighter}`;
    if (seen.has(key)) continue;
    seen.add(key);
    claims.push({
      kind: "weigh_in", event: { name: `${p.bout.red} vs ${p.bout.blue}`, date: p.bout.date, fighters: [p.bout.red, p.bout.blue] },
      fighter: p.fighter, values: { officialLb: p.lb }, basis: "reported", source: page.site, sourceUrl: page.url, quote: p.quote, accessedAt: page.accessedAt,
      note: `official weigh-in, read from the article's prose (${dated})`, agent: "scraper:weigh-ins-prose",
    });
  }
  return { claims, lines: lines.length, unmatched };
}

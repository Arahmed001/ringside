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
  for (const raw of all) {
    const line = raw.trim();
    if (line.length > 200) continue;
    const m = line.match(LINE);
    if (!m?.groups) continue;
    const a = cleanName(m.groups.n1), b = cleanName(m.groups.n2);
    if (!a || !b) continue;
    const wa = readWeight(m.groups.w1), wb = m.groups.w2 ? readWeight(m.groups.w2) : null;
    if (!ok(wa) || (wb !== null && !ok(wb))) continue;
    out.push({ line, a: { name: a, lb: wa }, b: { name: b, lb: wb } });
  }
  return out;
}

/** Titles that mean the numbers are not the official weigh-in: fight-night or second-day checks, the WBC's 30- and 7-day check weights, ceremonial weigh-ins, rehydration. */
export const NOT_OFFICIAL = /fight[\s-]night|rehydrat|day[\s-]of[\s-]|second[\s-]day|ceremonial|re-?weigh|hydration|pre-?weigh|\b\d+-day|(seven|fourteen|thirty)[\s-]day|check[\s-]weight/i;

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

export interface PageResult { claims: ResearchFact[]; lines: number; unmatched: string[] }

/** The claims one weigh-in page gives: two per line whose bout is in the database, one where only one boxer's weight is listed. */
export function claimsFromPage(db: DatabaseSync, page: { url: string; html: string; text: string; site: string; accessedAt: string }): PageResult & { skipped?: string } {
  const title = pageTitle(page.html);
  if (NOT_OFFICIAL.test(title) || NOT_OFFICIAL.test(page.url)) return { claims: [], lines: 0, unmatched: [], skipped: `not the official weigh-in: ${title || page.url}` };
  const published = publishedDate(page.html);
  if (!published) return { claims: [], lines: 0, unmatched: [], skipped: "no publication date on the page" };
  const lines = parseWeighLines(page.text);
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
        note: `official weigh-in as listed on the page (published ${published})${s.onPage !== fighter ? `; the page spells the name "${s.onPage}"` : ""}`,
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
      note: `official weigh-in, read from the article's prose (published ${published})`, agent: "scraper:weigh-ins-prose",
    });
  }
  return { claims, lines: lines.length, unmatched };
}

import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { sameName } from "../watch/fights";
import { romaKey } from "../names/roma";
import { readHeld } from "../watch/fights";
import { heldBoxer, nameIndex } from "../watch/fixtures";
import { normalizeDivision } from "../divisions";

/**
 * Round 247 (the owner's option 1, 2026-12-24): the world champions as the sanctioning bodies' own pages name them, checked against the reigns we hold
 * (from Wikipedia's lists). A difference is reported, not written: a body's page gives no dates, so it cannot make a reign; it tells the owner where Wikipedia
 * or our copy of it may be behind (or the body's page is). `npm run champions:check` writes the report beside the accounts database; the page
 * /review/titles/check shows it. Men's titles only: the pages read are the men's, so only the men's lists are compared.
 */
export interface BodyChampion { org: "WBA" | "WBC" | "WBO"; division: string; name: string | null; title: string; page: string }
export interface CheckRow { org: string; division: string; body: { name: string | null; title: string }[]; ours: { name: string; status: string | null; since: string | null }[]; agree: boolean; page: string; note?: string }
/** Round 247 (option 4): a fighter the WBC rates in a division other than the one we give them. */
export interface RatedElsewhere { name: string; slug: string | null; wbcDivision: string; wbcRank: number; ours: string | null; /** divisions apart (null when ours is not known) */ gap: number | null }
export interface CheckReport { checkedAt: string; rows: CheckRow[]; failed: string[]; agree: number; differ: number; ratings?: { read: number; held: number; elsewhere: RatedElsewhere[] } }

const decode = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;|&#8217;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const caps = (t: string) => (t === t.toUpperCase() ? t.toLowerCase().replace(/(^|[\s'.-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : t);
const title = (d: string) => d.toLowerCase().replace(/(^|\s)\w/g, (x) => x.toUpperCase());

export const WBA_CHAMPIONS = "https://www.wbaboxing.com/current-wba-champions?org=world";
export const WBC_HOME = "https://wbcboxing.com/";
export const WBO_MEN = "https://wboboxing.com/male-champions/";

/** WBA: a header row per division, then a row per champion with the title held ("WBA Super World", "WBA World"; Gold, interim and in-recess are not world titles). */
export function parseWbaChampions(html: string): BodyChampion[] {
  const out: BodyChampion[] = [];
  let division = "";
  for (const m of html.matchAll(/<td colspan="4"><span class="text-uppercase">([^<]+)<\/span>|<a href="https:\/\/www\.wbaboxing\.com\/wba-boxer-profile\/\?id=\d+" class="text-blue">([^<]+)<\/a>[\s\S]*?<p class="small text-uppercase"[^>]*>([^<]+)<\/p>/g)) {
    if (m[1]) { division = title(m[1].trim()); continue; }
    const held = m[3].trim();
    if (!division || !/^WBA (?:Super )?World$/i.test(held)) continue;
    out.push({ org: "WBA", division, name: caps(decode(m[2])), title: /super/i.test(held) ? "Super champion" : "World champion", page: WBA_CHAMPIONS });
  }
  return out;
}

const WBC_DIVISIONS: Record<string, string> = {
  completo: "Heavyweight", bridger: "Bridgerweight", crucero: "Cruiserweight", semicompleto: "Light Heavyweight", supermedio: "Super Middleweight", medio: "Middleweight",
  superwelter: "Super Welterweight", welter: "Welterweight", superligero: "Super Lightweight", ligero: "Lightweight", superpluma: "Super Featherweight", pluma: "Featherweight",
  supergallo: "Super Bantamweight", gallo: "Bantamweight", supermosca: "Super Flyweight", mosca: "Flyweight", minimosca: "Light Flyweight", paja: "Minimumweight",
};
/** WBC: the champions strip on its home page, a link per men's division ("ratings/varonil/<division>/") with the champion's name and the division in Spanish. */
export function parseWbcChampions(html: string): BodyChampion[] {
  const out: BodyChampion[] = [];
  for (const m of html.matchAll(/<a href="https:\/\/wbcboxing\.com\/ratings\/varonil\/([a-z]+)\/" class="champions-marquee__item">([\s\S]*?)<\/a>/g)) {
    const division = WBC_DIVISIONS[m[1]];
    if (!division) continue;
    const text = decode(m[2]);
    const name = text.replace(new RegExp(`\\s+${m[1]}$`, "i"), "").trim();
    if (!name || out.some((c) => c.division === division)) continue;
    out.push({ org: "WBC", division, name: /^vacante?$/i.test(name) ? null : name, title: "World champion", page: WBC_HOME });
  }
  return out;
}

const WBO_DIVISIONS: Record<string, string> = {
  "HEAVYWEIGHT": "Heavyweight", "JR. HEAVYWEIGHT": "Cruiserweight", "LT. HEAVYWEIGHT": "Light Heavyweight", "SUP. MIDDLEWEIGHT": "Super Middleweight", "MIDDLEWEIGHT": "Middleweight",
  "JR. MIDDLEWEIGHT": "Super Welterweight", "WELTERWEIGHT": "Welterweight", "JR. WELTERWEIGHT": "Super Lightweight", "LIGHTWEIGHT": "Lightweight", "JR. LIGHTWEIGHT": "Super Featherweight",
  "FEATHERWEIGHT": "Featherweight", "JR. FEATHERWEIGHT": "Super Bantamweight", "BANTAMWEIGHT": "Bantamweight", "JR. BANTAMWEIGHT": "Super Flyweight", "FLYWEIGHT": "Flyweight",
  "JR. FLYWEIGHT": "Light Flyweight", "MINI-FLYWEIGHT": "Minimumweight",
};
/** WBO: a card per division with the weight ("175 LBS"), the division ("LT. HEAVYWEIGHT") and the champion, or VACANT; an interim champion's card is skipped. */
export function parseWboChampions(html: string): BodyChampion[] {
  const out: BodyChampion[] = [];
  for (const card of html.split(/data-bs-toggle="modal" data-bs-target="#/).slice(1)) {
    const text = decode(card.slice(0, card.search(/Fighter Profile/) > 0 ? card.search(/Fighter Profile/) : 4000));
    const m = text.match(/\b(INTERIM\s+)?(?:over\s+)?\d+\s+LBS\s+((?:JR\.|LT\.|SUP\.)\s+)?(HEAVYWEIGHT|MIDDLEWEIGHT|WELTERWEIGHT|LIGHTWEIGHT|FEATHERWEIGHT|BANTAMWEIGHT|FLYWEIGHT|MINI-FLYWEIGHT)\s+(.+)$/i);
    if (!m || m[1]) continue;
    const division = WBO_DIVISIONS[`${(m[2] ?? "").toUpperCase()}${m[3].toUpperCase()}`.trim()];
    if (!division || out.some((c) => c.division === division)) continue;
    const name = caps(m[4].trim());
    out.push({ org: "WBO", division, name: /^vacant$/i.test(name) ? null : name, title: "World champion", page: WBO_MEN });
  }
  return out;
}

/** Each body on its own: one that fails leaves the others. */
export async function readBodyChampions(get: (url: string) => Promise<string>, log: (m: string) => void = () => {}): Promise<{ found: BodyChampion[]; failed: string[] }> {
  const found: BodyChampion[] = [], failed: string[] = [];
  for (const [label, url, parse] of [["WBA", WBA_CHAMPIONS, parseWbaChampions], ["WBC", WBC_HOME, parseWbcChampions], ["WBO", WBO_MEN, parseWboChampions]] as const) {
    try { const x = parse(await get(url)); if (x.length < 10) throw new Error(`only ${x.length} divisions read (the page may have changed shape)`); found.push(...x); log(`${label}: ${x.length} champions`); }
    catch (e) { failed.push(`${label}: ${(e as Error).message}`); log(`${label}: ${(e as Error).message}`); }
  }
  return { found, failed };
}

const same = (a: string, b: string) => sameName(a, b) || romaKey(a) === romaKey(b) || (() => {
  // Dmitrii / Dmitry, Stephanie Pineiro / Pineiro Aquino: the same surname and first names that start alike
  const x = romaKey(a).split(" "), y = romaKey(b).split(" ");
  return x.length >= 2 && y.length >= 2 && (x.at(-1) === y.at(-1) || x.includes(y.at(-1)!) || y.includes(x.at(-1)!)) && x[0].slice(0, 4) === y[0].slice(0, 4);
})();

/** Compares the bodies' champions with the current reigns we hold, division by division. Pure apart from reading `title_reigns`. */
export function compareChampions(main: DatabaseSync, found: BodyChampion[], failed: string[] = [], now = new Date().toISOString()): CheckReport {
  const reigns = main.prepare("SELECT org, division, name, status, start_date FROM title_reigns WHERE current = 1 AND instr(source, '_female_') = 0").all() as { org: string; division: string; name: string; status: string | null; start_date: string | null }[];
  const rows: CheckRow[] = [];
  const keys = new Set(found.map((c) => `${c.org}|${c.division}`));
  for (const key of keys) {
    const [org, division] = key.split("|");
    const body = found.filter((c) => c.org === org && c.division === division);
    const ours = reigns.filter((r) => r.org === org && r.division === division).map((r) => ({ name: r.name, status: r.status, since: r.start_date }));
    const named = body.filter((b) => b.name);
    // they agree when every champion the body names is one of ours, and (a vacant title) when we hold no current reign either
    const agree = named.length ? named.every((b) => ours.some((o) => same(o.name, b.name!))) && ours.every((o) => named.some((b) => same(o.name, b.name!))) : !ours.length;
    const note = !named.length && ours.length ? "the body shows the title vacant" : !ours.length ? "we hold no current reign" : undefined;
    rows.push({ org, division, body: body.map((b) => ({ name: b.name, title: b.title })), ours, agree, page: body[0].page, ...(note && !agree ? { note } : {}) });
  }
  rows.sort((a, b) => Number(a.agree) - Number(b.agree) || a.org.localeCompare(b.org) || a.division.localeCompare(b.division));
  return { checkedAt: now, rows, failed, agree: rows.filter((r) => r.agree).length, differ: rows.filter((r) => !r.agree).length };
}

export const checkPath = (accounts: string) => path.join(path.dirname(accounts), "champions-check.json");
export function saveReport(file: string, r: CheckReport) { const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(r, null, 1)); fs.renameSync(tmp, file); }
export function loadReport(file: string): CheckReport | null { try { return JSON.parse(fs.readFileSync(file, "utf8")) as CheckReport; } catch { return null; } }

/** Round 247 (option 4): a WBC ratings page, the rated fighters in order ("1." Francisco Rodriguez Jr.). */
export function parseWbcRatings(html: string): { rank: number; name: string }[] {
  const out: { rank: number; name: string }[] = [];
  for (const m of html.matchAll(/<td class="ratings-archive__col-num">\s*(\d+)\.?\s*<\/td>\s*<td class="ratings-archive__col-boxer">\s*<span class="ratings-archive__boxer-name">([^<]+)<\/span>/g))
    out.push({ rank: Number(m[1]), name: decode(m[2]) });
  return out;
}
export const wbcRatingsUrl = (slug: string) => `https://wbcboxing.com/ratings/varonil/${slug}/`;
export async function readWbcRatings(get: (url: string) => Promise<string>): Promise<{ ratings: { division: string; rank: number; name: string }[]; failed: string[] }> {
  const ratings: { division: string; rank: number; name: string }[] = [], failed: string[] = [];
  for (const [slug, division] of Object.entries(WBC_DIVISIONS)) {
    try { const r = parseWbcRatings(await get(wbcRatingsUrl(slug))); if (!r.length) throw new Error("no fighters read"); ratings.push(...r.map((x) => ({ ...x, division }))); }
    catch (e) { failed.push(`WBC ratings, ${division}: ${(e as Error).message}`); }
  }
  return { ratings, failed };
}
const ORDER = ["Minimumweight", "Light Flyweight", "Flyweight", "Super Flyweight", "Bantamweight", "Super Bantamweight", "Featherweight", "Super Featherweight", "Lightweight",
  "Super Lightweight", "Welterweight", "Super Welterweight", "Middleweight", "Super Middleweight", "Light Heavyweight", "Cruiserweight", "Heavyweight"];
/** How many divisions apart; the WBC's bridgerweight (between cruiser and heavy) is neither apart from those two, as we file its fighters under one of them. */
export function divisionGap(wbc: string, ours: string | null): number | null {
  const o = ours ? normalizeDivision(ours) : null;
  if (!o || !ORDER.includes(o)) return null;
  if (/bridger/i.test(wbc)) return ["Cruiserweight", "Heavyweight"].includes(o) ? 0 : Math.min(...["Cruiserweight", "Heavyweight"].map((d) => Math.abs(ORDER.indexOf(d) - ORDER.indexOf(o))));
  const w = normalizeDivision(wbc);
  return w && ORDER.includes(w) ? Math.abs(ORDER.indexOf(w) - ORDER.indexOf(o)) : null;
}

/** The WBC's rated fighters we hold (active in the last four years), and those we give another division. Report only. */
export function compareRatings(main: DatabaseSync, ratings: { division: string; rank: number; name: string }[], today = new Date().toISOString().slice(0, 10)): NonNullable<CheckReport["ratings"]> {
  const held = readHeld(main), idx = nameIndex(held);
  const wc = new Map((main.prepare("SELECT id, weight_class, slug FROM boxers").all() as { id: number; weight_class: string | null; slug: string | null }[]).map((r) => [r.id, r]));
  const elsewhere: RatedElsewhere[] = [];
  let n = 0;
  const seen = new Set<number>();
  for (const r of ratings) {
    const b = heldBoxer(held, r.name, today, idx);
    if (!b) continue;
    n++;
    const ours = wc.get(b.id);
    // rated in two divisions (a fighter moving up): judged by the first one met; WBC_DIVISIONS runs heaviest first
    if (seen.has(b.id)) continue;
    seen.add(b.id);
    const gap = divisionGap(r.division, ours?.weight_class ?? null);
    if (gap !== 0) elsewhere.push({ name: b.name, slug: ours?.slug ?? null, wbcDivision: r.division, wbcRank: r.rank, ours: ours?.weight_class ?? null, gap });
  }
  // the widest gaps first: a fighter three divisions off is more likely our mistake than a move
  elsewhere.sort((a, b) => (b.gap ?? 99) - (a.gap ?? 99) || a.wbcRank - b.wbcRank);
  return { read: ratings.length, held: n, elsewhere };
}

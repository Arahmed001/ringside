import { romaKey } from "../names/roma";
import { groupOf } from "./group-key";
import { slugify } from "../slug";
import type { DatabaseSync } from "node:sqlite";
import { normalizeDivision } from "../divisions";
import { divisionOf, readHeld, sameName } from "./fights";
import { placeOf } from "./history";
import type { ApplyOutcome, Change, WatchContext, WatchResult, WatchSource } from "./types";

/**
 * Round 238 (the owner, 2026-12-22: "don't just stick to the vendor listing, scrape and find fights online too"): coming fights from two public schedules,
 * Boxing News 24's fight schedule (whole cards: main event, undercard, rounds, division) and the BBC Sport boxing calendar (one line per fight, month by month).
 * The vendor's plan brought no card after 19 December. A fight is proposed only between two boxers we hold, each named once (no namesake), who have fought
 * in the last four years; an approved fight writes its card (when none is held) and the fight as scheduled, with no result. When the vendor brings the fight,
 * or three days after its date, the copy written here is taken away (dropOnlineFixtures, called by every vendor update): results stay the vendor's.
 * Read with an honest User-Agent; a page that refuses (403) is not worked around.
 */
export const FIXTURES_SOURCE_ID = "online:fixtures";
export const ONLINE_PREFIX = "online:";
export const ONLINE_EVENT_PREFIX = "online:event:";
export const ONLINE_BOUT_PREFIX = "online:bout:";
/** round 242: a fighter on a schedule we held nothing of, made with the fight */
export const ONLINE_BOXER_PREFIX = "online:boxer:";
/** days after its date a fight written here, with no result, is taken away */
export const STALE_DAYS = 3;
const BN24 = "https://www.boxingnews24.com/boxing-schedule/";
const BBC = (month: string) => `https://www.bbc.co.uk/sport/boxing/calendar/${month}`;

export interface Fixture { /** place on its card as the page lists it (the main event first) */ order?: number; a: string; b: string; date: string; rounds: number | null; division: string | null; detail: string | null; card: string; cardKey: string; venue: string | null; source: "Boxing News 24" | "BBC Sport"; url: string }

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const decode = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&#0?39;|&#x27;|&rsquo;|&#8217;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;|&#160;/g, " ").replace(/&#8211;|&ndash;/g, "-").replace(/\s+/g, " ").trim();
const slug = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** "12-round bout, heavyweights" -> 12, Heavyweight; "WBO Global super flyweight title" -> null, Super Flyweight */
export function readDetail(detail: string | null): { rounds: number | null; division: string | null } {
  const d = (detail ?? "").toLowerCase();
  const r = d.match(/\b(\d{1,2})[- ]rounds?\b/);
  const rounds = r && +r[1] >= 3 && +r[1] <= 15 ? +r[1] : null;
  let division: string | null = null;
  const words = d.replace(/\b(women'?s|interim|vacant|title|titles|belt|championship)\b/g, " ").split(/[,;]| for | and /);
  for (const part of words) {
    const m = part.match(/((?:junior|super|light|cruiser|bridger|minimum|mini|atom|straw|fly|bantam|feather|welter|middle|heavy|light)\s*)*(?:fly|bantam|feather|light|welter|middle|cruiser|bridger|heavy|straw|minimum|atom)weights?\b|cruiserweights?|bridgerweights?/);
    if (!m) continue;
    const hit = normalizeDivision(m[0].replace(/s$/, "").trim()) ?? (/bridgerweight/.test(m[0]) ? "Bridgerweight" : null);
    if (hit) { division = hit; break; }
  }
  return { rounds, division };
}

/** Boxing News 24's schedule: one <article class="rs-card"> per card, its date, main event, venue and detail, and an undercard list. */
export function parseBn24(html: string, url = BN24): Fixture[] {
  const out: Fixture[] = [];
  for (const m of html.matchAll(/<article class="rs-card">([\s\S]*?)<\/article>/g)) {
    const s = m[1];
    const date = s.match(/<time datetime="(\d{4}-\d{2}-\d{2})"/)?.[1];
    const main = s.match(/<h3>([\s\S]*?)<\/h3>/)?.[1];
    if (!date || !main) continue;
    const card = decode(main);
    const venue = decode(s.match(/<p class="rs-venue">([\s\S]*?)<\/p>/)?.[1] ?? "") || null;
    const add = (fight: string, detail: string | null) => {
      const sides = decode(fight).split(/\s+vs\.?\s+/i);
      if (sides.length !== 2 || !sides[0] || !sides[1]) return;
      out.push({ order: out.filter((x) => x.cardKey === `${date}:${slug(card)}`).length, a: sides[0], b: sides[1], date, ...readDetail(detail), detail, card, cardKey: `${date}:${slug(card)}`, venue, source: "Boxing News 24", url });
    };
    add(main, decode(s.match(/<p class="rs-main-detail">([\s\S]*?)<\/p>/)?.[1] ?? "") || null);
    const under = s.match(/<details class="rsd-undercard">([\s\S]*?)<\/details>/)?.[1] ?? "";
    for (const li of under.matchAll(/<li>\s*<h4>([\s\S]*?)<\/h4>(?:\s*<p>([\s\S]*?)<\/p>)?/g)) add(li[1], li[2] ? decode(li[2]) : null);
  }
  return out;
}

/** One BBC calendar month: a card per fight ("Jose Luis Navarro Jr.-Kamil Kuzdzien"), its UK day, venue, UK time and the show it is on. The two names
 * are joined by a hyphen, which a name can have too: every split is kept (as `a|b` pairs joined by "||") for the matching to choose from. */
export function parseBbc(html: string, month: string, url = BBC(month)): Fixture[] {
  const out: Fixture[] = [];
  const year = +month.slice(0, 4);
  for (const m of html.matchAll(/<span class="visually-hidden[^"]*">(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day (\d{1,2}) ([A-Z][a-z]+)<\/span>[\s\S]*?<ul role="list"[^>]*data-tournament-id="([^"]*)"[^>]*>([\s\S]*?)<\/ul>/g)) {
    const mon = MONTHS.indexOf(m[2].toLowerCase());
    if (mon < 0) continue;
    const lis = [...m[4].matchAll(/<li class="[^"]*?(EventName|VenueName|Secondary)[^"]*">([\s\S]*?)<\/li>/g)].map((x) => ({ k: x[1], v: decode(x[2]) }));
    const name = lis.find((x) => x.k === "EventName")?.v;
    if (!name || /\bcancell?ed\b/i.test(lis.map((x) => x.v).join(" "))) continue;
    const venue = lis.find((x) => x.k === "VenueName")?.v ?? null;
    const secondary = lis.filter((x) => x.k === "Secondary").map((x) => x.v);
    const time = secondary.find((x) => /^\d{2}:\d{2}$/.test(x));
    const show = secondary.find((x) => !/^\d{2}:\d{2}$/.test(x)) ?? name;
    // the BBC gives UK time: a fight before 08:00 in the UK is the night before where it is fought (the Americas)
    const d = new Date(Date.UTC(mon === 0 && month.endsWith("-12") ? year + 1 : year, mon, +m[1]));
    if (time && +time.slice(0, 2) < 8) d.setUTCDate(d.getUTCDate() - 1);
    const date = d.toISOString().slice(0, 10);
    const parts = name.split("-");
    const splits = parts.slice(1).map((_, i) => `${parts.slice(0, i + 1).join("-").trim()}|${parts.slice(i + 1).join("-").trim()}`);
    out.push({ a: splits.join("||"), b: "", date, rounds: null, division: null, detail: show.includes(":") ? show.split(":").slice(1).join(":").trim() || null : null, card: show.split(":")[0].trim(), cardKey: `${date}:${slug(m[3].split(":").pop() ?? show)}`, venue, source: "BBC Sport", url });
  }
  return out;
}

type Held = ReturnType<typeof readHeld>;
type Boxer = Held["boxers"][number];

/** The one held boxer a name is, among those who fought in the four years before the date; null when none or more than one. */
export function heldBoxer(h: Held, name: string, date: string, byName = nameIndex(h)): Boxer | null {
  const key = fold(name);
  const words = key.split(" ").filter((w) => w.length > 1);
  const seen = new Set<Boxer>();
  for (const w of words.slice(-2)) for (const b of byName.get(w) ?? []) seen.add(b);
  const recent = (b: Boxer) => (h.byBoxer.get(b.id) ?? []).some((x) => x.status !== "cancelled" && Math.abs(Date.parse(x.date) - Date.parse(date)) <= 4 * 365.25 * 86400000);
  const fits = [...seen].filter((b) => [b.name, ...b.aliases].some((n) => sameName(n, name)) && recent(b));
  if (fits.length) return fits.length === 1 ? fits[0] : null;
  // round 247: a Japanese name spelled another way (Kenshin Ohshima / Oshima, Jyunya / Junya): the whole name the same once long vowels are folded
  const rk = romaKey(name);
  const near = new Set<Boxer>();
  for (const w of rk.split(" ").filter((x) => x.length > 1).slice(-2)) for (const b of byName.get(`~${w}`) ?? []) near.add(b);
  const close = [...near].filter((b) => [b.name, ...b.aliases].some((n) => romaKey(n) === rk) && recent(b));
  return close.length === 1 ? close[0] : null;
}
/** Levenshtein distance, for first names spelled two ways (Vasiliy / Vasyl, Zhanibek / Janibek). */
export function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
/** When the other side is a held boxer named exactly: the one held boxer with the same surname, active in the four years, whose first name is spelled
 * close (two letters at most, or one name starting the other); null when none or more than one. */
export function closeBoxer(h: Held, name: string, date: string, byName = nameIndex(h)): Boxer | null {
  const w = fold(name).split(" ").filter((x) => !["jr", "sr", "ii", "iii"].includes(x));
  if (w.length < 2) return null;
  const last = w.at(-1)!, first = w[0];
  const recent = (b: Boxer) => (h.byBoxer.get(b.id) ?? []).some((x) => x.status !== "cancelled" && Math.abs(Date.parse(x.date) - Date.parse(date)) <= 4 * 365.25 * 86400000);
  const fits = new Set((byName.get(last) ?? []).filter((b) => recent(b) && [b.name, ...b.aliases].some((n) => {
    const v = fold(n).split(" ").filter((x) => !["jr", "sr", "ii", "iii"].includes(x));
    return v.length >= 2 && v.at(-1) === last && Math.min(v[0].length, first.length) >= 4 && (editDistance(v[0], first) <= 2 || (v[0].slice(0, 3) === first.slice(0, 3) && editDistance(v[0], first) <= 3));
  })));
  return fits.size === 1 ? [...fits][0] : null;
}
/** Round 242: a name to make a profile from: two to four words of letters, none of them one of ours (any era, any alias), and no placeholder. */
const newName = (n: string, known: Set<string>) => {
  const t = n.trim().replace(/\s+/g, " ");
  return /^\p{Lu}[\p{L}.'’-]*(?: (?:\p{Lu}[\p{L}.'’-]*|de|la|del|da|dos|van|von|der|di|le|el|bin|ibn)){1,3}$/u.test(t) && !/\b(?:tba|tbc|tbd|opponent|winner|loser)\b/i.test(t) && !known.has(fold(t));
};
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/['’‘`]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
export function nameIndex(h: Held): Map<string, Boxer[]> {
  const m = new Map<string, Boxer[]>();
  for (const b of h.boxers) for (const n of [b.name, ...b.aliases]) {
    for (const w of fold(n).split(" ").slice(-2)) if (w.length > 1) (m.get(w) ?? m.set(w, []).get(w)!).push(b);
    for (const w of romaKey(n).split(" ").slice(-2)) if (w.length > 1) (m.get(`~${w}`) ?? m.set(`~${w}`, []).get(`~${w}`)!).push(b); // round 247
  }
  return m;
}

export interface FixtureCard { key: string; name: string; date: string; venue: string | null }
interface Matched { f: Fixture; red: Boxer; blue: Boxer; spelled: string[]; /** round 242: the side no fighter of ours carries, of any era: a profile to make */ fresh?: Boxer }

/** Reads both schedules (each on its own: one that fails leaves the other) and matches the fights to held boxers. */
export async function readFixtures(ctx: Pick<WatchContext, "log"> & { fetchText?: (url: string) => Promise<string>; today?: string; months?: number }): Promise<{ fixtures: Fixture[]; failed: string[] }> {
  const get = ctx.fetchText ?? fetchText;
  const today = ctx.today ?? new Date().toISOString().slice(0, 10);
  const fixtures: Fixture[] = [], failed: string[] = [];
  try { const f = parseBn24(await get(BN24)); if (!f.length) throw new Error("no fights read (the page may have changed shape)"); fixtures.push(...f); ctx.log(`Boxing News 24: ${f.length} fights`); }
  catch (e) { failed.push(`Boxing News 24: ${(e as Error).message}`); }
  const d = new Date(`${today}T00:00:00Z`);
  for (let i = 0; i < (ctx.months ?? 4); i++) {
    const month = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + i, 1)).toISOString().slice(0, 7);
    try { const f = parseBbc(await get(BBC(month)), month); fixtures.push(...f); ctx.log(`BBC Sport ${month}: ${f.length} fights`); }
    catch (e) { failed.push(`BBC Sport ${month}: ${(e as Error).message}`); }
  }
  return { fixtures, failed };
}

export const userAgent = () => `RingsideFixtures/0.1 (+${process.env.RESEARCH_CONTACT || "https://ringsidedb.app"})`;
async function fetchText(url: string): Promise<string> {
  const r = await fetch(url, { headers: { "user-agent": userAgent(), accept: "text/html" }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  await new Promise((res) => setTimeout(res, 1500));
  return r.text();
}

/** The proposals: each fight between two held boxers, after today, that no card held already has (the vendor's or one written here before). */
export function fixtureChanges(main: DatabaseSync, fixtures: Fixture[], today: string): { changes: Change[]; refused: { scope: string; reason: string }[]; compared: number } {
  const h = readHeld(main);
  const idx = nameIndex(h);
  const known = new Set(h.boxers.flatMap((b) => [b.name, ...b.aliases].map(fold)));
  const freshIds = new Map<string, number>();
  const refusedBy = new Map<string, number>();
  const refuse = (why: string) => refusedBy.set(why, (refusedBy.get(why) ?? 0) + 1);
  const matched: Matched[] = [];
  for (const f of fixtures) {
    if (f.date <= today) continue;
    const pairs = f.b ? [[f.a, f.b]] : f.a.split("||").map((x) => x.split("|"));
    if (pairs.some((p) => p.some((n) => /^(tba|tbc|tbd|opponent tba)$/i.test(n.trim())))) { refuse("an opponent still to be named"); continue; }
    const spelled: string[] = [];
    // a side not named exactly may be found spelled close, only when the other side is named exactly (one guess per fight at most)
    const side = (n: string, other: string) => heldBoxer(h, n, f.date, idx) ?? (heldBoxer(h, other, f.date, idx) ? (() => { const c = closeBoxer(h, n, f.date, idx); if (c) spelled.push(`"${n}" read as ${c.name}`); return c; })() : null);
    const found = pairs.map(([a, b]) => ({ a, b, red: side(a, b), blue: side(b, a) })).filter((x) => x.red && x.blue && x.red.id !== x.blue.id);
    if (found.length !== 1 && pairs.length === 1) {
      // round 242: one side ours, named exactly, and the other a full name no fighter of ours carries, of any era (not one spelled close): the fight comes with a profile for them
      const [a, b] = pairs[0];
      const held = heldBoxer(h, a, f.date, idx) ?? heldBoxer(h, b, f.date, idx);
      const other = held && heldBoxer(h, a, f.date, idx) ? b : a;
      if (held && !heldBoxer(h, other, f.date, idx) && newName(other, known) && !closeBoxer(h, other, f.date, idx)) {
        const ext = `${ONLINE_BOXER_PREFIX}${slugify(other.trim())}`;
        if (!freshIds.has(ext)) freshIds.set(ext, -1 - freshIds.size); // the same new fighter on both schedules is one
        const fresh: Boxer = { id: freshIds.get(ext)!, ext, name: other.trim().replace(/\s+/g, " "), aliases: [], nickname: null, title: null };
        const isA = other === a;
        matched.push({ f: { ...f, a, b }, red: isA ? fresh : held, blue: isA ? held : fresh, spelled: [], fresh });
        continue;
      }
    }
    if (found.length !== 1) { refuse(pairs.length && pairs.every(([a, b]) => heldBoxer(h, a, f.date, idx) || heldBoxer(h, b, f.date, idx)) ? "only one of the two is a boxer we hold (or is named by more than one)" : "neither boxer is one we hold (or each is named by more than one)"); continue; }
    matched.push({ f: { ...f, a: found[0].a, b: found[0].b }, red: found[0].red!, blue: found[0].blue!, spelled: spelled.filter((x) => x.startsWith(`"${found[0].a}"`) || x.startsWith(`"${found[0].b}"`)) });
  }
  // one fight told by both schedules (dates a day apart at most) is one proposal; Boxing News 24 gives the card, rounds and division
  const byPair = new Map<string, Matched[]>();
  for (const m of matched) { const k = [m.red.id, m.blue.id].sort((x, y) => x - y).join("-"); (byPair.get(k) ?? byPair.set(k, []).get(k)!).push(m); }
  const changes: Change[] = [];
  const cards = new Map<string, FixtureCard>(); // BBC show -> the Boxing News 24 card it shares a fight with
  for (const group of byPair.values()) {
    const bn = group.find((x) => x.f.source === "Boxing News 24"), bbc = group.find((x) => x.f.source === "BBC Sport");
    if (bn && bbc && Math.abs(Date.parse(bn.f.date) - Date.parse(bbc.f.date)) <= 86400000) cards.set(bbc.f.cardKey, { key: bn.f.cardKey, name: bn.f.card, date: bn.f.date, venue: bn.f.venue });
  }
  const done = new Set<string>();
  for (const group of byPair.values()) {
    const best = group.find((x) => x.f.source === "Boxing News 24") ?? group[0];
    const { f, red, blue } = best;
    const key = `sched|${f.date}|${red.ext}|${blue.ext}`;
    if (done.has(key)) continue;
    done.add(key);
    const near = (x: Boxer, days: number) => (h.byBoxer.get(x.id) ?? []).filter((q) => q.status !== "cancelled" && Math.abs(Date.parse(q.date) - Date.parse(f.date)) <= days * 86400000);
    const ours = (q: { x: string | null }) => (q.x ?? "").startsWith(ONLINE_PREFIX);
    if (near(red, 3).some((q) => !ours(q) && (q.r === blue.id || q.u === blue.id))) { refuse("the vendor already has the fight"); continue; }
    if (near(red, 1).some((q) => !ours(q)) || near(blue, 1).some((q) => !ours(q))) { refuse("one of them has another fight held that night"); continue; }
    if (near(red, 3).some((q) => ours(q) && (q.r === blue.id || q.u === blue.id) && q.date === f.date)) continue; // written here already
    const card = f.source === "BBC Sport" ? cards.get(f.cardKey) ?? { key: f.cardKey, name: f.card, date: f.date, venue: f.venue } : { key: f.cardKey, name: f.card, date: f.date, venue: f.venue };
    const fresh = group.find((x) => x.fresh)?.fresh;
    const ourSide = fresh ? (red === fresh ? blue : red) : null;
    const division = f.division ?? (group.map((x) => x.f.division).find(Boolean) ?? null) ?? (ourSide ? divisionOf(h, ourSide, ourSide, f.date) : divisionOf(h, red, blue, f.date));
    const rounds = f.rounds ?? group.map((x) => x.f.rounds).find((x) => x != null) ?? null;
    // every fight we show has its scheduled rounds (as the Wikipedia fights, round 223): a fight neither schedule gives them for waits until one does
    if (rounds == null) { refuse("no scheduled rounds given yet"); continue; }
    const sources = [...new Set(group.map((x) => x.f.source))];
    changes.push({
      kind: "fight_scheduled", targetKey: key,
      label: `${red.name} v ${blue.name}, ${f.date} (${card.name})`,
      old: null,
      new: { date: f.date, red: red.name, blue: blue.name, card: card.name, venue: card.venue, division, rounds },
      evidence: {
        sources, lines: group.map((x) => `${x.f.source}: "${x.f.a} vs. ${x.f.b}"${x.f.detail ? `, ${x.f.detail}` : ""} (${x.f.date})`), urls: [...new Set(group.map((x) => x.f.url))],
        corroboration: sources.length > 1 ? "both schedules" : "one schedule",
        ...(fresh && ourSide ? { newFighter: { name: fresh.name, opponent: ourSide.name } } : {}),
        spelled: [...new Set(group.flatMap((x) => x.spelled))],
        // the site bills a card's fights from the highest position down (lib/world.ts): the schedule's main event highest, a fight only the BBC lists below those
        apply: { order: f.source === "Boxing News 24" ? 100 - (f.order ?? 50) : 40 - (f.order ?? 0), eventExternalId: `${ONLINE_EVENT_PREFIX}${card.key}`, card: card.name, date: card.date, venue: card.venue, redExternalId: red.ext, blueExternalId: blue.ext, division, rounds, fightDate: f.date , ...(fresh && ourSide ? { newBoxer: { externalId: fresh.ext, name: fresh.name, opponentExternalId: ourSide.ext } } : {})},
      },
    });
  }
  return { changes, refused: [...refusedBy].map(([reason, n]) => ({ scope: "fixtures", reason: `${n}: ${reason}` })), compared: fixtures.length };
}

/** Writes one approved coming fight, and its card when none is held. Refused once the date has passed, or when the vendor has the fight by now. */
export function applyFixture(main: DatabaseSync, p: { kind: string; evidence: unknown }, today = new Date().toISOString().slice(0, 10)): ApplyOutcome {
  const a = ((p.evidence ?? {}) as { apply?: { order?: number; eventExternalId?: string; card?: string; date?: string; venue?: string | null; redExternalId?: string; blueExternalId?: string; division?: string | null; rounds?: number | null; fightDate?: string } }).apply;
  if (p.kind !== "fight_scheduled" || !a?.rounds || !a?.eventExternalId?.startsWith(ONLINE_EVENT_PREFIX) || !a.card || !/^\d{4}-\d{2}-\d{2}$/.test(a.date ?? "") || !a.redExternalId || !a.blueExternalId) return { ok: false, error: "bad_proposal" };
  const date = a.fightDate ?? a.date!;
  const ext = `${ONLINE_BOUT_PREFIX}${date}:${a.redExternalId}:${a.blueExternalId}`;
  if (main.prepare("SELECT 1 x FROM bouts WHERE external_id = ?").get(ext)) return { ok: true, changed: false };
  if (date <= today) return { ok: false, error: "stale" };
  const id = (x: string) => (main.prepare("SELECT id FROM boxers WHERE external_id = ?").get(x) as { id: number } | undefined)?.id;
  // round 242: a fighter we held nothing of comes with the fight: a profile with the name, made once; refused if one of ours carries the name by now (the vendor brought them)
  const nb = (p.evidence as { apply?: { newBoxer?: { externalId?: string; name?: string; opponentExternalId?: string } } }).apply?.newBoxer;
  if (nb) {
    if (!nb.externalId?.startsWith(ONLINE_BOXER_PREFIX) || !nb.name || ![a.redExternalId, a.blueExternalId].includes(nb.externalId)) return { ok: false, error: "bad_proposal" };
    if (!id(nb.externalId)) {
      const k = fold(nb.name);
      const theirs = (main.prepare("SELECT name, aliases FROM boxers WHERE external_id NOT LIKE ?").all(`${ONLINE_BOXER_PREFIX}%`) as { name: string; aliases: string | null }[])
        .some((b) => [b.name, ...(b.aliases ? (JSON.parse(b.aliases) as string[]) : [])].some((x) => fold(x) === k));
      if (theirs) return { ok: false, error: "stale" };
      if (date <= today) return { ok: false, error: "stale" };
      const cols = new Set((main.prepare("PRAGMA table_info(boxers)").all() as { name: string }[]).map((c) => c.name));
      const opp = cols.has("sex") ? main.prepare("SELECT sex FROM boxers WHERE external_id = ?").get(nb.opponentExternalId ?? "") as { sex: string | null } | undefined : undefined;
      const base = slugify(nb.name) || "boxer";
      let slug = base, n = 2;
      while (main.prepare("SELECT 1 x FROM boxers WHERE slug = ?").get(slug)) slug = `${base}-${n++}`;
      // the same sex as the opponent (a schedule's fight is between two of one sex), active, in the fight's division; nothing else is known (no country from where they fight)
      const put: [string, string | number | null][] = [["external_id", nb.externalId], ["slug", slug], ["name", nb.name], ["sex", opp?.sex ?? null], ["active", 1], ["weight_class", a.division ?? null]];
      const have = put.filter(([c]) => cols.has(c));
      main.prepare(`INSERT INTO boxers (${have.map(([c]) => c).join(", ")}) VALUES (${have.map(() => "?").join(",")})`).run(...have.map(([, v]) => v));
    }
  }
  const red = id(a.redExternalId), blue = id(a.blueExternalId);
  if (!red || !blue) return { ok: false, error: "gone" };
  const near = main.prepare(`SELECT b.red_id r, b.blue_id u, b.external_id x FROM bouts b JOIN events e ON e.id = b.event_id WHERE (b.red_id IN (?, ?) OR b.blue_id IN (?, ?)) AND COALESCE(b.status, '') <> 'cancelled'
    AND ABS(julianday(e.date) - julianday(?)) <= ?`);
  const others = (near.all(red, blue, red, blue, date, 3) as { r: number; u: number; x: string | null }[]);
  if (others.some((q) => !(q.x ?? "").startsWith(ONLINE_PREFIX) && ((q.r === red && q.u === blue) || (q.r === blue && q.u === red)))) return { ok: false, error: "stale" };
  if ((near.all(red, blue, red, blue, date, 1) as { x: string | null }[]).some((q) => !(q.x ?? "").startsWith(ONLINE_PREFIX))) return { ok: false, error: "stale" };
  // the same two on another date written here before (the fight was moved): that copy goes
  for (const q of others) if ((q.x ?? "").startsWith(ONLINE_BOUT_PREFIX) && ((q.r === red && q.u === blue) || (q.r === blue && q.u === red))) main.prepare("DELETE FROM bouts WHERE external_id = ?").run(q.x);
  if (!main.prepare("SELECT 1 x FROM events WHERE external_id = ?").get(a.eventExternalId)) {
    const place = venueOf(a.venue);
    main.prepare("INSERT INTO events (external_id, name, date, venue, city, country, status) VALUES (?,?,?,?,?,?,?)").run(a.eventExternalId, a.card, a.date!, place.venue, place.city, place.country, "scheduled");
  }
  const ev = main.prepare("SELECT id FROM events WHERE external_id = ?").get(a.eventExternalId) as { id: number };
  // the billing the schedule gives it (see `order` above)
  const position = a.order ?? ((main.prepare("SELECT MAX(position) m FROM bouts WHERE event_id = ?").get(ev.id) as { m: number | null }).m ?? -1) + 1;
  main.prepare("INSERT INTO bouts (external_id, event_id, red_id, blue_id, weight_class, rounds, position, status) VALUES (?,?,?,?,?,?,?,?)").run(ext, ev.id, red, blue, a.division ?? null, a.rounds ?? null, position, "scheduled");
  dropEmptyOnlineEvents(main);
  return { ok: true, changed: true };
}

/** "State House Forecourt, Accra, Ghana" (Boxing News 24) as the Wikipedia rows; "Mad Fight Stadium, Spain" (the BBC: venue and country) as a venue and a country. */
export function venueOf(text: string | null | undefined): { venue: string; city: string | null; country: string | null } {
  const parts = (text ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (parts.length === 2) return { venue: parts[0], city: null, country: placeOf(`x, ${parts[1]}`).country };
  const p = placeOf(text ?? undefined);
  return { venue: p.venue ?? "", city: p.city, country: p.country };
}

const dropEmptyOnlineEvents = (main: DatabaseSync) => main.prepare("DELETE FROM events WHERE external_id LIKE ? AND NOT EXISTS (SELECT 1 FROM bouts b WHERE b.event_id = events.id)").run(`${ONLINE_EVENT_PREFIX}%`);

/** After every vendor update: a coming fight written here that the vendor now has (the same two within three days), or whose date is three days gone
 * with no result, is taken away, with a card of ours left empty. Returns what went and why. */
export function dropOnlineFixtures(main: DatabaseSync, today = new Date().toISOString().slice(0, 10)): { vendor: number; past: number } {
  const vendor = main.prepare(`SELECT w.id FROM bouts w JOIN events we ON we.id = w.event_id JOIN bouts v ON v.id <> w.id AND ((v.red_id = w.red_id AND v.blue_id = w.blue_id) OR (v.red_id = w.blue_id AND v.blue_id = w.red_id))
    JOIN events ve ON ve.id = v.event_id WHERE w.external_id LIKE ? AND COALESCE(v.external_id, '') NOT LIKE ? AND COALESCE(v.status, '') <> 'cancelled' AND ABS(julianday(ve.date) - julianday(we.date)) <= 3 GROUP BY w.id`)
    .all(`${ONLINE_BOUT_PREFIX}%`, `${ONLINE_PREFIX}%`) as { id: number }[];
  for (const r of vendor) main.prepare("DELETE FROM bouts WHERE id = ?").run(r.id);
  // round 242: a profile made with a coming fight goes once one of ours carries the name (the vendor brought them, and the fight with them), or when it has no fight left
  const stubs = main.prepare("SELECT id, name FROM boxers WHERE external_id LIKE ?").all(`${ONLINE_BOXER_PREFIX}%`) as { id: number; name: string }[];
  if (stubs.length) {
    const ours = new Set((main.prepare("SELECT name, aliases FROM boxers WHERE external_id NOT LIKE ?").all(`${ONLINE_BOXER_PREFIX}%`) as { name: string; aliases: string | null }[])
      .flatMap((b) => [b.name, ...(b.aliases ? (JSON.parse(b.aliases) as string[]) : [])].map(fold)));
    for (const b of stubs) if (ours.has(fold(b.name))) main.prepare("DELETE FROM bouts WHERE (red_id = ? OR blue_id = ?) AND external_id LIKE ?").run(b.id, b.id, `${ONLINE_BOUT_PREFIX}%`);
  }
  const past = main.prepare(`DELETE FROM bouts WHERE external_id LIKE ? AND method IS NULL AND event_id IN (SELECT id FROM events WHERE julianday(?) - julianday(date) > ?)`).run(`${ONLINE_BOUT_PREFIX}%`, today, STALE_DAYS);
  dropEmptyOnlineEvents(main);
  main.prepare("DELETE FROM boxers WHERE external_id LIKE ? AND NOT EXISTS (SELECT 1 FROM bouts b WHERE b.red_id = boxers.id OR b.blue_id = boxers.id)").run(`${ONLINE_BOXER_PREFIX}%`);
  return { vendor: vendor.length, past: Number(past.changes) };
}

/** Puts the approved coming fights back after a reload (those still to come). */
export function replayFixtures(main: DatabaseSync, acc: DatabaseSync, today = new Date().toISOString().slice(0, 10)): { applied: number; alreadyThere: number; skipped: number } {
  const rows = acc.prepare("SELECT kind, evidence_json FROM proposals WHERE source = ? AND status = 'approved' AND kind = 'fight_scheduled'").all(FIXTURES_SOURCE_ID) as { kind: string; evidence_json: string | null }[];
  const out = { applied: 0, alreadyThere: 0, skipped: 0 };
  for (const r of rows) {
    const res = applyFixture(main, { kind: r.kind, evidence: JSON.parse(r.evidence_json ?? "{}") }, today);
    if (res.ok && res.changed) out.applied++; else if (res.ok) out.alreadyThere++; else out.skipped++;
  }
  return out;
}

export const fixturesSource: WatchSource = {
  id: FIXTURES_SOURCE_ID,
  label: "Coming fights (Boxing News 24 schedule, BBC Sport calendar)",
  kind: "results",
  terms: "Public schedule pages read once a night with an honest User-Agent (owner's decision 2026-12-14: scraping allowed; no bot blocks passed). Only the fight, date, card, venue, rounds and division are kept, with a link to the page. https://www.boxingnews24.com/boxing-schedule/ and https://www.bbc.co.uk/sport/boxing/calendar",
  enabled: true,
  async run(ctx: WatchContext & { fetchText?: (url: string) => Promise<string>; today?: string }): Promise<WatchResult> {
    const today = ctx.today ?? new Date().toISOString().slice(0, 10);
    const { fixtures, failed } = await readFixtures({ log: ctx.log, fetchText: ctx.fetchText, today });
    const r = fixtureChanges(ctx.main, fixtures, today);
    // a page that could not be read leaves its pending fights in place; a fight whose date has passed goes either way
    return { changes: r.changes, scope: failed.length ? [] : ["sched|"], refused: [...failed.map((reason) => ({ scope: "page", reason })), ...r.refused], compared: r.compared, retire: (k) => (k.split("|")[1] ?? "9999") <= today };
  },
  apply: (main, p) => applyFixture(main, p),
  // round 241 (the owner, 2026-12-22): a fight both schedules list, with both names exactly as held, goes on without review; one schedule only, or a name
  // matched by its spelling, still waits for a look
  autoApply: { when: (p) => groupOf(p.kind, p.targetKey, p.evidence) === "scheduled.both", note: "a fight on both schedules (the owner's choice, 2026-12-22)" },
};


import type { DatabaseSync } from "node:sqlite";
import { UK_NATIONS } from "./format";

/**
 * Round 314 (the owner's options 1-3, 2026-12-30): cards held twice. The supplier's two generations of records sometimes hold one night as two
 * cards: the Spence-Garcia undercard on one card and the main event on another, or Conwell v Garcia Perez on a card of its own beside the real one.
 * Once a card's date is put right (rounds 299-313), it can land beside its twin. Listed: two cards on the same date with a fighter in common
 * (cancelled fights count: a fight booked on a card ties the card to that night), marked by place: the same city; the same country with a name in
 * common in the cards' names (a venue held as the city: "Liverpool" and "Echo Arena" for Butler vs. Sultan); or elsewhere (a journeyman on two
 * cards on one night, in two cities: another question, one of the fights is on the wrong date or with the wrong fighter).
 * Reads only; nothing is changed. A pair listed here is a question for the owner (a fights.json moveCard, a drop/keep, or left).
 */
export type TwinCard = { id: number; ext: string | null; name: string; city: string | null; country: string | null; fights: number };
export type CardTwins = {
  date: string; a: TwinCard; b: TwinCard;
  place: "same city" | "same name" | "elsewhere";
  /** the fighters on both cards; `copy` when they meet the same opponent on both (the same fight held twice) */
  shared: { name: string; copy: boolean }[];
};

const norm = (s: string | null) => (s ?? "").trim().toLowerCase();
/** a home nation counts as the United Kingdom (round 308 puts British cards in their nation; the supplier holds others as "United Kingdom") */
const nation = (s: string | null) => (s && UK_NATIONS.has(s.trim()) ? "united kingdom" : norm(s));
const COMMON = new Set(["vs", "versus", "fight", "night", "nights", "boxing", "boxeo", "card", "the", "and", "championship", "noche", "series", "show"]);
/** the words of a card's name that can name a fighter (4 letters or more, not "vs", "fight", "night"...) */
const nameWords = (s: string) => new Set(s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z]+/).filter((w) => w.length >= 4 && !COMMON.has(w)));

export function cardTwins(db: DatabaseSync): CardTwins[] {
  const cols = (db.prepare("PRAGMA table_info(events)").all() as { name: string }[]).map((c) => c.name);
  const col = (c: string) => cols.includes(c) ? `e.${c}` : "NULL";
  const rows = db.prepare(`SELECT e.id eid, ${col("external_id")} ext, e.name, e.date, ${col("city")} city, ${col("country")} country, b.red_id r, b.blue_id u
    FROM bouts b JOIN events e ON e.id = b.event_id ORDER BY e.date, e.id, b.id`).all() as
    { eid: number; ext: string | null; name: string; date: string; city: string | null; country: string | null; r: number; u: number }[];
  const names = new Map((db.prepare("SELECT id, name FROM boxers").all() as { id: number; name: string }[]).map((b) => [b.id, b.name]));
  const cards = new Map<number, TwinCard & { date: string; opp: Map<number, Set<number>> }>();
  for (const x of rows) {
    let c = cards.get(x.eid);
    if (!c) { c = { id: x.eid, ext: x.ext, name: x.name, city: x.city, country: x.country, fights: 0, date: x.date, opp: new Map() }; cards.set(x.eid, c); }
    c.fights++;
    for (const [f, o] of [[x.r, x.u], [x.u, x.r]]) { if (!c.opp.has(f)) c.opp.set(f, new Set()); c.opp.get(f)!.add(o); }
  }
  const byDate = new Map<string, (typeof cards extends Map<number, infer V> ? V : never)[]>();
  for (const c of cards.values()) { if (!byDate.has(c.date)) byDate.set(c.date, []); byDate.get(c.date)!.push(c); }
  const out: CardTwins[] = [];
  for (const [date, list] of byDate) {
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      const shared = [...a.opp.keys()].filter((f) => b.opp.has(f)).map((f) => ({ name: names.get(f) ?? `fighter ${f}`, copy: [...a.opp.get(f)!].some((o) => b.opp.get(f)!.has(o)) }));
      if (!shared.length) continue;
      const wa = nameWords(a.name), sameName = [...nameWords(b.name)].some((w) => wa.has(w));
      const place = norm(a.city) && norm(a.city) === norm(b.city) ? "same city" : nation(a.country) && nation(a.country) === nation(b.country) && sameName ? "same name" : "elsewhere";
      const card = (c: typeof a): TwinCard => ({ id: c.id, ext: c.ext, name: c.name, city: c.city, country: c.country, fights: c.fights });
      out.push({ date, a: card(a), b: card(b), place, shared: shared.sort((x, y) => x.name.localeCompare(y.name)) });
    }
  }
  return out.sort((x, y) => x.date.localeCompare(y.date) || x.a.id - y.a.id);
}

export type LikeCards = { date: string; city: string; a: TwinCard & { venue: string | null }; b: TwinCard & { venue: string | null }; sameVenue: boolean };

/**
 * Round 315: the split cards the pairs above miss, because no fighter is on both: "Canelo vs. Trout" (the undercard) and "Trout vs Alvarez" (the main
 * event), San Antonio, one night. Two cards on the same date in the same city with a fighter's name in common in the cards' names and no fighter in
 * common. `sameVenue` says whether the venue is written the same; when it is not, it can be another name for it ("AO Arena", "Manchester Arena") or
 * two real cards (Barclays Center and Kings Theatre, Brooklyn, 21 April 2018), so each of those needs a look.
 */
export function likeCards(db: DatabaseSync): LikeCards[] {
  const rows = db.prepare(`SELECT e.id, e.external_id ext, e.name, e.date, e.venue, e.city, e.country, COUNT(b.id) fights FROM events e JOIN bouts b ON b.event_id = e.id
    WHERE TRIM(COALESCE(e.city, '')) <> '' GROUP BY e.id ORDER BY e.date, e.id`).all() as unknown as (TwinCard & { date: string; venue: string | null })[];
  const fighters = new Map<number, Set<number>>();
  for (const b of db.prepare("SELECT event_id e, red_id r, blue_id u FROM bouts").all() as { e: number; r: number; u: number }[]) {
    if (!fighters.has(b.e)) fighters.set(b.e, new Set());
    fighters.get(b.e)!.add(b.r).add(b.u);
  }
  const groups = new Map<string, typeof rows>();
  for (const r of rows) { const k = `${r.date}|${norm(r.city)}`; if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(r); }
  const venue = (s: string | null) => norm(s).replace(/[^a-z0-9]/g, "");
  const out: LikeCards[] = [];
  for (const g of groups.values()) for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) {
    const [a, b] = [g[i], g[j]], wa = nameWords(a.name);
    if (![...nameWords(b.name)].some((w) => wa.has(w)) || [...fighters.get(a.id)!].some((f) => fighters.get(b.id)!.has(f))) continue;
    const card = (c: typeof a) => ({ id: c.id, ext: c.ext, name: c.name, city: c.city, country: c.country, fights: c.fights, venue: c.venue });
    out.push({ date: a.date, city: a.city!, a: card(a), b: card(b), sameVenue: !!venue(a.venue) && venue(a.venue) === venue(b.venue) });
  }
  return out;
}

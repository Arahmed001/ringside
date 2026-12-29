import type { DatabaseSync } from "node:sqlite";
import { cachedRecord, matchFor, wikiCacheDir, type CachedRecord } from "./wiki-record";
import { isExhibition } from "./exhibitions";
import { outOfRecords } from "./bare-knuckle";
import { notInProRecord, ringName } from "./unconfirmed-fights";

/**
 * Round 304 (the owner's option 1, 2026-12-29): cards held a day off, the way Night of Champions IX and Novytskyi vs. Flores were (Friday-night cards
 * in California held under Saturday's date: the evening read as a UTC date). Everywhere else a record a day from the card counts as having the fight
 * (lib/wiki-record.ts matchFor), so these never show in fights:unconfirmed. For each past card, each fighter's Wikipedia record that has their fight
 * of the card against the same opponent (the same name, an alias or a two-word ring name; never a shared word) votes for the day it gives: the held
 * day, the day before or the day after. A card is listed when one record or more says a day off and none says the held day. Fighters whose article
 * the site holds are read by it; the others by their name, and speak only with the same opponent name. Read from the page cache only; nothing is
 * fetched or changed. Cancelled fights, exhibitions, bare-knuckle, Team Combat League, amateur and other-sport cards are skipped; cards whose held
 * date a source confirms (fights.json dateChecked) are left out and counted.
 */
export type DayOffCard = {
  eventId: number; ext: string | null; date: string; name: string; city: string | null; country: string | null;
  /** the day the records give: one before the held date ("late": the card is held a day late) or one after ("early") */
  way: "late" | "early"; recordDate: string;
  /** distinct fighters' records saying the day off, the fights they cover, and the card's fights read */
  votes: number; fights: number; cardFights: number;
  pages: string[];
};

const DAY = 86400000;
const shift = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
type Side = { id: number; name: string; aliases: string[]; ring: string | null; titled: boolean };

export function dayOffCards(main: DatabaseSync, dir = wikiCacheDir(), today = new Date().toISOString().slice(0, 10), checked: Map<string, string> = new Map(), left?: { checked: number }): DayOffCard[] {
  const sides = new Map((main.prepare("SELECT id, name, aliases, nickname, wikipedia_title t FROM boxers").all() as { id: number; name: string; aliases: string | null; nickname: string | null; t: string | null }[])
    .map((b) => [b.id, { id: b.id, name: b.name, aliases: b.aliases ? (JSON.parse(b.aliases) as string[]) : [], ring: ringName(b.nickname, b.name), titled: !!b.t } as Side]));
  const records = new Map<number, CachedRecord | null>();
  const recordOf = (id: number) => { if (!records.has(id)) records.set(id, cachedRecord(main, id, dir)); return records.get(id)!; };
  const cols = (main.prepare("PRAGMA table_info(events)").all() as { name: string }[]).map((c) => c.name);
  const col = (c: string) => cols.includes(c) ? `e.${c}` : "NULL";
  const bouts = main.prepare(`SELECT b.red_id r, b.blue_id u, e.id eid, ${col("external_id")} ext, e.date, e.name ev, ${col("city")} city, ${col("country")} country
    FROM bouts b JOIN events e ON e.id = b.event_id WHERE e.date < ? AND (b.status IS NULL OR b.status <> 'cancelled') ORDER BY e.date, e.id, b.id`).all(today) as
    { r: number; u: number; eid: number; ext: string | null; date: string; ev: string; city: string | null; country: string | null }[];

  /** The day offsets (-1, 0, 1) at which this record has a fight against `them` by the same name. */
  const offsets = (rec: CachedRecord, date: string, them: Side) => {
    const names = [them.name, ...them.aliases, ...(them.ring ? [them.ring] : [])];
    const t = Date.parse(date), out = new Set<number>();
    for (const row of rec.rows) {
      const d = Math.round((Date.parse(row.date) - t) / DAY);
      if (Math.abs(d) <= 1 && names.some((n) => matchFor({ page: rec.page, rows: [row] }, row.date, n)?.strong)) out.add(d);
    }
    return out;
  };

  type Tally = { b: typeof bouts[number]; held: Set<number>; before: Set<number>; after: Set<number>; fightsOff: number; cardFights: number; pages: Set<string> };
  const cards = new Map<number, Tally>();
  for (const b of bouts) {
    const red = sides.get(b.r), blue = sides.get(b.u);
    if (!red || !blue || outOfRecords(b.ev) || notInProRecord(b.ev) || isExhibition(b.date, red.name, blue.name)) continue;
    const t = cards.get(b.eid) ?? { b, held: new Set(), before: new Set(), after: new Set(), fightsOff: 0, cardFights: 0, pages: new Set() };
    cards.set(b.eid, t);
    let off = false, held = false;
    for (const [me, them] of [[red, blue], [blue, red]] as const) {
      const rec = recordOf(me.id);
      if (!rec) continue;
      const o = offsets(rec, b.date, them);
      if (!o.size) continue;
      if (o.has(0)) { t.held.add(me.id); held = true; continue; } // the held day wins over a second row a day off
      if (o.has(-1) && !o.has(1)) { t.before.add(me.id); t.pages.add(rec.page); off = true; }
      else if (o.has(1) && !o.has(-1)) { t.after.add(me.id); t.pages.add(rec.page); off = true; }
    }
    if (off && !held) t.fightsOff++;
    t.cardFights++;
  }

  const out: DayOffCard[] = [];
  for (const [eid, t] of cards) {
    if (t.held.size) continue;
    const late = t.before.size > 0 && t.after.size === 0, early = t.after.size > 0 && t.before.size === 0;
    if (!late && !early) continue;
    const recordDate = shift(t.b.date, late ? -1 : 1);
    if (t.b.ext && checked.get(t.b.ext) === t.b.date) { if (left) left.checked++; continue; }
    out.push({ eventId: eid, ext: t.b.ext, date: t.b.date, name: t.b.ev, city: t.b.city, country: t.b.country, way: late ? "late" : "early", recordDate,
      votes: (late ? t.before : t.after).size, fights: t.fightsOff, cardFights: t.cardFights, pages: [...t.pages].sort() });
  }
  return out;
}

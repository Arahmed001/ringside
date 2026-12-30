import type { DatabaseSync } from "node:sqlite";
import { cachedRecord, matchFor, recordSpan, wikiCacheDir, type CachedRecord } from "./wiki-record";
import { isExhibition } from "./exhibitions";
import { outOfRecords } from "./bare-knuckle";

/**
 * Round 298 (the owner's option 1, 2026-12-28): held fights that a fighter's own Wikipedia record leaves out, inside the dates that record covers
 * (strictly between its first and last rows, so a record that has not caught up says nothing). Read from the page cache only; nothing is fetched or
 * changed. Only fighters whose article the site holds (boxers.wikipedia_title) are read, so a namesake's page never speaks for them. A fight the other
 * fighter's record has is confirmed and left out; one the record has against the same opponent on another date (within 90 days) is listed apart, as a
 * date to check rather than a fight that may not have happened. Cancelled fights, exhibitions and bare-knuckle bouts (in no boxing record) are skipped.
 * Round 299: Team Combat League bouts are out of records too, and two kinds of card a professional record never holds are left out and counted:
 * amateur tournaments (a year-led championships or games, the World Boxing Cup, the Kadyrov Memorial, Cuba vs. Mexico, and round 320: the World Series of Boxing, the police's Ministry of Internal Affairs Cup) and other combat sports
 * (kickboxing's Bigger's Better, MMA cards). These stay in records as they are; only this report leaves them out.
 * Round 300: a record naming the opponent by their ring name has the fight. Round 301: a fight the record has on another date is left out, and
 * counted as the record's slip, when another fighter's record on the same card has the card's own date (Shields's, Daniels's and Veyre's records
 * date Shields vs Daniels 27 July 2025; Tony Harrison's alone says the 25th): one record against another that agrees with the card. A confirming
 * fighter without a stored article is read from their page by name, and speaks only with the same opponent name on that date.
 */
const AMATEUR = /^\d{4} .*\b(?:Championships|Futures Cup|Games)\b|^World Boxing Cup\b|\bKadyrov Memorial\b|^Cuba vs\.? Mexico$|^World Series of Boxing\b|^Ministry of Internal Affairs Cup\b/i;
const OTHER_SPORT = /^Bigger's Better\b|\bMMAX?\b/i;
/** Why a card's fights are left out of the report though they stay in records: an amateur tournament, another combat sport, or null. */
export const notInProRecord = (eventName: string): "amateur" | "other sport" | null => AMATEUR.test(eventName) ? "amateur" : OTHER_SPORT.test(eventName) ? "other sport" : null;
export type Unconfirmed = {
  boutId: number; ext: string | null; date: string; event: string;
  fighter: { id: number; name: string; slug: string | null; page: string };
  opponent: { id: number; name: string; slug: string | null };
  /** "neither": the opponent's record also covers the date and lacks it; "one": the opponent has no record that reaches it */
  kind: "neither" | "one";
  /** set when the fighter's record has this opponent on another date: that date */
  recordDate: string | null;
};

const DAY = 86400000;
/** A nickname that reads as a name (two words or more, letters only, not the name itself), or null. */
export function ringName(nickname: string | null, name: string): string | null {
  const n = nickname?.trim();
  return n && n.split(/\s+/).length >= 2 && /^[\p{L}\p{M}.' -]+$/u.test(n) && n.toLowerCase() !== name.toLowerCase() ? n : null;
}
const NEAR_DAYS = 90;

/** `ring`: a nickname of two words or more, the name a fighter boxes under (round 300: "Knockout CP Freshmart" for Thammanoon Niyomtrong, "Charlie Ota"
 *  for Charles Bellamy), which their opponents' Wikipedia records use; only the same name counts for it, never a shared word ("Iron Mike"). */
type Side = { id: number; name: string; slug: string | null; aliases: string[]; ring: string | null; titled: boolean };
const namesOf = (s: Side) => [s.name, ...s.aliases];
const inside = (rec: CachedRecord, date: string) => { const sp = recordSpan(rec); return !!sp && date > sp.first && date < sp.last; };
const hasFight = (rec: CachedRecord, date: string, other: Side) => namesOf(other).some((n) => !!matchFor(rec, date, n)) || (!!other.ring && !!matchFor(rec, date, other.ring)?.strong);
/** The record's date for this opponent near the held date (but not within a day), or null. */
function otherDate(rec: CachedRecord, date: string, other: Side): string | null {
  const t = Date.parse(date);
  for (const r of [...rec.rows].sort((a, b) => Math.abs(Date.parse(a.date) - t) - Math.abs(Date.parse(b.date) - t))) {
    if (Math.abs(Date.parse(r.date) - t) > NEAR_DAYS * DAY) break;
    if ([...namesOf(other), ...(other.ring ? [other.ring] : [])].some((n) => matchFor({ page: rec.page, rows: [r] }, r.date, n)?.strong)) return r.date;
  }
  return null;
}

export type LeftOut = { amateur: number; "other sport": number; slip?: number; checked?: number };
/** `checked` (round 302): cards whose held date a source confirms (fights.json dateChecked: event id to date); a fight a record puts on another date
 *  is left out, and counted, while its card holds the checked date. */
export function unconfirmedFights(main: DatabaseSync, dir = wikiCacheDir(), today = new Date().toISOString().slice(0, 10), left?: LeftOut, checked: Map<string, string> = new Map()): Unconfirmed[] {
  const sides = new Map((main.prepare("SELECT id, name, slug, aliases, nickname, wikipedia_title t FROM boxers").all() as { id: number; name: string; slug: string | null; aliases: string | null; nickname: string | null; t: string | null }[])
    .map((b) => [b.id, { id: b.id, name: b.name, slug: b.slug, aliases: b.aliases ? (JSON.parse(b.aliases) as string[]) : [], ring: ringName(b.nickname, b.name), titled: !!b.t } as Side]));
  const records = new Map<number, CachedRecord | null>();
  const recordOf = (id: number) => {
    if (!records.has(id)) records.set(id, sides.get(id)?.titled ? cachedRecord(main, id, dir) : null);
    return records.get(id)!;
  };
  const anyRecords = new Map<number, CachedRecord | null>();
  const anyRecordOf = (id: number) => {
    if (!anyRecords.has(id)) anyRecords.set(id, cachedRecord(main, id, dir));
    return anyRecords.get(id)!;
  };
  const eventExt = (main.prepare("PRAGMA table_info(events)").all() as { name: string }[]).some((c) => c.name === "external_id");
  const bouts = main.prepare(`SELECT b.id, b.external_id ext, b.red_id r, b.blue_id u, b.status, b.event_id eid, ${eventExt ? "e.external_id" : "NULL"} eext, e.date, e.name ev FROM bouts b JOIN events e ON e.id = b.event_id
    WHERE e.date < ? AND (b.status IS NULL OR b.status <> 'cancelled') ORDER BY e.date, b.id`).all(today) as { id: number; ext: string | null; r: number; u: number; status: string | null; eid: number; eext: string | null; date: string; ev: string }[];
  const byCard = new Map<number, typeof bouts>();
  for (const b of bouts) byCard.set(b.eid, [...(byCard.get(b.eid) ?? []), b]);
  /** Whether a fighter on this card, other than `skip`, has their fight of the card on its own date in their record. */
  const cardConfirmed = (eid: number, date: string, skip: number) => (byCard.get(eid) ?? []).some((o) => [[o.r, o.u], [o.u, o.r]].some(([x, y]) => {
    if (x === skip) return false;
    const them = sides.get(y);
    if (!them) return false;
    const rec = recordOf(x);
    if (rec) return hasFight(rec, date, them);
    // a fighter without a stored article: their page by name speaks only with the same opponent name on the date (a namesake's page never has that)
    const any = anyRecordOf(x);
    return !!any && [...namesOf(them), ...(them.ring ? [them.ring] : [])].some((n) => !!matchFor(any, date, n)?.strong);
  }));

  const out: Unconfirmed[] = [];
  for (const b of bouts) {
    const red = sides.get(b.r), blue = sides.get(b.u);
    if (!red || !blue || outOfRecords(b.ev) || isExhibition(b.date, red.name, blue.name)) continue;
    const why = notInProRecord(b.ev);
    for (const [me, them] of [[red, blue], [blue, red]] as const) {
      const rec = recordOf(me.id);
      if (!rec || !inside(rec, b.date) || hasFight(rec, b.date, them)) continue;
      const theirs = recordOf(them.id);
      if (theirs && hasFight(theirs, b.date, me)) continue; // the opponent's record confirms it
      const kind = theirs && inside(theirs, b.date) ? "neither" : "one";
      // listed once: under the first side whose record lacks it (for "neither", both do)
      if (kind === "neither" && me === blue && (() => { const rr = recordOf(red.id); return !!rr && inside(rr, b.date); })()) continue;
      if (why) { if (left) left[why]++; continue; } // counted only where it would have been listed
      const recordDate = otherDate(rec, b.date, them);
      if (recordDate && b.eext && checked.get(b.eext) === b.date) { if (left) left.checked = (left.checked ?? 0) + 1; continue; }
      if (recordDate && cardConfirmed(b.eid, b.date, me.id)) { if (left) left.slip = (left.slip ?? 0) + 1; continue; }
      out.push({ boutId: b.id, ext: b.ext, date: b.date, event: b.ev, fighter: { id: me.id, name: me.name, slug: me.slug, page: rec.page },
        opponent: { id: them.id, name: them.name, slug: them.slug }, kind, recordDate });
    }
  }
  return out;
}

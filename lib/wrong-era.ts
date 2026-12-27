import type { DatabaseSync } from "node:sqlite";
import { WIKI_BOUT_PREFIX } from "./wiki-bouts";
import { sameName } from "./watch/fights";

/**
 * Round 282 (the owner's options 1-3, 2026-12-27): a Wikipedia record row's opponent matched to a held fighter of the same name who boxed decades away.
 * The history reader matched by name, and its age check needed a birth year the vendor's namesakes mostly lack; "John Lewis" also matched "John Henry
 * Lewis" (one middle name more). Production's split drafts showed dozens: John Henry Lewis's fights with Maxie Rosenbloom and Joe Louis (1932-1939) on a
 * modern John Lewis, Willie Pep's 1952 opponent on a modern Santiago Gonzalez. A held fighter's era is their held fights other than those added from
 * Wikipedia; a fight 15 years or more from all of them is another person's.
 */
export const ERA_YEARS = 15;
const YEAR = 365.25 * 86400000;
const yearsApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / YEAR;

/** "the held John Lewis boxed 2019-2025, not 1939", or null when the fight is within 15 years of one of their own held fights (or they have none). */
export function eraRefusal(name: string, own: string[], date: string): string | null {
  if (!own.length || Number.isNaN(Date.parse(date))) return null; // round 283: a date that is no date ("2024-01-32") is not judged here
  if (own.some((d) => yearsApart(d, date) < ERA_YEARS)) return null;
  const s = [...own].sort();
  return `the held ${name} boxed ${s[0].slice(0, 4)}${s.at(-1)!.slice(0, 4) !== s[0].slice(0, 4) ? `-${s.at(-1)!.slice(0, 4)}` : ""}, not ${date.slice(0, 4)}`;
}

/**
 * Round 283 (the owner's option 1): far in time is not enough, because the vendor often holds only the end of a long career (David Tua's 1997 fight
 * with Oleg Maskaev, against held fights ending 2013). Another person only when, besides, the profile's held fights (with this one, when it is
 * not held yet) leave fewer than ten official fights the site does not hold, room for an earlier career; or there is no official total: a modern
 * John Lewis with 10 official fights cannot also have John Henry Lewis's 1930s ones, nor a 2026 debutant with 2 a fight of 2003. A record cell
 * linking to the profile's own article is trusted by the callers before this.
 */
export const ROOM_FIGHTS = 10;
/** and the career it would make, from this fight to their latest own held fight, is at most 25 years (Miguel Espinoza: 18 official fights, 1992-2026) */
export const CAREER_YEARS = 25;
export interface Official { total: number | null; held: number }

/**
 * Round 285 (the owner's word, 2026-12-27): one era group is one verdict. Round 283 judged each fight alone, so Rollin Williams's 1988 fight was refused
 * (27 years before his last held fight) and his 1990 one taken (25); Rodney Moore's 1993-1996 fights were drafted away and his 2003-2005 ones re-offered.
 * Now a fight is judged with the namesake's other Wikipedia-added fights of its group (no gap of more than 15 years between them): the career runs from
 * the group's first fight, and the room needed grows with the years between the group and their own fights, one fight a year and never fewer than ten
 * (Cesar Martinez, 13 official with 1 held, cannot have fights of 2004-2010 before a 2025 one). A fight far after their last held one is a comeback
 * that a name alone does not prove (Kevin Carter held in 1998, offered 2014): refused.
 */
export function groupOf(date: string, wiki: string[]): string[] {
  const s = [...new Set([...wiki.filter((d) => !Number.isNaN(Date.parse(d))), date])].sort();
  let i = s.indexOf(date), j = i;
  while (i > 0 && yearsApart(s[i - 1], s[i]) <= ERA_YEARS) i--;
  while (j < s.length - 1 && yearsApart(s[j], s[j + 1]) <= ERA_YEARS) j++;
  return s.slice(i, j + 1);
}
export function wrongPerson(name: string, own: string[], date: string, o: Official, wiki: string[] = []): string | null {
  const far = eraRefusal(name, own, date);
  if (!far) return null;
  const s = [...own].sort(), g = groupOf(date, wiki);
  if (date > s.at(-1)!) return `${far}, and it would come ${Math.round(yearsApart(s.at(-1)!, date))} years after their last held fight`;
  const span = yearsApart(g[0], s.at(-1)!), gap = yearsApart(g.at(-1)!, s[0]);
  const need = Math.max(ROOM_FIGHTS, Math.ceil(gap));
  if (o.total !== null && o.total - o.held >= need && span <= CAREER_YEARS) return null;
  return `${far}, ${o.total === null ? "with no official total"
    : o.total - o.held < need ? `and ${o.held} of their official ${o.total} fights are held (${need} unheld needed for a career ${Math.round(gap)} years earlier)`
    : `and it would make a career of ${Math.round(span)} years`}`;
}
/** The Wikipedia-added fight dates among a fighter's bouts (not cancelled). */
export function wikiDates(bouts: { x: string | null; status: string | null; date: string }[]): string[] {
  return bouts.filter((b) => b.status !== "cancelled" && (b.x ?? "").startsWith(WIKI_BOUT_PREFIX) && b.date).map((b) => b.date);
}

/** Official totals by fighter id (vendor_wins + losses + draws; null when the vendor gives none or the columns are not there). */
export function officialTotals(main: DatabaseSync): Map<number, number | null> {
  const cols = new Set((main.prepare("PRAGMA table_info(boxers)").all() as { name: string }[]).map((c) => c.name));
  if (!cols.has("vendor_wins")) return new Map();
  return new Map((main.prepare("SELECT id, vendor_wins w, vendor_losses l, vendor_draws d FROM boxers").all() as { id: number; w: number | null; l: number | null; d: number | null }[])
    .map((r) => [r.id, r.w === null ? null : r.w + (r.l ?? 0) + (r.d ?? 0)]));
}
const liveCount = (bouts: { status: string | null }[]) => bouts.filter((b) => b.status !== "cancelled").length;
export const heldCount = liveCount;

/** A fighter's own held fight dates: not cancelled, not added from Wikipedia. */
export function ownDates(bouts: { x: string | null; status: string | null; date: string }[]): string[] {
  return bouts.filter((b) => b.status !== "cancelled" && !(b.x ?? "").startsWith(WIKI_BOUT_PREFIX) && b.date).map((b) => b.date);
}

export interface WrongEra {
  bout: { id: number; ext: string; date: string; other: string; otherSlug: string | null };
  namesake: { id: number; ext: string; name: string; slug: string | null; boxed: string; official: number | null; held: number };
  why: string;
  /** the right person when the site holds exactly one: the same name (or one middle name more or less) with held fights within 15 years */
  right: { id: number; ext: string; name: string; slug: string | null } | null;
  /** the right person already holds this fight (the same opponent within three days): the namesake's is a copy */
  copyOf: { id: number; ext: string } | null;
}

const lastWord = (n: string) => n.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z ]/g, " ").trim().split(/\s+/).filter((w) => !["jr", "sr", "ii", "iii"].includes(w)).at(-1) ?? "";
const boxedText = (dates: string[]) => { const s = [...dates].sort(); return s[0].slice(0, 4) === s.at(-1)!.slice(0, 4) ? `in ${s[0].slice(0, 4)}` : `${s[0].slice(0, 4)}-${s.at(-1)!.slice(0, 4)}`; };

/** Round 288: a profile's Wikipedia fights the owner checked as theirs (fighters.json `checked`), by external id: the years they cover. */
export type CheckedSpans = { checked?: string; from?: string; until?: string }[];
export const isChecked = (checked: CheckedSpans, ext: string, date: string) =>
  checked.some((c) => c.checked === ext && c.from !== undefined && c.until !== undefined && date.slice(0, 4) >= c.from && date.slice(0, 4) <= c.until);

export function wrongEraFights(main: DatabaseSync, checked: CheckedSpans = [], skipped?: { fights: number; fighters: Set<string> }): WrongEra[] {
  const cols = new Set((main.prepare("PRAGMA table_info(boxers)").all() as { name: string }[]).map((c) => c.name));
  const bouts = main.prepare(`SELECT b.id, b.external_id x, b.red_id r, b.blue_id u, b.status, e.date FROM bouts b JOIN events e ON e.id = b.event_id WHERE e.date IS NOT NULL`).all() as
    { id: number; x: string | null; r: number; u: number; status: string | null; date: string }[];
  const byBoxer = new Map<number, typeof bouts>();
  for (const b of bouts) for (const k of [b.r, b.u]) (byBoxer.get(k) ?? byBoxer.set(k, []).get(k)!).push(b);
  const boxers = main.prepare(`SELECT id, external_id ext, name, slug, ${cols.has("wikipedia_title") ? "wikipedia_title" : "NULL"} title, ${cols.has("birth_year") ? "birth_year" : "NULL"} by FROM boxers`).all() as { id: number; ext: string; name: string; slug: string | null; title: string | null; by: number | null }[];
  const byId = new Map(boxers.map((b) => [b.id, b]));
  const totals = officialTotals(main);
  const bySurname = new Map<string, typeof boxers>();
  for (const b of boxers) (bySurname.get(lastWord(b.name)) ?? bySurname.set(lastWord(b.name), []).get(lastWord(b.name))!).push(b);
  const out: WrongEra[] = [];
  for (const b of bouts) {
    if (!(b.x ?? "").startsWith(WIKI_BOUT_PREFIX) || b.status === "cancelled") continue;
    for (const [me, other] of [[b.r, b.u], [b.u, b.r]] as const) {
      const nm = byId.get(me), ot = byId.get(other);
      if (!nm || !ot) continue;
      const own = ownDates(byBoxer.get(me) ?? []);
      const official = totals.get(me) ?? null, held = liveCount(byBoxer.get(me) ?? []);
      const why = wrongPerson(nm.name, own, b.date, { total: official, held }, wikiDates(byBoxer.get(me) ?? []));
      if (!why) continue;
      if (isChecked(checked, nm.ext, b.date)) { if (skipped) { skipped.fights++; skipped.fighters.add(nm.ext); } continue; }
      const near = (id: number) => (byBoxer.get(id) ?? []).some((q) => q.status !== "cancelled" && q.id !== b.id && yearsApart(q.date, b.date) < ERA_YEARS);
      // round 285: the right person must be of age, 18 or more at the fight and at most 50, when their birth year is known (Jose Rivera's 1986 fight is not José Antonio Rivera's)
      const ofAge = (by: number | null) => by === null || (Number(b.date.slice(0, 4)) - by >= ADULT && Number(b.date.slice(0, 4)) - by <= 50);
      const cands = (bySurname.get(lastWord(nm.name)) ?? []).filter((c) => c.id !== me && c.id !== other && sameName(c.name, nm.name) && near(c.id) && ofAge(c.by));
      const right = cands.length === 1 ? cands[0] : null;
      const copy = right ? (byBoxer.get(right.id) ?? []).find((q) => q.status !== "cancelled" && (q.r === other || q.u === other) && yearsApart(q.date, b.date) * 365.25 <= 3) : undefined;
      out.push({ bout: { id: b.id, ext: b.x!, date: b.date, other: ot.name, otherSlug: ot.slug },
        namesake: { id: nm.id, ext: nm.ext, name: nm.name, slug: nm.slug, boxed: boxedText(own), official, held }, why,
        right: right ? { id: right.id, ext: right.ext, name: right.name, slug: right.slug } : null, copyOf: copy?.x ? { id: copy.id, ext: copy.x } : null });
    }
  }
  return out.sort((a, b) => a.namesake.name.localeCompare(b.namesake.name) || a.bout.date.localeCompare(b.bout.date));
}

/** Round 283 (option 2): one namesake's fights in groups, a new group wherever two fights in date order are more than 15 years apart. */
export function eraGroups<T extends { bout: { date: string } }>(list: T[]): T[][] {
  const s = [...list].sort((a, b) => a.bout.date.localeCompare(b.bout.date)), out: T[][] = [];
  for (const w of s) { const g = out.at(-1); if (g && yearsApart(g.at(-1)!.bout.date, w.bout.date) <= ERA_YEARS) g.push(w); else out.push([w]); }
  return out;
}

/** Round 285: the youngest age a move or a Wikidata identity is drafted for (round 283 took 16: Raul Gonzalez, born 1967, for two 1983 title fights). */
export const ADULT = 18;
/** Round 283 (option 3): the one Wikidata boxer of the name, 18 (round 285; was 16) to 45 at the group's first fight and at most 50 at its last. */
export interface WikidataPick { qid: string; birthYear: number; enwiki: string | null; matched: number | null; label: string | null }
export function wikidataFor(main: DatabaseSync, name: string, first: string, last: string): { pick: WikidataPick | null; note: string } {
  const has = main.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'wikidata_boxers'").get();
  if (!has) return { pick: null, note: "no Wikidata list in this database" };
  const f = Number(first.slice(0, 4)), l = Number(last.slice(0, 4));
  const rows = (main.prepare("SELECT qid, name, birth_year y, enwiki, matched_boxer_id m FROM wikidata_boxers WHERE birth_year BETWEEN ? AND ?").all(f - 45, f - ADULT) as { qid: string; name: string | null; y: number; enwiki: string | null; m: number | null }[])
    .filter((r) => r.name && sameName(r.name, name) && l - r.y <= 50);
  if (rows.length === 1) return { pick: { qid: rows[0].qid, birthYear: rows[0].y, enwiki: rows[0].enwiki, matched: rows[0].m, label: rows[0].name }, note: `Wikidata ${rows[0].qid} (born ${rows[0].y})` };
  return { pick: null, note: rows.length ? `${rows.length} Wikidata boxers of the name fit (${rows.map((r) => r.qid).join(", ")}): not chosen` : "no Wikidata boxer of the name fits the years" };
}

export interface FighterDraft { split: string; bouts: string[]; splitInto?: string; name?: string; newId?: string; wikidata?: string; birthYear?: number; wikipediaTitle?: string; reason: string; decided: string }
export interface DraftGroup { namesake: WrongEra["namesake"]; fights: WrongEra[]; to: string; draft: FighterDraft | null }

/**
 * The drafted corrections: a fights.json drop/keep where the right person already holds the fight; per era group, a fighters.json `split` into the
 * right person's profile (held by name, or the profile Wikidata's one match is matched to), else a split to a new profile carrying the Wikidata
 * identity when there is exactly one. A group whose Wikidata match is matched to the namesake itself is not drafted: likely the same person.
 */
export function wrongEraDrafts(list: WrongEra[], decided: string, main?: DatabaseSync) {
  const fights: { drop: string; keep: string; reason: string; decided: string }[] = [];
  const groups: DraftGroup[] = [];
  const byNamesake = new Map<string, WrongEra[]>();
  for (const w of list) {
    if (w.copyOf) { fights.push({ drop: w.bout.ext, keep: w.copyOf.ext, reason: `${w.namesake.name} v ${w.bout.other} ${w.bout.date} was added from Wikipedia onto a namesake who boxed ${w.namesake.boxed}; ${w.right!.name} already holds the fight.`, decided }); continue; }
    (byNamesake.get(w.namesake.ext) ?? byNamesake.set(w.namesake.ext, []).get(w.namesake.ext)!).push(w);
  }
  const extOf = main ? (id: number) => (main.prepare("SELECT external_id x, name FROM boxers WHERE id = ?").get(id) as { x: string; name: string } | undefined) : () => undefined;
  for (const all of byNamesake.values()) {
    for (const g of eraGroups(all)) {
      const n = g[0].namesake, r = g.every((w) => w.right && w.right.ext === g[0].right!.ext) ? g[0].right : null;
      const years = boxedText(g.map((w) => w.bout.date)).replace(/^in /, "");
      const fightsText = g.map((w) => `v ${w.bout.other} ${w.bout.date}`).join("; ");
      const base = `Added from Wikipedia onto ${n.name}, who boxed ${n.boxed}${n.official === null ? " (no official total)" : ` (${n.held} held against an official ${n.official})`}`;
      if (r) { groups.push({ namesake: n, fights: g, to: `${r.name}'s profile (held)`, draft: { split: n.ext, bouts: g.map((w) => w.bout.ext), splitInto: r.ext, reason: `${base}; they are ${r.name}'s: ${fightsText}.`, decided } }); continue; }
      const wd = main ? wikidataFor(main, n.name, g[0].bout.date, g.at(-1)!.bout.date) : { pick: null, note: "" };
      if (wd.pick?.matched === n.id) { groups.push({ namesake: n, fights: g, to: `not drafted: ${wd.note} is matched to this very profile, so it is likely the same person`, draft: null }); continue; }
      const held = wd.pick?.matched ? extOf(wd.pick.matched) : undefined;
      if (held) { groups.push({ namesake: n, fights: g, to: `${held.name}'s profile (held; ${wd.note})`, draft: { split: n.ext, bouts: g.map((w) => w.bout.ext), splitInto: held.x, reason: `${base}; they are ${held.name}'s (${wd.note}): ${fightsText}.`, decided } }); continue; }
      // round 285: a new profile with a Wikidata identity takes that person's name (the article's title without "(boxer)", else the label), not the namesake's spelling
      const newName = (wd.pick ? (wd.pick.enwiki?.replace(/\s*\([^)]*\)\s*$/, "").trim() || wd.pick.label) : null) || n.name;
      const newId = `split:${(n.slug ?? n.ext).toLowerCase().replace(/[^a-z0-9-]/g, "-")}-${years.slice(0, 4)}`;
      const idPart = wd.pick ? { wikidata: wd.pick.qid, birthYear: wd.pick.birthYear, ...(wd.pick.enwiki ? { wikipediaTitle: wd.pick.enwiki } : {}) } : {};
      groups.push({ namesake: n, fights: g, to: `a new profile, ${wd.pick ? wd.note : `name only (${wd.note || "Wikidata not read"})`}`,
        draft: { split: n.ext, bouts: g.map((w) => w.bout.ext), name: newName, newId, ...idPart,
          reason: `${base}; the site holds no other ${n.name} who boxed in ${years}, so they move to a profile of their own${wd.pick ? ` (${wd.note})` : ""}: ${fightsText}.`, decided } });
    }
  }
  return { fights, fighters: groups.flatMap((g) => (g.draft ? [g.draft] : [])), groups };
}

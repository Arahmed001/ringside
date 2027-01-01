import type { World } from "./world";
import type { BoutRow, BoxerFull, Method } from "./types";
import { hasWinner } from "./methods";
import { normalizeDivision, slugifyDivision } from "./divisions";
import { slugify } from "./slug";
import { bodyCode } from "./bodies";
import { memo } from "./memo";
import { rowNameKey } from "./names/roma";
import type { T } from "./i18n/t";

export type HowWon = "won" | "vacant" | "inherited" | "first" | "raised";

export interface Defense { boutId: number; opponentId: number; date: string; method: Method | null; endRound: number | null }

/** One boxer's time holding one belt. `end` is the date it ended (in a fight, or outside the ring by Wikipedia's list: then `endedByBoutId` is null), or null while it runs. */
export interface Reign {
  n: number; // 1-based position in the belt's history
  boxerId: number;
  start: string;
  end: string | null;
  boutId: number | null; // the fight that made them champion (null: an interim champion made champion with no fight, round 335)
  opponentId: number | null; // who they beat to get it (null when the belt came to them with no title fight against the holder)
  how: HowWon;
  defenses: Defense[];
  draws: number; // title fights drawn while champion (the belt is kept)
  /** Round 335, from Wikipedia's lists of champions: stripped, retired, gave up the title, made champion in recess, moved up to a higher title, or another way or a fight we do not hold ("elsewhere"). */
  endedBy: "lost" | "vacated" | "passed" | "promoted" | ListedEnd | null; // lost = beaten in a title fight, vacated = a vacant-title fight was held, passed = a title fight was won by someone else without the holder, promoted = an interim champion won the body's full title
  endedByBoutId: number | null;
  days: number;
}

export type ListedEnd = "stripped" | "retired" | "gaveup" | "recess" | "raised" | "elsewhere";

export interface Belt {
  slug: string;
  orgId: number | null;
  orgName: string;
  title: string; // "World Title", "Interim World Title", "Continental Title"
  division: string;
  sex: "male" | "female";
  reigns: Reign[];
  titleFights: number;
  firstDate: string;
  lastDate: string;
  /** The reign that has not ended, and whether the belt looks live: its holder is active and a title fight was held in the last 18 months. */
  current: Reign | null;
  stale: boolean;
  /** Round 336: the champion Wikipedia's list names now, when the fights held do not reach them (the belt would read as vacant or dormant). `boxerId` is null when they are not a fighter of ours. */
  listed: { name: string; boxerId: number | null; start: string } | null;
}

const daysBetween = (a: string, b: string) => Math.max(0, Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000));
const monthsAgo = (today: string, m: number) => new Date(Date.parse(today + "T12:00:00Z") - m * 30.4 * 86400000).toISOString().slice(0, 10);

const plusDays = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);

/** How a reign ended, from the note beside it in Wikipedia's list. A reign with no note ended in the ring; a note that says anything else is not put into words. */
export function endFromNote(note: string | null): ListedEnd {
  if (!note) return "elsewhere";
  if (/\bstripped\b/i.test(note)) return "stripped"; // before "lost": Peterson was stripped after he lost a non-title fight
  if (/\b(?:lost|loses)\b/i.test(note)) return "elsewhere";
  const own = note.replace(/\binterim champion[^.]*/gi, ""); // who came next is not how this one ended
  if (/\bretire(?:s|d|ment)\b/i.test(own)) return "retired";
  if (/\b(?:vacat\w+|relinquish\w*|gave up|gives up)\b/i.test(own)) return "gaveup";
  if (/\bin recess\b/i.test(own)) return "recess";
  return /\b(?:promoted|elevated|upgraded|moved? to primary|status change[sd]?|designated as franchise|(?:recognized|listed|declared|becomes?|became)(?: as)? (?:super|unified|undisputed|world) champion)\b/i.test(own) ? "raised" : "elsewhere";
}

/** Whether the lists say a fighter retired as champion, and they have not fought since. */
function retiredByList(w: World, b: BoxerFull): boolean {
  const days = memo(w, "retiredByList", () => {
    const m = new Map<string, string>(); // fighter id, or the name on a row linked to nobody -> the last such day
    for (const r of [...(w.listedReigns?.values() ?? [])].flat()) {
      if (r.end?.length !== 10 || endFromNote(r.endNote) !== "retired") continue;
      const k = r.boxerId === null ? rowNameKey(r.name) : String(r.boxerId);
      if (r.end > (m.get(k) ?? "")) m.set(k, r.end);
    }
    return m;
  });
  const on = days.get(String(b.id)) ?? days.get(rowNameKey(b.name));
  return !!on && !(w.boutsByBoxer.get(b.id) ?? []).some((x) => x.date > on);
}
const HIGHER = /super|unified|undisputed/i;
/**
 * Round 335: when a reign ended outside the ring, by Wikipedia's lists of the WBA's, WBC's, IBF's and WBO's champions (the rows a fighter's own page shows).
 * The row has to be for the same body and division and to cover the day the reign began, and to be the same fighter's: linked to them, or linked to nobody and under their name.
 * Only a full date counts. The WBA has two lines: its Super title is the first; its plain title may be either, and a plain champion moved from the second to the first is still champion.
 */
export function listedEnd(w: World, boxerId: number, belt: string, division: string, start: string): { date: string; how: ListedEnd } | null {
  const m = /^(WBA|WBC|IBF|WBO)( Super| Interim)? World /.exec(belt), who = w.byId.get(boxerId);
  if (!m || !who || who.sex === "female") return null; // the lists are the men's
  const names = new Set([who.name, ...(who.aliases ?? [])].map(rowNameKey)), words = new Set([...names].flatMap((n) => n.split(" ")).filter((x) => x.length > 2));
  // a row linked to nobody: the same name, or a part of it on the very day the reign began ("Gennady" for "Gennadiy Golovkin": the title and the day say who)
  const named = (r: { name: string; start: string | null }) => names.has(rowNameKey(r.name)) || (r.start! >= plusDays(start, -1) && r.start! <= plusDays(start, 1) && rowNameKey(r.name).split(" ").some((x) => words.has(x)));
  const rows = (w.listedReigns?.get(`${m[1]}|${division}`) ?? []).filter((r) => r.start?.length === 10 && (r.boxerId === null ? named(r) : r.boxerId === boxerId)).sort((a, b) => a.start!.localeCompare(b.start!));
  if (m[2] === " Interim") { // the lists have full champions only: an interim champion who appears on one later was made champion then
    const up = rows.find((r) => r.start! > start);
    return up ? { date: up.start!, how: "raised" } : null;
  }
  const second = (r: { category: string }) => /^secondary/.test(r.category);
  let row = rows.filter((r) => r.start! <= plusDays(start, 7) && (!r.end || r.end > start) && !(m[2] === " Super" && second(r))).sort((a, b) => Number(second(b)) - Number(second(a)) || b.start!.localeCompare(a.start!))[0];
  for (let next = row; next; ) { // the same champion's next row, the same day or within the month it took the body to list it: the title went on under another heading
    next = rows.find((r) => r !== next && row!.end?.length === 10 && r.start! >= row!.end && r.start! <= plusDays(row!.end, 31) && (m[2] === " Super" || !HIGHER.test(r.status ?? "")) && (r.end === null || r.end > row!.end!))!;
    if (next) row = next;
  }
  return row && !row.current && row.end?.length === 10 ? { date: row.end, how: endFromNote(row.endNote) } : null;
}

/** The champion a body's list names now for a full men's belt: of the WBA's two lines, a Super (or Unified, or Undisputed) champion is the Super title's, any other the plain title's. */
function listedNow(w: World, belt: string, division: string, sex: string): Belt["listed"] {
  const m = /^(WBA|WBC|IBF|WBO)( Super| Interim)? World /.exec(belt);
  if (!m || m[2] === " Interim" || sex === "female") return null;
  const r = (w.listedReigns?.get(`${m[1]}|${division}`) ?? []).filter((x) => x.current && x.start?.length === 10 && x.start <= w.today && (m[1] !== "WBA" || HIGHER.test(x.status ?? "") === (m[2] === " Super"))).sort((a, b) => a.category.localeCompare(b.category))[0];
  if (!r) return null;
  const same = r.boxerId === null ? w.boxers.filter((b) => b.sex !== "female" && rowNameKey(b.name) === rowNameKey(r.name)) : [];
  return { name: r.name, boxerId: r.boxerId ?? (same.length === 1 ? same[0].id : null), start: r.start! };
}

const SHAPE = /^(WBA|WBC|IBF|WBO)( Super| Interim)? World (.+?)(?: Champion)?$/;
/**
 * The belt a fight's title names, whatever the spelling (round 331). The supplier writes one belt several ways: with and without "Champion", and the WBA's super
 * welterweight title as "WBA Super World Welterweight" on a super welterweight fight. `key` is the same for all of them, `name` is the title in full, and the division
 * is the title's own when it names one (a minimumweight title filed under a light flyweight fight is still the minimumweight title). A title of any other shape is left as written.
 */
export function beltName(title: string, weightClass: string): { key: string; name: string; division: string; interimOf: string | null } {
  // round 338: The Ring's titles name their division too (a featherweight title on a fight filed at super featherweight made a second featherweight belt)
  const ring = /^The Ring (.+?)(?: Champion)?$/.exec(title.trim()), ringDivision = ring && normalizeDivision(ring[1]);
  if (ring && ringDivision) return { key: "the-ring", name: `The Ring ${ring[1]} Champion`, division: ringDivision, interimOf: null };
  const m = SHAPE.exec(title.trim());
  const named = m && normalizeDivision(m[3]);
  if (!m || !named) return { key: slugify(title), name: title, division: weightClass, interimOf: null };
  const [, body, mod = "", rest] = m;
  const slipped = mod === " Super" && named !== weightClass && normalizeDivision(`Super ${rest}`) === weightClass; // "Super World Welterweight" for "World Super Welterweight"
  const kind = slipped ? "" : mod;
  return { key: slugify(`${body}${kind} World`), name: `${body}${kind} World ${slipped ? "Super " : ""}${rest} Champion`, division: slipped ? weightClass : named, interimOf: kind === " Interim" ? slugify(`${body} World`) : null };
}
const lineKey = (orgId: number | null, sex: string, kind: string, division: string) => `${orgId ?? ""}|${kind}|${division}|${sex}`;

/** Every title at stake in a fight, the one it is listed under first (round 332: a unification is for several), each with the body it belongs to. */
export function boutTitles(w: World, b: BoutRow): { title: string; orgId: number | null }[] {
  if (!b.title) return [];
  const byCode = memo(w, "orgsByCode", () => new Map([...w.orgs.values()].map((o) => [o.name === "The Ring" ? "THE" : bodyCode(o.name) ?? o.name, o.id])));
  // the division counts too: Mayweather v Maidana II was for the WBC's welterweight and super welterweight titles (round 333)
  const keyOf = (title: string, orgId: number | null) => { const n = beltName(title, b.weightClass); return `${orgId ?? ""}|${n.key}|${n.division}`; };
  const out = [{ title: b.title, orgId: b.titleOrgId ?? null }], seen = new Set([keyOf(b.title, b.titleOrgId ?? null)]);
  for (const title of b.moreTitles ?? []) {
    const orgId = byCode.get(title.split(" ")[0].toUpperCase()) ?? null, key = keyOf(title, orgId);
    if (orgId !== null && !seen.has(key)) { seen.add(key); out.push({ title, orgId }); }
  }
  return out;
}
const slugOf = (orgName: string, title: string, division: string, sex: string) => [slugify(orgName), slugify(title), slugifyDivision(division), sex === "female" ? "women" : ""].filter(Boolean).join("-");

/**
 * Belts and their champions, rebuilt from the title fights in the data. A belt is one sanctioning body, one title name
 * (so an interim belt is its own line), one division and one sex. Walking its title fights in date order:
 *  - the first winner on record becomes champion ("first on record": the lineage before the data starts is unknown);
 *  - a vacant-title fight makes its winner champion (and ends any reign still running, as "vacated");
 *  - the champion beating a challenger is a defence; the champion losing hands the belt to the winner;
 *  - a draw keeps the belt; a no-contest changes nothing;
 *  - an interim champion who wins the same body's full title is no longer interim champion ("promoted"), and one who loses a fight for it has lost;
 *  - if neither fighter is the champion and the bout is for the title, the belt "passed" to the winner (the champion was stripped or retired).
 *  - an interim champion whom that list makes champion with no fight takes the full title that day;
 *  - a reign that Wikipedia's list of the body's champions ends outside the ring ends on that day (round 335, `listedEnd`): the next winner won a vacant belt.
 * What neither shows (The Ring's titles, women's titles and interim titles given up) is not guessed.
 */
export const belts = (w: World): Belt[] => memo(w, "belts", () => {
  const groups = new Map<string, { names: Map<string, number>; orgId: number | null; orgName: string; division: string; sex: "male" | "female"; interimOf: string | null; bouts: BoutRow[] }>();
  for (const b of w.bouts) {
    if (!b.title || b.upcoming || !b.method || b.status === "cancelled" || b.method === "NC") continue;
    const sex = w.byId.get(b.redId)?.sex ?? "male";
    for (const { title, orgId } of boutTitles(w, b)) {
    const org = orgId ? w.orgs.get(orgId) : undefined;
    const orgName = org?.name ?? "Unsanctioned";
    const n = beltName(title, b.weightClass);
    const key = lineKey(orgId, sex, n.key, n.division);
    const g = groups.get(key) ?? groups.set(key, { names: new Map(), orgId: org?.id ?? null, orgName, division: n.division, sex, interimOf: n.interimOf && lineKey(orgId, sex, n.interimOf, n.division), bouts: [] }).get(key)!;
    g.names.set(n.name, (g.names.get(n.name) ?? 0) + 1);
    g.bouts.push(b);
    }
  }
  const cutoff = monthsAgo(w.today, 18);
  const out: Belt[] = [];
  const raised = new Map<string, { boxerId: number; date: string }[]>(); // full belt -> the interim champions made its champion with no fight; so the interim belts are walked first
  for (const [key, { names, interimOf, bouts, ...rest }] of [...groups].sort((a, b) => Number(!a[1].interimOf) - Number(!b[1].interimOf))) {
    const title = [...names].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]; // the spelling used most
    const meta = { ...rest, title, slug: slugOf(rest.orgName, title, rest.division, rest.sex) };
    const full = (interimOf && groups.get(interimOf)?.bouts) || []; // an interim belt's walk also sees the fights for the full title
    let f = 0;
    const reigns: Reign[] = [];
    let cur = null as Reign | null;
    const end = (r: Reign, date: string, how: Reign["endedBy"], boutId: number | null) => { r.end = date; r.endedBy = how; r.endedByBoutId = boutId; r.days = daysBetween(r.start, date); };
    const crown = (boxerId: number, b: { date: string; id: number | null }, opponentId: number | null, how: HowWon): Reign => {
      const r: Reign = { n: reigns.length + 1, boxerId, start: b.date, end: null, boutId: b.id, opponentId, how, defenses: [], draws: 0, endedBy: null, endedByBoutId: null, days: 0 };
      reigns.push(r);
      return r;
    };
    const settleInterim = (before: string | null) => { // full-title fights up to a date (null: all): the interim champion in one either moved up or lost
      for (; f < full.length && (before === null || full[f].date < before); f++) {
        const b = full[f], winner = hasWinner(b.method) ? b.winnerId : null;
        if (cur && winner && b.date > cur.start && (b.redId === cur.boxerId || b.blueId === cur.boxerId)) { end(cur, b.date, winner === cur.boxerId ? "promoted" : "lost", b.id); cur = null; }
      }
    };
    const settleListed = (before: string | null) => { // a few days' grace: a list may date a fight by another time zone, and a loss in the ring is the fight's to tell
      const l = cur && listedEnd(w, cur.boxerId, title, rest.division, cur.start);
      if (cur && l && (before === null ? l.date <= w.today : l.date < plusDays(before, -3))) {
        end(cur, l.date, l.how, null);
        if (interimOf && l.how === "raised") (raised.get(interimOf) ?? raised.set(interimOf, []).get(interimOf)!).push({ boxerId: cur.boxerId, date: l.date });
        cur = null;
      }
    };
    const ups = (raised.get(key) ?? []).sort((a, b) => a.date.localeCompare(b.date));
    const settleRaised = (before: string | null) => {
      while (ups.length && (before === null || ups[0].date < before)) {
        const u = ups.shift()!;
        if (u.date > w.today || cur?.boxerId === u.boxerId) continue;
        if (cur && (/^WBA/.test(title) || cur.start >= u.date)) continue; // the WBA may have two champions at once
        if (cur) end(cur, u.date, "elsewhere", null);
        cur = crown(u.boxerId, { date: u.date, id: null }, null, "raised");
        settleListed(before);
      }
    };
    for (const b of bouts) { // w.bouts is chronological
      settleInterim(b.date);
      settleListed(b.date);
      settleRaised(b.date);
      const winner = hasWinner(b.method) ? b.winnerId : null;
      if (!winner) { if (cur && (b.redId === cur.boxerId || b.blueId === cur.boxerId)) cur.draws++; continue; }
      const loser = winner === b.redId ? b.blueId : b.redId;
      if (!cur) cur = crown(winner, b, loser, !b.titleVacant && reigns.at(-1)?.endedBy === "elsewhere" ? "inherited" : b.titleVacant || reigns.length ? "vacant" : "first");
      else if (b.titleVacant) { end(cur, b.date, "vacated", b.id); cur = crown(winner, b, loser, "vacant"); }
      else if (winner === cur.boxerId) cur.defenses.push({ boutId: b.id, opponentId: loser, date: b.date, method: b.method, endRound: b.endRound });
      else if (loser === cur.boxerId) { end(cur, b.date, "lost", b.id); cur = crown(winner, b, loser, "won"); }
      else { end(cur, b.date, "passed", b.id); cur = crown(winner, b, null, "inherited"); }
    }
    settleInterim(null);
    settleListed(null);
    settleRaised(null);
    const last = reigns[reigns.length - 1];
    if (last && !last.end) last.days = daysBetween(last.start, w.today);
    const current = last && !last.end ? last : null;
    const lastDate = bouts[bouts.length - 1].date;
    const holder = current && w.byId.get(current.boxerId);
    const stale = !!current && (!holder?.active || lastDate < cutoff || retiredByList(w, holder));
    const now = current && !stale ? null : listedNow(w, title, rest.division, rest.sex);
    const listed = now && (!last || (now.start >= (last.end ?? last.start) && !(current && now.boxerId === current.boxerId))) ? now : null;
    out.push({ ...meta, listed, reigns, titleFights: bouts.length, firstDate: bouts[0].date, lastDate, current, stale });
  }
  for (const b of out) { // one fighter is not put on both of the WBA's lines: a list does not always say that its first champion is the Super one
    if (!b.listed || !/^WBA World /.test(b.title)) continue;
    const sup = out.find((x) => x.sex === b.sex && x.division === b.division && /^WBA Super World /.test(x.title));
    if (sup && b.listed.boxerId !== null && (sup.listed?.boxerId ?? sup.current?.boxerId) === b.listed.boxerId) b.listed = null;
  }
  return out.sort((a, b) => a.division.localeCompare(b.division) || a.orgName.localeCompare(b.orgName) || a.title.localeCompare(b.title));
});

/** A belt by its address. The address of any other spelling of its title (each was a belt of its own before round 331) finds it too. */
export const beltBySlug = (w: World, slug: string): Belt | undefined => memo(w, "beltIndex", () => {
  const m = new Map(belts(w).map((b) => [b.slug, b]));
  for (const b of w.bouts) {
    for (const { title, orgId } of boutTitles(w, b)) {
    const old = slugOf((orgId ? w.orgs.get(orgId)?.name : undefined) ?? "Unsanctioned", title, b.weightClass, w.byId.get(b.redId)?.sex ?? "male");
    if (!m.has(old)) { const belt = beltOfTitle(w, b, title, orgId); if (belt) m.set(old, belt); }
    }
  }
  return m;
}).get(slug);

/** The belt a title of a fight names, or undefined when it has no decided fight yet. */
export function beltOfTitle(w: World, b: BoutRow, title: string, orgId: number | null): Belt | undefined {
  const n = beltName(title, b.weightClass), sex = w.byId.get(b.redId)?.sex ?? "male";
  return belts(w).find((x) => x.orgId === orgId && x.division === n.division && x.sex === sex && beltName(x.title, x.division).key === n.key);
}

export interface HeldBelt { belt: Belt; reign: Reign }

/** Every reign a fighter has had, newest first. */
export const reignsOf = (w: World, boxerId: number): HeldBelt[] =>
  (memo(w, "reignsByBoxer", () => {
    const m = new Map<number, HeldBelt[]>();
    for (const belt of belts(w)) for (const reign of belt.reigns) (m.get(reign.boxerId) ?? m.set(reign.boxerId, []).get(reign.boxerId)!).push({ belt, reign });
    for (const l of m.values()) l.sort((a, b) => b.reign.start.localeCompare(a.reign.start));
    return m;
  }).get(boxerId) ?? []);

/** Belts a fighter holds right now (a live reign, even if the belt looks dormant). */
export const beltsHeld = (w: World, boxerId: number): Belt[] => reignsOf(w, boxerId).filter((h) => h.reign.end === null).map((h) => h.belt);

export interface BeltStats {
  champions: number;
  longest: Reign | null;
  mostDefenses: Reign | null;
  mostReigns: { boxer: BoxerFull; reigns: number } | null;
  totalDefenses: number;
}

export function beltStats(w: World, belt: Belt): BeltStats {
  const longest = belt.reigns.reduce<Reign | null>((m, r) => (!m || r.days > m.days ? r : m), null);
  const mostDefenses = belt.reigns.reduce<Reign | null>((m, r) => (!m || r.defenses.length > m.defenses.length ? r : m), null);
  const count = new Map<number, number>();
  for (const r of belt.reigns) count.set(r.boxerId, (count.get(r.boxerId) ?? 0) + 1);
  const top = [...count].sort((a, b) => b[1] - a[1])[0];
  const boxer = top ? w.byId.get(top[0]) : undefined;
  return { champions: count.size, longest, mostDefenses, mostReigns: boxer && top[1] > 1 ? { boxer, reigns: top[1] } : null, totalDefenses: belt.reigns.reduce((s, r) => s + r.defenses.length, 0) };
}

/** "Global Boxing Council (GBC) · World Title", names in the reader's language. The division is shown separately. */
export const beltLabel = (b: Belt, t: T): string => `${t.name(b.orgName)} · ${t.name(b.title)}`;

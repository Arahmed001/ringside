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
  if (!own.length) return null;
  if (own.some((d) => yearsApart(d, date) < ERA_YEARS)) return null;
  const s = [...own].sort();
  return `the held ${name} boxed ${s[0].slice(0, 4)}${s.at(-1)!.slice(0, 4) !== s[0].slice(0, 4) ? `-${s.at(-1)!.slice(0, 4)}` : ""}, not ${date.slice(0, 4)}`;
}

/** A fighter's own held fight dates: not cancelled, not added from Wikipedia. */
export function ownDates(bouts: { x: string | null; status: string | null; date: string }[]): string[] {
  return bouts.filter((b) => b.status !== "cancelled" && !(b.x ?? "").startsWith(WIKI_BOUT_PREFIX) && b.date).map((b) => b.date);
}

export interface WrongEra {
  bout: { id: number; ext: string; date: string; other: string; otherSlug: string | null };
  namesake: { id: number; ext: string; name: string; slug: string | null; boxed: string };
  why: string;
  /** the right person when the site holds exactly one: the same name (or one middle name more or less) with held fights within 15 years */
  right: { id: number; ext: string; name: string; slug: string | null } | null;
  /** the right person already holds this fight (the same opponent within three days): the namesake's is a copy */
  copyOf: { id: number; ext: string } | null;
}

export function wrongEraFights(main: DatabaseSync): WrongEra[] {
  const bouts = main.prepare(`SELECT b.id, b.external_id x, b.red_id r, b.blue_id u, b.status, e.date FROM bouts b JOIN events e ON e.id = b.event_id WHERE e.date IS NOT NULL`).all() as
    { id: number; x: string | null; r: number; u: number; status: string | null; date: string }[];
  const byBoxer = new Map<number, typeof bouts>();
  for (const b of bouts) for (const k of [b.r, b.u]) (byBoxer.get(k) ?? byBoxer.set(k, []).get(k)!).push(b);
  const boxers = main.prepare("SELECT id, external_id ext, name, slug FROM boxers").all() as { id: number; ext: string; name: string; slug: string | null }[];
  const byId = new Map(boxers.map((b) => [b.id, b]));
  const bySurname = new Map<string, typeof boxers>();
  const last = (n: string) => n.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z ]/g, " ").trim().split(/\s+/).filter((w) => !["jr", "sr", "ii", "iii"].includes(w)).at(-1) ?? "";
  for (const b of boxers) (bySurname.get(last(b.name)) ?? bySurname.set(last(b.name), []).get(last(b.name))!).push(b);
  const out: WrongEra[] = [];
  for (const b of bouts) {
    if (!(b.x ?? "").startsWith(WIKI_BOUT_PREFIX) || b.status === "cancelled") continue;
    for (const [me, other] of [[b.r, b.u], [b.u, b.r]] as const) {
      const nm = byId.get(me), ot = byId.get(other);
      if (!nm || !ot) continue;
      const own = ownDates(byBoxer.get(me) ?? []);
      const why = eraRefusal(nm.name, own, b.date);
      if (!why) continue;
      const near = (id: number) => (byBoxer.get(id) ?? []).some((q) => q.status !== "cancelled" && q.id !== b.id && yearsApart(q.date, b.date) < ERA_YEARS);
      const cands = (bySurname.get(last(nm.name)) ?? []).filter((c) => c.id !== me && c.id !== other && sameName(c.name, nm.name) && near(c.id));
      const right = cands.length === 1 ? cands[0] : null;
      const copy = right ? (byBoxer.get(right.id) ?? []).find((q) => q.status !== "cancelled" && (q.r === other || q.u === other) && yearsApart(q.date, b.date) * 365.25 <= 3) : undefined;
      const s = [...own].sort();
      out.push({ bout: { id: b.id, ext: b.x!, date: b.date, other: ot.name, otherSlug: ot.slug },
        namesake: { id: nm.id, ext: nm.ext, name: nm.name, slug: nm.slug, boxed: s[0].slice(0, 4) === s.at(-1)!.slice(0, 4) ? `in ${s[0].slice(0, 4)}` : `${s[0].slice(0, 4)}-${s.at(-1)!.slice(0, 4)}` }, why,
        right: right ? { id: right.id, ext: right.ext, name: right.name, slug: right.slug } : null, copyOf: copy?.x ? { id: copy.id, ext: copy.x } : null });
    }
  }
  return out.sort((a, b) => a.namesake.name.localeCompare(b.namesake.name) || a.bout.date.localeCompare(b.bout.date));
}

/**
 * The drafted corrections, grouped by namesake: a fights.json drop/keep where the right person already holds the fight; else a fighters.json `split`
 * into the right person's profile (`splitInto`) where the site holds them; else a split to a new profile of their own (as round 281's drafts).
 */
export function wrongEraDrafts(list: WrongEra[], decided: string) {
  const fights: { drop: string; keep: string; reason: string; decided: string }[] = [];
  const fighters: { split: string; bouts: string[]; splitInto?: string; name?: string; newId?: string; reason: string; decided: string }[] = [];
  const groups = new Map<string, WrongEra[]>();
  for (const w of list) {
    if (w.copyOf) { fights.push({ drop: w.bout.ext, keep: w.copyOf.ext, reason: `${w.namesake.name} v ${w.bout.other} ${w.bout.date} was added from Wikipedia onto a namesake who boxed ${w.namesake.boxed}; ${w.right!.name} already holds the fight.`, decided }); continue; }
    const k = `${w.namesake.ext}|${w.right?.ext ?? ""}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(w);
  }
  for (const g of groups.values()) {
    const n = g[0].namesake, r = g[0].right;
    const fightsText = g.map((w) => `v ${w.bout.other} ${w.bout.date}`).join("; ");
    if (r) fighters.push({ split: n.ext, bouts: g.map((w) => w.bout.ext), splitInto: r.ext, reason: `Added from Wikipedia onto ${n.name}, who boxed ${n.boxed}; they are ${r.name}'s: ${fightsText}.`, decided });
    else fighters.push({ split: n.ext, bouts: g.map((w) => w.bout.ext), name: n.name, newId: `split:${(n.slug ?? n.ext).toLowerCase().replace(/[^a-z0-9-]/g, "-")}-${g[0].bout.date.slice(0, 4)}`,
      reason: `Added from Wikipedia onto ${n.name}, who boxed ${n.boxed}; the site holds no other ${n.name} of that era, so they move to a profile of their own: ${fightsText}.`, decided });
  }
  return { fights, fighters };
}

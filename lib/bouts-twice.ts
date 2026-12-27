import type { DatabaseSync } from "node:sqlite";
import { namesShareWord } from "./name-words";
import { matchFor, rowFor, type CachedRecord } from "./wiki-record";

/**
 * Round 278 (the owner's options 3 and 5, 2026-12-27): held fights that look like the same fight twice. A pair is two fights of one fighter, at most
 * three days apart, with the same outcome for that fighter (both wins, both losses or both draws), against the same opponent or against two opponents
 * whose names share a word of four letters or more ("Jorge Garcia" and "Jorge Garcia Perez": production's Charles Conwell, 19 and 20 April 2025). The
 * copy adds a win or a loss that never happened, so a record can come to more than the official total (a disputed one). Reads only; a correction removes
 * the copy.
 */
export interface TwiceSide { bout: number; ext: string | null; date: string; opponent: string; method: string | null }
export interface TwicePair { fighter: string; fighterSlug: string | null; fighterId: number; outcome: "win" | "loss" | "draw"; a: TwiceSide; b: TwiceSide; sameOpponent: boolean }

export const TWICE_DAYS = 3;

export { namesShareWord } from "./name-words";

export function heldTwice(main: DatabaseSync, o: { fighterIds?: number[] } = {}): TwicePair[] {
  const only = o.fighterIds ? new Set(o.fighterIds) : null;
  // (a database without bout ids, such as an older test's, gives none: the drafted entries need them)
  const hasExt = (main.prepare("PRAGMA table_info(bouts)").all() as { name: string }[]).some((c) => c.name === "external_id");
  const rows = main.prepare(`SELECT b.id, ${hasExt ? "b.external_id" : "NULL"} x, e.date, b.red_id r, b.blue_id u, b.winner_id w, b.method m FROM bouts b JOIN events e ON e.id = b.event_id
    WHERE COALESCE(b.status, '') <> 'cancelled' AND b.method IS NOT NULL AND b.method <> 'NC' AND e.date IS NOT NULL ORDER BY e.date, b.id`).all() as
    { id: number; x: string | null; date: string; r: number; u: number; w: number | null; m: string }[];
  const byFighter = new Map<number, { bout: number; ext: string | null; date: string; t: number; opp: number; out: "win" | "loss" | "draw"; m: string }[]>();
  for (const x of rows) {
    const out = (me: number): "win" | "loss" | "draw" => (x.w === null ? "draw" : x.w === me ? "win" : "loss");
    for (const [me, opp] of [[x.r, x.u], [x.u, x.r]] as const) {
      if (only && !only.has(me)) continue;
      (byFighter.get(me) ?? byFighter.set(me, []).get(me)!).push({ bout: x.id, ext: x.x, date: x.date, t: Date.parse(x.date), opp, out: out(me), m: x.m });
    }
  }
  const who = main.prepare("SELECT name, slug FROM boxers WHERE id = ?");
  const name = new Map<number, { name: string; slug: string | null }>();
  const nm = (id: number) => name.get(id) ?? (name.set(id, (who.get(id) as { name: string; slug: string | null } | undefined) ?? { name: `#${id}`, slug: null }).get(id)!);
  const out: TwicePair[] = [], seen = new Set<string>();
  for (const [me, fs] of byFighter) {
    for (let i = 0; i < fs.length; i++) for (let j = i + 1; j < fs.length && fs[j].t - fs[i].t <= TWICE_DAYS * 86400000; j++) {
      const a = fs[i], b = fs[j];
      if (a.out !== b.out || a.bout === b.bout) continue;
      const same = a.opp === b.opp;
      if (!same && !namesShareWord(nm(a.opp).name, nm(b.opp).name)) continue;
      const key = `${Math.min(a.bout, b.bout)}|${Math.max(a.bout, b.bout)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ fighter: nm(me).name, fighterSlug: nm(me).slug, fighterId: me, outcome: a.out, sameOpponent: same,
        a: { bout: a.bout, ext: a.ext, date: a.date, opponent: nm(a.opp).name, method: a.m }, b: { bout: b.bout, ext: b.ext, date: b.date, opponent: nm(b.opp).name, method: b.m } });
    }
  }
  return out.sort((x, y) => y.a.date.localeCompare(x.a.date) || x.fighter.localeCompare(y.fighter));
}

export const twiceLine = (p: TwicePair) => `${p.fighter}: ${p.outcome} v ${p.a.opponent}${p.a.method ? ` ${p.a.method}` : ""} ${p.a.date} (/bouts/${p.a.bout}) and ${p.outcome} v ${p.b.opponent}${p.b.method ? ` ${p.b.method}` : ""} ${p.b.date} (/bouts/${p.b.bout})${p.sameOpponent ? "" : " (two opponent profiles)"}`;

/**
 * Round 279 (the owner's options 1 and 4): which copy to keep. The one the fighter's Wikipedia record tells (date within a day, the opponent's name,
 * and the method when both name one), read from the page cache; otherwise the one with more held around it (weigh-ins, officials, scorecards, corners,
 * punch counts, purses); otherwise nothing is suggested. `wiki` is what the record says of each copy (null: no cached page).
 */
export interface TwiceAdvice { keep: "a" | "b" | null; why: string; wiki: { a: string | null; b: string | null } }

const DETAIL_TABLES = ["weigh_ins", "officials", "scorecards", "corners", "punch_stats", "purses"];

export function adviseTwice(main: DatabaseSync, p: TwicePair, rec: CachedRecord | null): TwiceAdvice {
  const say = (x: TwiceSide) => { if (!rec) return null; const r = rowFor(rec, x.date, x.opponent); return r ? `${r.result} v ${r.opponent}${r.method ? `, ${r.method}` : ""}, ${r.date}` : "not in the record"; };
  const wiki = { a: say(p.a), b: say(p.b) };
  // the name as the record spells it counts twice a name that only shares a word; the same method adds one
  const fit = (x: TwiceSide) => { if (!rec) return 0; const m = matchFor(rec, x.date, x.opponent); if (!m) return 0;
    return (m.strong ? 2 : 1) * 2 + (m.row.method && x.method && m.row.method.toUpperCase() === x.method.toUpperCase() ? 1 : 0); };
  const fa = fit(p.a), fb = fit(p.b);
  if (fa !== fb) return { keep: fa > fb ? "a" : "b", why: `the copy ${fa > fb ? `v ${p.a.opponent} (${p.a.method})` : `v ${p.b.opponent} (${p.b.method})`} is the one ${rec!.page.replace(/_/g, " ")}'s Wikipedia record tells best`, wiki };
  const tables = DETAIL_TABLES.filter((t) => main.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t));
  const detail = (bout: number) => tables.reduce((n, t) => n + Number((main.prepare(`SELECT COUNT(*) n FROM ${t} WHERE bout_id = ?`).get(bout) as { n: number }).n), 0);
  const da = detail(p.a.bout), db = detail(p.b.bout);
  if (da !== db) return { keep: da > db ? "a" : "b", why: `the copy ${da > db ? `v ${p.a.opponent}` : `v ${p.b.opponent}`} has more held with it (${Math.max(da, db)} detail row(s) against ${Math.min(da, db)})`, wiki };
  return { keep: null, why: rec ? "Wikipedia's record does not tell the two apart and neither holds more: decide from the fighter's record" : "no cached Wikipedia record and neither copy holds more: decide from the fighter's record", wiki };
}

/** A ready-to-paste data/corrections/fights.json entry, or null when no copy is suggested or a copy has no bout id. */
export function draftEntry(p: TwicePair, adv: TwiceAdvice, decided: string): { drop: string; keep: string; reason: string; decided: string } | null {
  if (!adv.keep) return null;
  const [keep, drop] = adv.keep === "a" ? [p.a, p.b] : [p.b, p.a];
  if (!keep.ext || !drop.ext) return null;
  return { drop: drop.ext, keep: keep.ext,
    reason: `${p.fighter}'s ${p.outcome} is held twice: v ${p.a.opponent} ${p.a.method ?? ""} ${p.a.date} and v ${p.b.opponent} ${p.b.method ?? ""} ${p.b.date}${p.sameOpponent ? "" : " (two opponent profiles)"}. Kept: ${adv.why}.`.replace(/ +/g, " "),
    decided };
}


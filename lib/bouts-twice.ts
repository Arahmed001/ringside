import type { DatabaseSync } from "node:sqlite";

/**
 * Round 278 (the owner's options 3 and 5, 2026-12-27): held fights that look like the same fight twice. A pair is two fights of one fighter, at most
 * three days apart, with the same outcome for that fighter (both wins, both losses or both draws), against the same opponent or against two opponents
 * whose names share a word of four letters or more ("Jorge Garcia" and "Jorge Garcia Perez": production's Charles Conwell, 19 and 20 April 2025). The
 * copy adds a win or a loss that never happened, so a record can come to more than the official total (a disputed one). Reads only; a correction removes
 * the copy.
 */
export interface TwicePair { fighter: string; fighterSlug: string | null; outcome: "win" | "loss" | "draw";
  a: { bout: number; date: string; opponent: string; method: string | null }; b: { bout: number; date: string; opponent: string; method: string | null }; sameOpponent: boolean }

export const TWICE_DAYS = 3;

const words = (name: string) => new Set(name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4));
export function namesShareWord(x: string, y: string): boolean { const a = words(x); for (const w of words(y)) if (a.has(w)) return true; return false; }

export function heldTwice(main: DatabaseSync, o: { fighterIds?: number[] } = {}): TwicePair[] {
  const only = o.fighterIds ? new Set(o.fighterIds) : null;
  const rows = main.prepare(`SELECT b.id, e.date, b.red_id r, b.blue_id u, b.winner_id w, b.method m FROM bouts b JOIN events e ON e.id = b.event_id
    WHERE COALESCE(b.status, '') <> 'cancelled' AND b.method IS NOT NULL AND b.method <> 'NC' AND e.date IS NOT NULL ORDER BY e.date, b.id`).all() as
    { id: number; date: string; r: number; u: number; w: number | null; m: string }[];
  const byFighter = new Map<number, { bout: number; date: string; t: number; opp: number; out: "win" | "loss" | "draw"; m: string }[]>();
  for (const x of rows) {
    const out = (me: number): "win" | "loss" | "draw" => (x.w === null ? "draw" : x.w === me ? "win" : "loss");
    for (const [me, opp] of [[x.r, x.u], [x.u, x.r]] as const) {
      if (only && !only.has(me)) continue;
      (byFighter.get(me) ?? byFighter.set(me, []).get(me)!).push({ bout: x.id, date: x.date, t: Date.parse(x.date), opp, out: out(me), m: x.m });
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
      out.push({ fighter: nm(me).name, fighterSlug: nm(me).slug, outcome: a.out, sameOpponent: same,
        a: { bout: a.bout, date: a.date, opponent: nm(a.opp).name, method: a.m }, b: { bout: b.bout, date: b.date, opponent: nm(b.opp).name, method: b.m } });
    }
  }
  return out.sort((x, y) => y.a.date.localeCompare(x.a.date) || x.fighter.localeCompare(y.fighter));
}

export const twiceLine = (p: TwicePair) => `${p.fighter}: ${p.outcome} v ${p.a.opponent}${p.a.method ? ` ${p.a.method}` : ""} ${p.a.date} (/bouts/${p.a.bout}) and ${p.outcome} v ${p.b.opponent}${p.b.method ? ` ${p.b.method}` : ""} ${p.b.date} (/bouts/${p.b.bout})${p.sameOpponent ? "" : " (two opponent profiles)"}`;

import type { DatabaseSync } from "node:sqlite";
import { DIVISIONS } from "./divisions";

/**
 * Round 270 (from round 269's check, lib/division-check.ts): which fights the site holds in a division far from both fighters' own, from the database alone,
 * so the load (lib/ingest.ts, the owner's option 3), the audit (lib/vendor-audit.ts, option 2) and the fight's page (option 5) ask the same question as the
 * Retirement rounds check, which adds the sources.
 */
const idx = new Map(DIVISIONS.map((d, i) => [d.name, i]));
const yearsApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / (365.25 * 86_400_000);

/** The division most of a fighter's other fights within three years are in (at least two), or null. */
export function usualDivision(fights: { id: number; date: string; wc: string | null }[], except: number, date: string): string | null {
  const n = new Map<string, number>();
  for (const f of fights) if (f.id !== except && f.wc && idx.has(f.wc) && yearsApart(f.date, date) <= 3) n.set(f.wc, (n.get(f.wc) ?? 0) + 1);
  const [best, second] = [...n.entries()].sort((a, b) => b[1] - a[1]);
  if (!best || best[1] < 2 || (second && second[1] === best[1])) return null;
  return best[0];
}

/**
 * Whether a held division is far from both fighters' own, and the likely one; null when it is not listed. `stored` are the divisions the site keeps on
 * each fighter's profile: the held division must be far from those too, because a fighter whose wrongly labelled fights outnumber the right ones would
 * otherwise have the one right fight listed (Justin Pauldo, a lightweight, with three "Light Heavyweight" fights). The likely division is not held to the
 * profile's: a profile keeps the latest division (Mayweather and Castillo are both kept at Welterweight; their 2002 fight was at Lightweight).
 */
export function farDivision(held: string, a: string | null, b: string | null, stored: [string | null, string | null] = [null, null]): string | null {
  const h = idx.get(held), i = a ? idx.get(a) : undefined, j = b ? idx.get(b) : undefined;
  if (h === undefined || i === undefined || j === undefined || Math.abs(i - j) > 1) return null;
  if (Math.abs(h - i) < 2 || Math.abs(h - j) < 2) return null;
  const s = stored.map((x) => (x ? idx.get(x) : undefined)).filter((x): x is number => x !== undefined);
  if (s.some((x) => Math.abs(h - x) < 2)) return null;
  return DIVISIONS[Math.max(i, j)]!.name;
}


export interface FarFight { id: number; ext: string | null; date: string; red: string; blue: string; rt: string | null; ut: string | null; wc: string; usual: [string, string]; likely: string }
interface Row { id: number; ext: string | null; date: string; red_id: number; blue_id: number; red: string; blue: string; rt: string | null; ut: string | null; wc: string | null; rw: string | null; uw: string | null }
const SELECT = `SELECT b.id, b.external_id ext, e.date, b.red_id, b.blue_id, r.name red, u.name blue, r.wikipedia_title rt, u.wikipedia_title ut, b.weight_class wc, r.weight_class rw, u.weight_class uw
    FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id
    WHERE COALESCE(b.status, '') <> 'cancelled'`;

const judge = (rows: Row[], by: Map<number, { id: number; date: string; wc: string | null }[]>, only?: Set<number>) => {
  const out: FarFight[] = [];
  let checked = 0;
  for (const r of rows) {
    if (only && !only.has(r.id)) continue;
    if (!r.wc || !idx.has(r.wc)) continue;
    checked++;
    const a = usualDivision(by.get(r.red_id) ?? [], r.id, r.date), b = usualDivision(by.get(r.blue_id) ?? [], r.id, r.date);
    const likely = farDivision(r.wc, a, b, [r.rw, r.uw]);
    if (likely) out.push({ id: r.id, ext: r.ext, date: r.date, red: r.red, blue: r.blue, rt: r.rt, ut: r.ut, wc: r.wc, usual: [a!, b!], likely });
  }
  return { checked, fights: out };
};
const byFighter = (rows: Row[]) => {
  const by = new Map<number, { id: number; date: string; wc: string | null }[]>();
  for (const r of rows) for (const x of [r.red_id, r.blue_id]) { const l = by.get(x) ?? []; l.push({ id: r.id, date: r.date, wc: r.wc }); by.set(x, l); }
  return by;
};

/** Every fight held so (or only the ids given: the fights a load just wrote). */
export function farDivisionFights(main: DatabaseSync, only?: Set<number>): { checked: number; fights: FarFight[] } {
  const rows = main.prepare(SELECT).all() as unknown as Row[];
  return judge(rows, byFighter(rows), only);
}

/** One fight (its page): read from the two fighters' fights only. */
export function farDivisionOf(main: DatabaseSync, boutId: number): FarFight | null {
  const pair = main.prepare("SELECT red_id, blue_id FROM bouts WHERE id = ?").get(boutId) as { red_id: number; blue_id: number } | undefined;
  if (!pair) return null;
  const rows = main.prepare(`${SELECT} AND (b.red_id IN (?, ?) OR b.blue_id IN (?, ?))`).all(pair.red_id, pair.blue_id, pair.red_id, pair.blue_id) as unknown as Row[];
  return judge(rows, byFighter(rows), new Set([boutId])).fights[0] ?? null;
}

/** The issue code a load marks such a fight with (the owner's option 3), and the fights the last load marked. */
export const DIVISION_ISSUE = "division_far";
export function freshDivisionRefs(main: DatabaseSync): Set<string> {
  try {
    const run = main.prepare("SELECT MAX(id) id FROM ingest_runs").get() as { id: number | null } | undefined;
    if (!run?.id) return new Set();
    return new Set((main.prepare("SELECT ref FROM ingest_issues WHERE run_id = ? AND code = ?").all(run.id, DIVISION_ISSUE) as { ref: string }[]).map((x) => x.ref));
  } catch { return new Set(); }
}

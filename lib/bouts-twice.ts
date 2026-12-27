import type { DatabaseSync } from "node:sqlite";
import { namesShareWord } from "./name-words";
import { matchFor, recordReaches, recordSpan, rowFor, type CachedRecord } from "./wiki-record";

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
export interface TwiceAdvice { keep: "a" | "b" | null; why: string; wiki: { a: string | null; b: string | null };
  /** round 280 (option 3): when the copy to keep is dated otherwise than Wikipedia's record (a drop/keep correction leaves the date as it is) */
  dateNote?: string | null }

const DETAIL_TABLES = ["weigh_ins", "officials", "scorecards", "corners", "punch_stats", "purses"];

export function adviseTwice(main: DatabaseSync, p: TwicePair, rec: CachedRecord | null, stand: StandIn[] = []): TwiceAdvice {
  const who = rec ? rec.page.replace(/_/g, " ") : "";
  const span = rec ? recordSpan(rec) : null;
  const say = (x: TwiceSide) => { if (!rec) return null; const r = rowFor(rec, x.date, x.opponent); if (r) return `${r.result} v ${r.opponent}${r.method ? `, ${r.method}` : ""}, ${r.date}`;
    return recordReaches(rec, x.date) ? "not in the record" : `not in the record, which ${span ? `runs ${span.first.slice(0, 4)}-${span.last.slice(0, 4)}` : "has no dates"}`; };
  const wiki = { a: say(p.a), b: say(p.b) };
  const ma = rec ? matchFor(rec, p.a.date, p.a.opponent) : null, mb = rec ? matchFor(rec, p.b.date, p.b.opponent) : null;
  // the same name counts twice a name that only shares the surname or a word; the same method adds one; between equal scores the nearer spelling wins
  const fit = (x: TwiceSide, m: typeof ma) => !m ? 0 : (m.strong ? 2 : 1) * 2 + (m.row.method && x.method && m.row.method.toUpperCase() === x.method.toUpperCase() ? 1 : 0);
  const fa = fit(p.a, ma), fb = fit(p.b, mb);
  const nearer = fa === fb && fa > 0 && ma && mb && ma.distance !== mb.distance ? (ma.distance < mb.distance ? "a" : "b") : null;
  const pick: "a" | "b" | null = fa !== fb ? (fa > fb ? "a" : "b") : nearer;
  const noteFor = (k: "a" | "b") => { const m = k === "a" ? ma : mb, x = k === "a" ? p.a : p.b;
    return m && m.row.date !== x.date ? `Wikipedia dates it ${m.row.date}, the kept copy ${x.date}: the date stays as held (a drop/keep correction does not change it)` : null; };
  if (pick) {
    const x = pick === "a" ? p.a : p.b, m = pick === "a" ? ma! : mb!;
    const why = nearer ? `the copy v ${x.opponent} (${x.method}) is spelled nearest to "${m.row.opponent}" in ${who}'s Wikipedia record`
      : `the copy v ${x.opponent} (${x.method}) is the one ${who}'s Wikipedia record tells best`;
    return { keep: pick, why, wiki, dateNote: noteFor(pick) };
  }
  // round 282 (the owner's option 4): the two opponents are a stand-in pair with the stand-in named: the copy against the stand-in goes
  const si = !p.sameOpponent ? stand.find((x) => x.standIn && [x.a, x.b].includes(p.a.opponent) && [x.a, x.b].includes(p.b.opponent)) : undefined;
  if (si) {
    const keep: "a" | "b" = (p.a.opponent === si.standIn ? "b" : "a"), x = keep === "a" ? p.a : p.b;
    return { keep, why: `the copy v ${x.opponent} is kept: ${si.standIn} stands in for ${x.opponent} for ${si.fighters.length} fighters (${si.why})${rec && !ma && !mb ? `; ${who}'s Wikipedia record has neither fight` : ""}`, wiki };
  }
  // round 280 (option 4): neither copy in a record that reaches their date: both are doubtful, and no copy is suggested
  if (rec && !ma && !mb && recordReaches(rec, p.a.date))
    return { keep: null, why: `neither fight is in ${who}'s Wikipedia record, which reaches that date: both are doubtful; check the vendor's page before removing either`, wiki };
  const tables = DETAIL_TABLES.filter((t) => main.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t));
  const detail = (bout: number) => tables.reduce((n, t) => n + Number((main.prepare(`SELECT COUNT(*) n FROM ${t} WHERE bout_id = ?`).get(bout) as { n: number }).n), 0);
  const da = detail(p.a.bout), db = detail(p.b.bout);
  if (da !== db) return { keep: da > db ? "a" : "b", why: `the copy ${da > db ? `v ${p.a.opponent}` : `v ${p.b.opponent}`} has more held with it (${Math.max(da, db)} detail row(s) against ${Math.min(da, db)})`, wiki };
  const cannot = rec && !ma && !mb ? `${who}'s Wikipedia record ${span ? `runs ${span.first.slice(0, 4)}-${span.last.slice(0, 4)}` : "has no dates"}, so it cannot tell, and neither copy holds more`
    : rec ? "Wikipedia's record does not tell the two apart and neither copy holds more" : "no cached Wikipedia record and neither copy holds more";
  return { keep: null, why: `${cannot}: decide from the fighter's record`, wiki };
}

/** A ready-to-paste data/corrections/fights.json entry, or null when no copy is suggested or a copy has no bout id. */
export function draftEntry(p: TwicePair, adv: TwiceAdvice, decided: string): { drop: string; keep: string; reason: string; decided: string } | null {
  if (!adv.keep) return null;
  const [keep, drop] = adv.keep === "a" ? [p.a, p.b] : [p.b, p.a];
  if (!keep.ext || !drop.ext) return null;
  return { drop: drop.ext, keep: keep.ext,
    reason: `${p.fighter}'s ${p.outcome} is held twice: v ${p.a.opponent} ${p.a.method ?? ""} ${p.a.date} and v ${p.b.opponent} ${p.b.method ?? ""} ${p.b.date}${p.sameOpponent ? "" : " (two opponent profiles)"}. Kept: ${adv.why}.${adv.dateNote ? ` ${adv.dateNote}.` : ""}`.replace(/ +/g, " "),
    decided };
}


/**
 * Round 281 (the owner's option 4): two opponent profiles that turn up together, on one day, in the pairs of more than one fighter (production's
 * Jerry Forrest and Scott Alexander both "lost" to Skylar Michael Lacy and to Michael Hunter on the same day): one profile is likely credited with the
 * other's fights. The stand-in is the one whose held results run past their official total in those results (wins or losses) while the other's do
 * not; otherwise it is not told.
 */
export interface StandIn { a: string; b: string; fighters: string[]; standIn: string | null; why: string }

export function standIns(main: DatabaseSync, pairs: TwicePair[]): StandIn[] {
  const groups = new Map<string, { a: string; b: string; fighters: Set<string>; outcome: TwicePair["outcome"] }>();
  for (const p of pairs) {
    if (p.sameOpponent) continue;
    const [a, b] = [p.a.opponent, p.b.opponent].sort();
    const g = groups.get(`${a}|${b}`) ?? groups.set(`${a}|${b}`, { a, b, fighters: new Set(), outcome: p.outcome }).get(`${a}|${b}`)!;
    g.fighters.add(p.fighter);
  }
  const over = (name: string, outcome: TwicePair["outcome"]) => {
    const x = main.prepare("SELECT id, vendor_wins w, vendor_losses l FROM boxers WHERE name = ?").all(name) as { id: number; w: number | null; l: number | null }[];
    if (x.length !== 1 || x[0].w === null) return null; // a name held twice, or no official total: not told
    // the opponents' side of the result: a fighter's loss is the stand-in's win
    const mine = outcome === "loss" ? "w" : outcome === "win" ? "l" : null;
    if (!mine) return null;
    const n = (main.prepare(mine === "w" ? "SELECT COUNT(*) n FROM bouts WHERE winner_id = ?" : "SELECT COUNT(*) n FROM bouts WHERE (red_id = ?1 OR blue_id = ?1) AND winner_id IS NOT NULL AND winner_id <> ?1").get(x[0].id) as { n: number }).n;
    const official = (mine === "w" ? x[0].w : x[0].l) ?? 0;
    return { held: n, official, over: n > official, kind: mine === "w" ? "wins" : "losses" };
  };
  const out: StandIn[] = [];
  for (const g of groups.values()) {
    if (g.fighters.size < 2) continue;
    const oa = over(g.a, g.outcome), ob = over(g.b, g.outcome);
    const one = oa && ob && oa.over !== ob.over ? (oa.over ? g.a : g.b) : null;
    const o = one === g.a ? oa! : one === g.b ? ob! : null;
    out.push({ a: g.a, b: g.b, fighters: [...g.fighters].sort(), standIn: one,
      why: one && o ? `${one} holds ${o.held} ${o.kind} against an official ${o.official}; the other's are within their total` : "neither profile's held results tell which one stands in" });
  }
  return out;
}

/** Round 281: the whole report, for the command and the review page (/review/twice): each pair with its advice and draft, and the stand-ins. */
export interface TwiceReportItem { pair: TwicePair; advice: TwiceAdvice; draft: ReturnType<typeof draftEntry> }
export function twiceReport(main: DatabaseSync, recordOf: (fighterId: number) => CachedRecord | null, decided: string): { items: TwiceReportItem[]; standIns: StandIn[] } {
  const pairs = heldTwice(main), stand = standIns(main, pairs);
  const items = pairs.map((pair) => { const advice = adviseTwice(main, pair, recordOf(pair.fighterId), stand); return { pair, advice, draft: draftEntry(pair, advice, decided) }; });
  return { items, standIns: stand };
}

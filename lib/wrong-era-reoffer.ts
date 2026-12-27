import type { DatabaseSync } from "node:sqlite";
import { readHeld } from "./watch/fights";
import { busy, MIN_AGE_DAYS, opponentOf } from "./watch/history";
import { cachedRecord, wikiCacheDir } from "./wiki-record";
import { eraRefusal, heldCount, officialTotals, ownDates, wikiDates, wrongPerson } from "./wrong-era";

/**
 * Round 283 (the owner's option 5): the fights round 282's era check refused that round 283's rule lets through. The refusals were printed in the
 * nightly output only (it keeps a short tail), so they are found again from the cached Wikipedia records: a row whose opponent, found by name, is
 * far in time (round 282 refused it) but whose official total leaves ten or more fights the site does not hold (round 283 does not), with no card held for either that
 * night. The next history run proposes them through the approval queue as usual; this only lists them.
 */
export interface ReOffered { holder: string; opponent: string; opponentSlug: string | null; date: string; boxed: string; official: number; held: number }

export function reOffered(main: DatabaseSync, dir = wikiCacheDir()): ReOffered[] {
  const h = readHeld(main);
  const born = new Map((main.prepare("SELECT id, birth_year y FROM boxers").all() as { id: number; y: number | null }[]).map((r) => [r.id, r.y]));
  const slugs = new Map((main.prepare("SELECT id, slug FROM boxers").all() as { id: number; slug: string | null }[]).map((r) => [r.id, r.slug]));
  const totals = officialTotals(main);
  const cutoff = new Date(Date.now() - MIN_AGE_DAYS * 86400000).toISOString().slice(0, 10);
  const out: ReOffered[] = [], seen = new Set<string>();
  // round 285: an opponent's candidate rows are judged together (one era group, one verdict), with their Wikipedia-added fights already held
  const cand: { holder: (typeof h.boxers)[number]; opp: NonNullable<ReturnType<typeof opponentOf>>; date: string }[] = [];
  for (const holder of h.boxers) {
    if (!holder.title) continue;
    const rec = cachedRecord(main, holder.id, dir);
    if (!rec) continue;
    for (const row of rec.rows) {
      if (row.date >= cutoff) continue;
      const opp = opponentOf(h, holder, row, born);
      if (!opp) continue;
      if (row.opponentLink && opp.title && opp.title.replace(/_/g, " ") === row.opponentLink.replace(/_/g, " ")) continue; // trusted in both rounds
      const theirs = h.byBoxer.get(opp.id) ?? [], own = ownDates(theirs);
      if (!eraRefusal(opp.name, own, row.date)) continue;
      if (busy(h, holder, opp, row.date)) continue;
      cand.push({ holder, opp, date: row.date });
    }
  }
  const datesOf = new Map<number, string[]>();
  for (const c of cand) (datesOf.get(c.opp.id) ?? datesOf.set(c.opp.id, []).get(c.opp.id)!).push(c.date);
  for (const { holder, opp, date } of cand) {
    const theirs = h.byBoxer.get(opp.id) ?? [], own = ownDates(theirs);
    const total = totals.get(opp.id) ?? null, held = heldCount(theirs) + 1;
    if (total === null || wrongPerson(opp.name, own, date, { total, held }, [...wikiDates(theirs), ...(datesOf.get(opp.id) ?? [])])) continue;
    const key = `${date}|${[holder.id, opp.id].sort().join("|")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const s = [...own].sort();
    out.push({ holder: holder.name, opponent: opp.name, opponentSlug: slugs.get(opp.id) ?? null, date, boxed: s[0].slice(0, 4) === s.at(-1)!.slice(0, 4) ? s[0].slice(0, 4) : `${s[0].slice(0, 4)}-${s.at(-1)!.slice(0, 4)}`, official: total, held: held - 1 });
  }
  return out.sort((a, b) => a.opponent.localeCompare(b.opponent) || a.date.localeCompare(b.date));
}

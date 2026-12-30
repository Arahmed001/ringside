import type { DatabaseSync } from "node:sqlite";
import { notCountedEvents } from "../in-records";
import { heldTwice } from "../bouts-twice";
import { cachedRecord, recordReaches, rowFor, wikiCacheDir } from "../wiki-record";

/**
 * Round 277 (the owner's option 4, 2026-12-27): the fighters whose official total is marked disputed, most waiting fights held up first. A total is
 * disputed when the fights Ringside holds add up to MORE wins, losses or draws than the vendor's own career total (scripts/vendor-backfill.ts
 * --keep-disputed); the gap button cannot judge a fight against such a total, so every waiting fight of theirs waits (production: Charles Conwell, 7).
 * For each: the official total, what the held fights add up to, the excess, the held fights that look like the same fight twice (the same opponent
 * within a week), and in words what would settle it. Reads only; nothing is changed.
 */
export interface DisputedTotal {
  name: string; slug: string | null; ext: string;
  official: { w: number; l: number; d: number };
  held: { w: number; l: number; d: number };
  /** held minus official, for each result above it */
  over: { w: number; l: number; d: number };
  waiting: number;
  /** round 278 (option 3): pairs of held fights that look like the same fight twice (lib/bouts-twice.ts: three days, the same outcome, the same
   *  opponent or two whose names share a word): the likeliest cause */
  twice: { opponent: string; dates: [string, string]; bouts: [number, number] }[];
  /** round 278 (option 4): why two people may share this profile, or null */
  twoPeople: string | null;
  /** the fighter is on a vendor card in the coming update's window, so the vendor night fetches their total again */
  refreshed: boolean;
  /** for each result held too often, those held fights (at most 8, newest first), to find the wrong one */
  /** round 279 (option 3): `wiki` is what the fighter's Wikipedia record (page cache) says of each fight, null without a cached page */
  suspects: { result: "w" | "l" | "d"; fights: { bout: number; date: string; opponent: string; method: string | null; wiki?: string | null }[] }[];
  /** round 281 (option 1): a drafted `split` entry for data/corrections/fighters.json when two people may share the profile, or null */
  splitDraft?: { split: string; bouts: string[]; name: string; newId: string; reason: string; decided: string } | null;
  /** round 282: why the birth year looks wrong (a first fight at 13-15 in one short career), or null */
  youngDebut?: string | null;
  /** round 280: when the mark went on (disputed_marks), or null for a mark from before round 280 */
  markedAt?: string | null;
  /** round 279: the cached Wikipedia page read, or null */
  wikiPage?: string | null;
  /** the held fights no longer come to more than the total: the mark is left from an earlier load */
  stale: boolean;
  settle: string;
}

export function disputedTotals(main: DatabaseSync, acc: DatabaseSync | null, o: { since?: string | null; wikiDir?: string; markedSince?: string } = {}): DisputedTotal[] {
  // round 280 (option 2): the date each mark went on, where one was noted; `markedSince` keeps only the marks from that day on
  const marks = !!main.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'disputed_marks'").get();
  const rows = (main.prepare(`SELECT x.id, x.name, x.slug, x.external_id ext, x.birth_year y, x.vendor_wins w, x.vendor_losses l, x.vendor_draws d, ${marks ? "m.marked_at" : "NULL"} at
    FROM boxers x ${marks ? "LEFT JOIN disputed_marks m ON m.boxer_id = x.id" : ""} WHERE x.record_disputed = 1 AND x.vendor_wins IS NOT NULL`).all() as
    { id: number; name: string; slug: string | null; ext: string; y: number | null; w: number; l: number; d: number | null; at: string | null }[])
    .filter((r) => !o.markedSince || (r.at !== null && r.at >= o.markedSince));
  const out0 = notCountedEvents(main); // round 324: bouts in no record do not count against a total
  const tally = main.prepare(`SELECT SUM(CASE WHEN b.winner_id = ? THEN 1 ELSE 0 END) w, SUM(CASE WHEN b.winner_id IS NOT NULL AND b.winner_id <> ? THEN 1 ELSE 0 END) l,
    SUM(CASE WHEN b.winner_id IS NULL AND b.method IN ('DRAW', 'TDRAW') THEN 1 ELSE 0 END) d FROM bouts b WHERE (b.red_id = ? OR b.blue_id = ?) AND COALESCE(b.status, '') <> 'cancelled' AND b.method IS NOT NULL AND b.event_id NOT IN ${out0}`);
  const span = main.prepare(`SELECT MIN(e.date) first, MAX(e.date) last FROM bouts b JOIN events e ON e.id = b.event_id WHERE (b.red_id = ? OR b.blue_id = ?)
    AND COALESCE(b.status, '') <> 'cancelled' AND b.method IS NOT NULL AND e.date IS NOT NULL`);
  const pairs = heldTwice(main, { fighterIds: rows.map((r) => r.id) });
  const hasExt = (main.prepare("PRAGMA table_info(bouts)").all() as { name: string }[]).some((c) => c.name === "external_id");
  const heldOf = main.prepare(`SELECT ${hasExt ? "b.external_id" : "NULL"} ext, e.date, o.name opponent FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers o ON o.id = CASE WHEN b.red_id = ?1 THEN b.blue_id ELSE b.red_id END
    WHERE (b.red_id = ?1 OR b.blue_id = ?1) AND COALESCE(b.status, '') <> 'cancelled' AND b.method IS NOT NULL AND e.date IS NOT NULL ORDER BY e.date`);
  const today = new Date().toISOString().slice(0, 10);
  const byResult = main.prepare(`SELECT b.id bout, e.date, o.name opponent, b.method FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers o ON o.id = CASE WHEN b.red_id = ? THEN b.blue_id ELSE b.red_id END
    WHERE (b.red_id = ? OR b.blue_id = ?) AND COALESCE(b.status, '') <> 'cancelled' AND b.method IS NOT NULL AND b.event_id NOT IN ${out0}
      AND ((b.winner_id = ? AND ? = 'w') OR (b.winner_id IS NOT NULL AND b.winner_id <> ? AND ? = 'l') OR (b.winner_id IS NULL AND b.method IN ('DRAW', 'TDRAW') AND ? = 'd'))
    ORDER BY e.date DESC LIMIT 8`);
  // (the parameters: the fighter four times, the result, the fighter, the result twice)
  const onVendorCard = o.since ? main.prepare(`SELECT 1 x FROM bouts b JOIN events e ON e.id = b.event_id WHERE (b.red_id = ? OR b.blue_id = ?) AND e.date >= ?
    AND COALESCE(e.external_id, '') NOT LIKE 'wikipedia:%' AND COALESCE(e.external_id, '') NOT LIKE 'online:%' LIMIT 1`) : null;
  // the waiting fights by fighter, once
  const waiting = new Map<string, number>();
  if (acc) for (const p of acc.prepare("SELECT evidence_json e FROM proposals WHERE status = 'pending' AND kind = 'fight_added'").all() as { e: string | null }[]) {
    const a = p.e ? (JSON.parse(p.e) as { apply?: { redExternalId?: string; blueExternalId?: string } }).apply : undefined;
    for (const x of [a?.redExternalId, a?.blueExternalId]) if (x) waiting.set(x, (waiting.get(x) ?? 0) + 1);
  }
  const out: DisputedTotal[] = [];
  for (const r of rows) {
    const t = tally.get(r.id, r.id, r.id, r.id) as { w: number | null; l: number | null; d: number | null };
    const held = { w: t.w ?? 0, l: t.l ?? 0, d: t.d ?? 0 }, official = { w: r.w, l: r.l ?? 0, d: r.d ?? 0 };
    const over = { w: Math.max(0, held.w - official.w), l: Math.max(0, held.l - official.l), d: Math.max(0, held.d - official.d) };
    const twice: DisputedTotal["twice"] = pairs.filter((p) => p.fighter === r.name && p.fighterSlug === r.slug)
      .map((p) => ({ opponent: p.sameOpponent ? p.a.opponent : `${p.a.opponent} / ${p.b.opponent}`, dates: [p.a.date, p.b.date], bouts: [p.a.bout, p.b.bout] }));
    // two people: a held fight before the age of 16 by the birth year, or a short official career beside held fights ten years or more apart
    const sp = span.get(r.id, r.id) as { first: string | null; last: string | null };
    const total = official.w + official.l + official.d;
    const years = sp.first && sp.last ? (Date.parse(sp.last) - Date.parse(sp.first)) / (365.25 * 86400000) : 0;
    // round 282 (the owner's option 5): a first fight at 13 to 15 by the birth year, in one career under ten years long, is a wrong birth year (or a
    // very young debut), not two people: production's Seung Bin Yang, 15 by a 2010 birth year
    const firstAge = r.y && sp.first ? Number(sp.first.slice(0, 4)) - r.y : null;
    const youngDebut = firstAge !== null && firstAge >= 13 && firstAge <= 15 && years < 10
      ? `the first held fight (${sp.first!.slice(0, 4)}) is at ${firstAge} by the birth year (${r.y}), in one career of ${Math.max(1, Math.round(years))} year${Math.round(years) > 1 ? "s" : ""}` : null;
    const twoPeople = youngDebut ? null : r.y && sp.first && Number(sp.first.slice(0, 4)) - r.y < 16 ? `a held fight in ${sp.first.slice(0, 4)}, when they would be ${Number(sp.first.slice(0, 4)) - r.y} by their birth year (${r.y})`
      : total < 20 && years >= 10 ? `an official career of ${total} fight${total === 1 ? "" : "s"}, but held fights from ${sp.first!.slice(0, 4)} to ${sp.last!.slice(0, 4)}` : null;
    const refreshed = !!onVendorCard?.get(r.id, r.id, o.since!);
    const stale = !over.w && !over.l && !over.d;
    const suspects = (["w", "l", "d"] as const).filter((k) => over[k] > 0).map((k) => ({ result: k, fights: (byResult.all(r.id, r.id, r.id, r.id, k, r.id, k, k) as { bout: number; date: string; opponent: string; method: string | null; wiki?: string | null }[]) }));
    // round 279 (option 3): the fighter's Wikipedia record, from the page cache, on each held fight of the result that is too many
    const rec = cachedRecord(main, r.id, o.wikiDir ?? wikiCacheDir());
    let inRecord = 0, notInRecord = 0;
    if (rec) for (const g of suspects) for (const f of g.fights) {
      const row = rowFor(rec, f.date, f.opponent);
      // round 280 (option 4): a record table that stops before (or starts after) the fight cannot say it is missing
      if (!row && !recordReaches(rec, f.date)) { f.wiki = "the record does not reach this date"; continue; }
      f.wiki = row ? `in the record: ${row.result} v ${row.opponent}${row.method ? `, ${row.method}` : ""}` : "not in the record";
      if (row) inRecord++; else notInRecord++;
    }
    const recName = rec ? rec.page.replace(/_/g, " ") : "";
    const outOfDate = held.w + held.l + held.d - (official.w + official.l + official.d) > 2;
    const settle = youngDebut && !twice.length ? `the birth year looks wrong, or a very young debut (${youngDebut}): not two people; check the birth year against the fighter's record`
      : twoPeople && !twice.length ? `possibly two people on one profile (${twoPeople}): the old fights may belong to a namesake; a split correction moving them to a profile of their own (data/corrections/fighters.json) settles it`
      : stale ? "the held fights no longer come to more than the official total: the mark is left from an earlier load, and the next full load clears it (or a correction of the fighter's total)"
      : twice.length ? `${twice.length === 1 ? "one held fight looks" : `${twice.length} held fights look`} like the same fight twice: remove the copy (a correction), and the total stops being disputed at the next load`
      : outOfDate ? `the site holds ${held.w + held.l + held.d - (official.w + official.l + official.d)} more fights than the vendor's whole total: the vendor's total looks out of date${refreshed ? ", and the vendor night fetches it again (a recent card)" : ""}; a newer total (or a correction of it) settles it`
      : rec && notInRecord && !outOfDate ? `${notInRecord === 1 ? "one of these fights is" : `${notInRecord} of these fights are`} not in ${recName}'s Wikipedia record: the likeliest wrong or non-professional bout${notInRecord === 1 ? "" : "s"} (marked "not in the record")`
      : rec && inRecord && !outOfDate ? `${recName}'s Wikipedia record has ${inRecord === 1 ? "this fight" : "these fights"} too: the vendor's total is likely older than ${inRecord === 1 ? "it" : "them"}${refreshed ? ", and the vendor night fetches it again (a recent card)" : ""}; a newer total (or a correction of it) settles it`
      : refreshed ? "the vendor night fetches this fighter's total again (a recent card): if the vendor's total has caught up, the dispute ends then"
      : "a held fight with a wrong result, or a non-professional bout, is likeliest: compare the fighter's page with their Wikipedia record";
        // round 281 (option 1): the fights to move: those before the age of 16 by the birth year, or those before the widest gap of ten years or more
    let splitDraft: DisputedTotal["splitDraft"] = null;
    if (twoPeople && !twice.length) {
      const held = heldOf.all(r.id) as { ext: string | null; date: string; opponent: string }[];
      let move: typeof held = [];
      if (r.y && sp.first && Number(sp.first.slice(0, 4)) - r.y < 16) move = held.filter((h) => Number(h.date.slice(0, 4)) - r.y! < 16);
      else {
        let at = -1, widest = 0;
        for (let k = 1; k < held.length; k++) { const g = Date.parse(held[k].date) - Date.parse(held[k - 1].date); if (g > widest) { widest = g; at = k; } }
        if (at > 0 && widest >= 10 * 365.25 * 86400000) move = held.slice(0, at);
      }
      if (move.length && move.every((h) => h.ext)) { // by the age rule every held fight may move (the young fighter's may not be held yet)
        const years = `${move[0].date.slice(0, 4)}${move.length > 1 && move.at(-1)!.date.slice(0, 4) !== move[0].date.slice(0, 4) ? `-${move.at(-1)!.date.slice(0, 4)}` : ""}`;
        splitDraft = { split: r.ext, bouts: move.map((h) => h.ext!), name: r.name, newId: `split:${(r.slug ?? r.ext).toLowerCase().replace(/[^a-z0-9-]/g, "-")}-${move[0].date.slice(0, 4)}`,
          reason: `${r.name} under one profile with a namesake: ${twoPeople}. The ${move.length} fight(s) of ${years} (${move.map((h) => `v ${h.opponent} ${h.date}`).join("; ")}) move to a profile of their own.`,
          decided: `owner, ${today}` };
      }
    }
    out.push({ name: r.name, slug: r.slug, ext: r.ext, splitDraft, youngDebut, official, held, over, waiting: waiting.get(r.ext) ?? 0, twice, twoPeople, refreshed, suspects, stale, settle, wikiPage: rec?.page ?? null, markedAt: rows.find((x) => x.id === r.id)?.at ?? null });
  }
  return out.sort((a, b) => b.waiting - a.waiting || a.name.localeCompare(b.name));
}

const rec = (x: { w: number; l: number; d: number }) => `${x.w}-${x.l}-${x.d}`;
export function printDisputedTotals(list: DisputedTotal[], print: (s: string) => void = console.log, o: { all?: boolean; markedSince?: string } = {}) {
  // round 280: with a date, every fighter marked since then is shown, holding fights up or not
  const shown = o.all || o.markedSince ? list : list.filter((x) => x.waiting > 0);
  if (o.markedSince) print(`Marked disputed since ${o.markedSince} (a mark from before round 280 has no date and is not counted):`);
  print(`${list.length} fighter(s) with a disputed official total; ${list.filter((x) => x.waiting > 0).length} of them hold up ${list.reduce((a, x) => a + x.waiting, 0)} waiting fight(s).${o.all || o.markedSince ? "" : " (--all lists every one)"}\n`);
  for (const x of shown) {
    const over = (["w", "l", "d"] as const).filter((k) => x.over[k] > 0).map((k) => `${x.over[k]} ${({ w: "win", l: "loss", d: "draw" } as const)[k]}${x.over[k] === 1 ? "" : k === "l" ? "es" : "s"} too many`).join(", ");
    print(`${x.name}${x.slug ? `  /boxers/${x.slug}` : ""}  holds up ${x.waiting} waiting fight(s)${x.markedAt ? `  (marked ${x.markedAt.slice(0, 16).replace("T", " ")} UTC)` : ""}`);
    print(`   official ${rec(x.official)}, held fights add up to ${rec(x.held)}${over ? ` (${over})` : ""}`);
    for (const t of x.twice) print(`   same fight twice? v ${t.opponent}, ${t.dates[0]} and ${t.dates[1]} (/bouts/${t.bouts[0]}, /bouts/${t.bouts[1]})`);
    for (const g of x.suspects) if (g.fights.length <= 8) print(`   the held ${({ w: "wins", l: "losses", d: "draws" } as const)[g.result]}${g.fights.length === 8 ? " (newest 8)" : ""}: ${g.fights.map((f) => `${f.date} v ${f.opponent}${f.method ? ` ${f.method}` : ""} (/bouts/${f.bout})${f.wiki ? ` [${f.wiki}]` : ""}`).join("; ")}`);
    print(`   what would settle it: ${x.settle}\n`);
  }
}

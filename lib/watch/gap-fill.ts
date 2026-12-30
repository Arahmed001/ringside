import type { DatabaseSync } from "node:sqlite";
import { isAmateurTally, notCountedEvents } from "../in-records";
import { groupKeyOf } from "./group-key";
import { heldFight } from "./held";

/** The note an approval made by "approve the fights that fill a gap" carries. */
export const GAP_NOTE = "Fills a gap: both fighters' official records have a fight of this result we did not hold";

interface Apply { redExternalId?: string; blueExternalId?: string; winnerExternalId?: string | null; method?: string; eventExternalId?: string; newCard?: { date?: string } }

/**
 * Round 273 (the owner's option 4): the waiting "fight added" rows of a group that fill a known gap in both fighters' records. Each fighter has a career total
 * from the data supplier (not marked disputed), and holds fewer wins, losses or draws than it says, so a fight of this result is missing from both. Two
 * independent totals agreeing that such a fight is missing is the safest thing the queue can say about a single-source Wikipedia fight. Rows are taken in the
 * order they came, and each one taken uses up one place in both records, so approving all of them never pushes a record past its total. Not for a fight the
 * site already holds (heldFight), a no contest, a draw the article gives a winner type for (a majority or split draw), or the disputed group (one version each).
 */
export const gapFillIds = (main: DatabaseSync, acc: DatabaseSync, source: string, kind: string, field: string): number[] => gapFill(main, acc, source, kind, field).map((g) => g.id);

/**
 * Round 275: the places left in a fighter's official record, by result (the supplier's total less what the site holds), or why there is no record to
 * compare with: no total, a disputed one, or a total of nothing (no total, as the loader reads it). Used by gapFill and by the disputed fights (totals-say.ts).
 */
export function recordRoom(main: DatabaseSync): (ext: string) => { w: number; l: number; d: number; name: string } | { why: string; name: string } {
  const cols = new Set((main.prepare("PRAGMA table_info(boxers)").all() as { name: string }[]).map((c) => c.name)), col = (c: string) => (cols.has(c) ? c : "NULL");
  const boxer = main.prepare(`SELECT id, name, vendor_wins vw, vendor_losses vl, vendor_draws vd, ${col("vendor_ko_wins")} ko, ${col("turned_pro")} tp, COALESCE(record_disputed, 0) disp FROM boxers WHERE external_id = ?`);
  const sql = `SELECT SUM(CASE WHEN b.winner_id = ? THEN 1 ELSE 0 END) w, SUM(CASE WHEN b.winner_id IS NOT NULL AND b.winner_id <> ? THEN 1 ELSE 0 END) l, SUM(CASE WHEN b.winner_id IS NULL AND b.method IN ('DRAW', 'TDRAW') THEN 1 ELSE 0 END) d
    FROM bouts b WHERE (b.red_id = ? OR b.blue_id = ?) AND COALESCE(b.status, '') <> 'cancelled' AND b.method IS NOT NULL`;
  const all = main.prepare(sql), tally = main.prepare(`${sql} AND b.event_id NOT IN ${notCountedEvents(main)}`);
  return (ext) => {
    const b = boxer.get(ext) as { id: number; name: string; vw: number | null; vl: number | null; vd: number | null; ko: number | null; tp: number | null; disp: number } | undefined;
    if (!b) return { why: "not held", name: ext };
    if (b.vw === null) return { why: "has no official total", name: b.name };
    if (b.disp === 1) return { why: "has a disputed official total", name: b.name };
    if (b.vw + (b.vl ?? 0) + (b.vd ?? 0) === 0) return { why: "has an official total of nothing", name: b.name };
    type Tally = { w: number | null; l: number | null; d: number | null };
    // round 324: amateur bouts are not in the total; one that counted them leaves no room to work out
    const sum = (t: Tally) => (t.w ?? 0) + (t.l ?? 0) + (t.d ?? 0);
    const a = all.get(b.id, b.id, b.id, b.id) as Tally, c = tally.get(b.id, b.id, b.id, b.id) as Tally, amateurHeld = sum(a) - sum(c);
    const full = amateurHeld > 0 && (a.w ?? 0) === b.vw && (a.l ?? 0) === (b.vl ?? 0) && (a.d ?? 0) === (b.vd ?? 0);
    if (full || isAmateurTally({ amateurHeld, proHeld: sum(c), turnedPro: b.tp || null, koWins: b.ko, draws: b.vd ?? 0 })) return { why: "has an official total that counts amateur bouts", name: b.name };
    return { w: b.vw - (c.w ?? 0), l: (b.vl ?? 0) - (c.l ?? 0), d: (b.vd ?? 0) - (c.d ?? 0), name: b.name };
  };
}

/** Round 276 (the owner's option 2): ten years or more from a fighter's nearest other fight, or an age outside 16-50, suggests two people share a profile. */
export const TWO_PEOPLE_YEARS = 10;
/** below this many official fights, a career is too short to span the gap (James Smith: 3 official fights, held in 2026, proposed in 1987) */
export const SHORT_RECORD = 20;
const YEAR_MS = 365.25 * 86400000;

/**
 * Round 276 (the owner's option 2): for a waiting fight, a fighter whose profile may hold two different people: the fight is ten years or more from that
 * fighter's nearest other fight (held, or waiting in the queue) and the fighter has no birth year and a known official total under 20 fights, or it
 * falls when the fighter would be under 16, or over 50 on a known official total under 20 fights, by their birth year. (Round 278: a fighter with no
 * official total is not a short record; their career length is unknown.) Production
 * had "Larry Holmes v James Smith" twice, 1984 and 1999, on one James Smith profile. Such a row stays off the gap button until someone looks. Answers the
 * reason in words ("James Smith: 15 years from their nearest other fight"), or null.
 */
export function twoPeopleCheck(main: DatabaseSync, acc: DatabaseSync): (id: number, a: Apply) => string | null {
  // round 278 (option 1): n is null when the official total is not known: unknown is not short (production's Larry Holmes, 51 in 2000, has none)
  const who = main.prepare("SELECT id, name, birth_year y, CASE WHEN vendor_wins IS NULL THEN NULL ELSE vendor_wins + COALESCE(vendor_losses, 0) + COALESCE(vendor_draws, 0) END n FROM boxers WHERE external_id = ?");
  const held = main.prepare(`SELECT e.date d FROM bouts b JOIN events e ON e.id = b.event_id WHERE (b.red_id = ? OR b.blue_id = ?) AND COALESCE(b.status, '') <> 'cancelled' AND e.date IS NOT NULL`);
  const eventDate = main.prepare("SELECT date FROM events WHERE external_id = ?");
  const dateOf = (a: Apply) => a.newCard?.date ?? (a.eventExternalId ? (eventDate.get(a.eventExternalId) as { date: string } | undefined)?.date : undefined);
  // the waiting fights by fighter, once
  const queued = new Map<string, { id: number; date: string }[]>();
  for (const q of acc.prepare("SELECT id, evidence_json e FROM proposals WHERE status = 'pending' AND kind = 'fight_added'").all() as { id: number; e: string | null }[]) {
    const x = q.e ? (JSON.parse(q.e) as { apply?: Apply }).apply : undefined;
    const d = x && dateOf(x);
    if (!x || !d) continue;
    for (const ext of [x.redExternalId, x.blueExternalId]) if (ext) (queued.get(ext) ?? queued.set(ext, []).get(ext)!).push({ id: q.id, date: d });
  }
  return (id, a) => {
    const date = dateOf(a);
    if (!date || !/^\d{4}-\d\d-\d\d$/.test(date)) return null;
    const t = Date.parse(date);
    for (const ext of [a.redExternalId, a.blueExternalId]) {
      if (!ext) continue;
      const b = who.get(ext) as { id: number; name: string; y: number | null; n: number | null } | undefined;
      if (!b) continue;
      const age = b.y ? Number(date.slice(0, 4)) - b.y : null;
      // round 277 (option 1): over 50 only on a short record: Fırat Arslan (born 1970, 50+ official fights) fought into his fifties, as Bernard Hopkins did
      if (age !== null) { if (age < 16 || (age > 50 && b.n !== null && b.n < SHORT_RECORD)) return `${b.name} would be ${age} by their birth year (${b.y})`; continue; }
      // without a birth year, the gap says something only for a short official record: the site holds a veteran's fights in patches (David Tua, 59
      // official fights, one held), so ten years between held fights is common for them and proves nothing
      if (b.n === null || b.n >= SHORT_RECORD) continue;
      const others = [...(held.all(b.id, b.id) as { d: string }[]).map((x) => x.d), ...(queued.get(ext) ?? []).filter((x) => x.id !== id).map((x) => x.date)]
        .filter((d) => /^\d{4}-\d\d-\d\d$/.test(d) && d !== date);
      if (!others.length) continue;
      const gap = Math.min(...others.map((d) => Math.abs(Date.parse(d) - t))) / YEAR_MS;
      if (gap >= TWO_PEOPLE_YEARS) return `${b.name}: ${Math.floor(gap)} years from their nearest other fight`;
    }
    return null;
  };
}

/** Round 274: one row that fills a gap, with what it uses up in each fighter's record: the result ("w", "l" or "d") and the places left before it. */
export interface GapRow { id: number; sides: { ext: string; result: "w" | "l" | "d"; left: number }[] }

/** What gapFillIds takes, with the reason for each row (for the dry run, `npm run updates:gap`). */
export function gapFill(main: DatabaseSync, acc: DatabaseSync, source: string, kind: string, field: string, skip?: (id: number, reason: string, fighter?: string) => void): GapRow[] {
  if (kind !== "fight_added" || field.startsWith("fight.disputed")) return [];
  const rows = acc.prepare("SELECT id, kind, target_key, evidence_json, checked_note FROM proposals WHERE status = 'pending' AND source = ? AND kind = ? ORDER BY id").all(source, kind) as
    { id: number; kind: string; target_key: string; evidence_json: string | null; checked_note: string | null }[];
  // the places left in each fighter's record, by result, as rows are taken
  const read = recordRoom(main), room = new Map<string, { w: number; l: number; d: number } | null>(), noRoom = new Map<string, string>();
  const roomOf = (ext: string) => {
    if (room.has(ext)) return room.get(ext)!;
    const r = read(ext);
    if ("why" in r) noRoom.set(ext, r.why);
    room.set(ext, "why" in r ? null : r);
    return room.get(ext)!;
  };
  const twoPeople = twoPeopleCheck(main, acc);
  const out: GapRow[] = [];
  for (const r of rows) {
    if (groupKeyOf(r.kind, r.target_key, r.evidence_json, r.checked_note) !== field) continue;
    const ev = r.evidence_json ? JSON.parse(r.evidence_json) : null;
    const a = (ev as { apply?: Apply } | null)?.apply;
    if (!a?.redExternalId || !a.blueExternalId) { skip?.(r.id, "the proposal does not name both fighters"); continue; }
    if (a.method === "NC") { skip?.(r.id, "a no contest"); continue; }
    const draw = !a.winnerExternalId;
    // round 276 (the owner's option 1): a technical draw (a draw before the scheduled distance, TDRAW) is a draw in an official record, as a plain one is.
    // A majority or split draw arrives as MD or SD with no winner: it would be written with a decision's method, so it is left for a look.
    if (draw && a.method !== "DRAW" && a.method !== "TDRAW") { skip?.(r.id, a.method === "MD" || a.method === "SD" ? "a majority or split draw (it would be written with a decision's method)" : `a draw by ${a.method}`); continue; }
    if (!draw && a.winnerExternalId !== a.redExternalId && a.winnerExternalId !== a.blueExternalId) { skip?.(r.id, "the winner is neither fighter"); continue; }
    if (heldFight(main, { kind: r.kind, evidence: ev })) { skip?.(r.id, "already held"); continue; }
    // round 277 (option 2): before the totals, so a profile two people share says so even when it has no total (production's "Larry Holmes v James Smith")
    const two = twoPeople(r.id, a);
    if (two) { skip?.(r.id, "possibly two different people on one profile", two); continue; }
    const red = roomOf(a.redExternalId), blue = roomOf(a.blueExternalId);
    if (!red || !blue) { const ext = !red ? a.redExternalId : a.blueExternalId; skip?.(r.id, `a fighter ${noRoom.get(ext) ?? "has no official total"}`, read(ext).name); continue; }
    const need: [{ w: number; l: number; d: number }, "w" | "l" | "d", string][] = draw ? [[red, "d", a.redExternalId], [blue, "d", a.blueExternalId]]
      : a.winnerExternalId === a.redExternalId ? [[red, "w", a.redExternalId], [blue, "l", a.blueExternalId]] : [[red, "l", a.redExternalId], [blue, "w", a.blueExternalId]];
    const full = need.find(([x, k]) => x[k] <= 0);
    if (full) { skip?.(r.id, `a fighter's official ${({ w: "wins", l: "losses", d: "draws" } as const)[full[1]]} are all held already`); continue; }
    const sides = need.map(([x, k, ext]) => ({ ext, result: k, left: x[k] }));
    for (const [x, k] of need) x[k]--;
    out.push({ id: r.id, sides });
  }
  return out;
}

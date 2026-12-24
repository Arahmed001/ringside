import type { DatabaseSync } from "node:sqlite";
import { groupKeyOf } from "./group-key";

/** Days either side of the proposed date in which a fight between the same two boxers counts as this one (the window `applyFight` refuses as stale). */
export const HELD_DAYS = 3;

/** A fight already on the site that a waiting "fight added" proposal is about. */
export interface Held {
  boutId: number;
  date: string;
  method: string | null;
  endRound: number | null;
  rounds: number | null;
  /** the held fight's result, as the correction form takes it: which corner won, or a draw / no contest */
  result: "red" | "blue" | "draw" | "nc";
  /** the proposal's version, in the held fight's corners, for the correction form */
  proposed: { result: "red" | "blue" | "draw" | "nc"; method: string; endRound: number | null; rounds: number | null };
  /** the held fight says exactly what the proposal says */
  same: boolean;
  /** which of result, method, endRound, rounds differ (empty when `same`) */
  differs: ("result" | "method" | "endRound" | "rounds")[];
}

interface Apply { eventExternalId?: string; newCard?: { date?: string }; redExternalId?: string; blueExternalId?: string; winnerExternalId?: string | null; method?: string; endRound?: number | null; rounds?: number | null }

/**
 * Round 251 (the owner's option 1): whether a waiting "fight added" proposal is about a fight the site already holds (the same two boxers within HELD_DAYS of its
 * date), and whether the held fight says the same. On 24 December approving three disputed Wikipedia fights was refused as "stale": the other article's version
 * had been approved earlier and the fight was on the site. The queue now says so beside the row: the same fight can be rejected as already held in one click, a
 * different one corrected on its page instead (the correction form filled in with the row's version). Null when nothing is held, or for any other kind.
 */
export function heldFight(main: DatabaseSync, p: { kind: string; evidence: unknown }): Held | null {
  if (p.kind !== "fight_added") return null;
  const a = (p.evidence as { apply?: Apply } | null)?.apply;
  if (!a?.redExternalId || !a.blueExternalId) return null;
  const id = (x?: string | null) => (x ? (main.prepare("SELECT id FROM boxers WHERE external_id = ?").get(x) as { id: number } | undefined)?.id ?? null : null);
  const red = id(a.redExternalId), blue = id(a.blueExternalId);
  if (!red || !blue) return null;
  const date = a.newCard?.date ?? (a.eventExternalId ? (main.prepare("SELECT date FROM events WHERE external_id = ?").get(a.eventExternalId) as { date: string } | undefined)?.date : undefined);
  if (!date || !/^\d{4}-\d\d-\d\d$/.test(date)) return null;
  const b = main.prepare(`SELECT b.id, e.date, b.red_id r, b.blue_id u, b.winner_id w, b.method m, b.end_round er, b.rounds rr FROM bouts b JOIN events e ON e.id = b.event_id
    WHERE ((b.red_id = ? AND b.blue_id = ?) OR (b.red_id = ? AND b.blue_id = ?)) AND COALESCE(b.status, '') <> 'cancelled' AND ABS(julianday(e.date) - julianday(?)) <= ?
    ORDER BY ABS(julianday(e.date) - julianday(?)), b.id LIMIT 1`).get(red, blue, blue, red, date, HELD_DAYS, date) as
    { id: number; date: string; r: number; u: number; w: number | null; m: string | null; er: number | null; rr: number | null } | undefined;
  if (!b) return null;
  const winner = id(a.winnerExternalId);
  const corner = (w: number | null, method: string | null): Held["result"] => (w === b.r ? "red" : w === b.u ? "blue" : method === "NC" ? "nc" : "draw");
  const result = corner(b.w, b.m), mine = corner(winner, a.method ?? null);
  const differs: Held["differs"] = [];
  if (result !== mine) differs.push("result");
  if ((b.m ?? null) !== (a.method ?? null)) differs.push("method");
  if ((b.er ?? null) !== (a.endRound ?? null)) differs.push("endRound");
  if ((b.rr ?? null) !== (a.rounds ?? null)) differs.push("rounds");
  return { boutId: b.id, date: b.date, method: b.m, endRound: b.er, rounds: b.rr, result, proposed: { result: mine, method: a.method ?? "", endRound: a.endRound ?? null, rounds: a.rounds ?? null }, same: !differs.length, differs };
}

/** The note a row rejected as already held carries. */
export const HELD_NOTE = "Already held: the same fight is on the site";

/** The waiting proposals of a group whose fight is already on the site exactly as they say, for "reject the ones already held". */
export function heldSameIds(main: DatabaseSync, acc: DatabaseSync, source: string, kind: string, field: string): number[] {
  const rows = acc.prepare("SELECT id, kind, target_key, evidence_json, checked_note FROM proposals WHERE status = 'pending' AND source = ? AND kind = ? ORDER BY id").all(source, kind) as
    { id: number; kind: string; target_key: string; evidence_json: string | null; checked_note: string | null }[];
  return rows.filter((r) => groupKeyOf(r.kind, r.target_key, r.evidence_json, r.checked_note) === field && heldFight(main, { kind: r.kind, evidence: r.evidence_json ? JSON.parse(r.evidence_json) : null })?.same).map((r) => r.id);
}

/** The link that opens the held fight's page with the correction form filled in with the proposal's version and its source. */
export function correctLink(h: Held, ev: { url?: string; quote?: string } | null): string {
  const q = new URLSearchParams({ correct: "1", result: h.proposed.result, method: h.proposed.method, ...(h.proposed.endRound ? { endRound: String(h.proposed.endRound) } : {}), ...(h.proposed.rounds ? { rounds: String(h.proposed.rounds) } : {}),
    ...(ev?.url && /^https:\/\//.test(ev.url) ? { src: ev.url } : {}), ...(ev?.quote ? { quote: ev.quote.slice(0, 300) } : {}) });
  return `/bouts/${h.boutId}?${q.toString()}#correct`;
}

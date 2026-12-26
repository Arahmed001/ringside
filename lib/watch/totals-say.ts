import type { DatabaseSync } from "node:sqlite";
import { recordRoom } from "./gap-fill";
import { otherVersion } from "./other-version";

/**
 * Round 275 (the owner's option 5, 2026-12-26): for a disputed Wikipedia fight (the two fighters' articles tell it differently), what the fighters' official
 * career totals say about the two versions. A version fits when both fighters' records still have room for its result (a win and a loss, or two draws). The
 * totals can choose only between versions that disagree on the result; two that differ only in the method or the round are the same result to them. For a
 * row an administrator checked, what has come in since. Shown on the row on /review/updates (words in components/UpdateQueue.tsx); nothing is decided by it.
 */
interface Apply { redExternalId?: string; blueExternalId?: string; winnerExternalId?: string | null; method?: string }
export type NoRoom = "not held" | "has no official total" | "has a disputed official total" | "has an official total of nothing";
export interface Fit {
  ok: boolean | null;
  /** each fighter's places left for the result this version gives them */
  sides: { name: string; result: "w" | "l" | "d"; left: number }[];
  /** why the totals cannot judge this version: a fighter without a usable total, or a result they do not count (no contest, a draw given a winner type) */
  blocked?: { name: string; why: NoRoom } | "not counted";
}
export interface TotalsSay {
  verdict: "row" | "other" | "both" | "neither" | "same_result" | "no_totals" | "no_other";
  row?: Fit; other?: Fit;
  /** a checked row: what is new since the check (null: nothing) */
  sinceChecked?: { otherArrived: boolean; totalsChoose: boolean } | null;
}

type Room = ReturnType<ReturnType<typeof recordRoom>>;

function need(a: Apply): [string, "w" | "l" | "d"][] | null {
  if (!a.redExternalId || !a.blueExternalId || a.method === "NC") return null;
  if (!a.winnerExternalId) return a.method === "DRAW" || a.method === "TDRAW" ? [[a.redExternalId, "d"], [a.blueExternalId, "d"]] : null;
  return a.winnerExternalId === a.redExternalId ? [[a.redExternalId, "w"], [a.blueExternalId, "l"]] : a.winnerExternalId === a.blueExternalId ? [[a.redExternalId, "l"], [a.blueExternalId, "w"]] : null;
}
const resultKey = (a: Apply) => (a.method === "NC" ? "nc" : a.winnerExternalId ? `w:${a.winnerExternalId}` : a.method === "DRAW" || a.method === "TDRAW" ? "draw" : `draw:${a.method}`);

function fit(a: Apply, room: (ext: string) => Room): Fit {
  const n = need(a);
  if (!n) return { ok: null, sides: [], blocked: "not counted" };
  const sides: Fit["sides"] = [];
  for (const [ext, k] of n) {
    const r = room(ext);
    if ("why" in r) return { ok: null, sides: [], blocked: { name: r.name, why: r.why as NoRoom } };
    sides.push({ name: r.name, result: k, left: r[k] });
  }
  return { ok: sides.every((x) => x.left > 0), sides };
}

export function totalsSay(main: DatabaseSync, acc: DatabaseSync, p: { id: number; source: string; target_key: string; evidence: unknown; checkedAt?: string | null }, room: (ext: string) => Room = recordRoom(main)): TotalsSay | null {
  const ev = (p.evidence ?? {}) as { disputed?: unknown; apply?: Apply };
  if (!ev.disputed || !ev.apply) return null;
  const other = otherVersion(acc, p);
  const b = other?.apply as Apply | undefined;
  let out: TotalsSay;
  if (!b) out = { verdict: "no_other" };
  else if (resultKey(ev.apply) === resultKey(b)) out = { verdict: "same_result" };
  else {
    const x = fit(ev.apply, room), y = fit(b, room);
    const verdict = x.ok === null && y.ok === null ? "no_totals" : x.ok && !y.ok ? "row" : y.ok && !x.ok ? "other" : x.ok && y.ok ? "both" : "neither";
    out = { verdict, row: x, other: y };
  }
  if (p.checkedAt !== undefined && p.checkedAt !== null) {
    // new since the check: the other article's row arriving after it, and the totals choosing a version (they are read fresh each time)
    const first = other?.rowId ? (acc.prepare("SELECT first_seen f FROM proposals WHERE id = ?").get(other.rowId) as { f: string } | undefined)?.f : undefined;
    const otherArrived = !!first && first > p.checkedAt, totalsChoose = out.verdict === "row" || out.verdict === "other";
    out.sinceChecked = otherArrived || totalsChoose ? { otherArrived, totalsChoose } : null;
  }
  return out;
}

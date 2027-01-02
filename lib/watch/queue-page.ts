import type { DatabaseSync } from "node:sqlite";
import { normalize } from "../fighter-search";
import { groupKeyOf } from "./group-key";
import { listProposals, type ProposalRow } from "./proposals";

/**
 * Round 356: one page of the updates queue. The list used to stop at the first 500 rows without saying so: with 694 waiting, 194 could not be reached one by one, and a
 * group's own rows were looked for among those 500 only. Now the group and the search are applied to every row here, and the answer says how many match.
 */
export const PAGE_STEP = 100;
export const MAX_PAGE = 1000;

export interface QueueQuery { status?: string; /** `source|kind|group`, as the groups view names it */ group?: string; /** words of the line, or the update's number */ q?: string; offset?: number; limit?: number }
export interface QueuePage { items: ProposalRow[]; /** every row that matches, shown or not */ total: number; /** the same, by `source|kind` */ kinds: Record<string, number> }


/** Whether a row answers the search: its number alone ("8674", "#8674", "No. 8674"), or every word somewhere in its line (accents and case ignored). */
export function matches(row: { id: number; label: string }, q: string): boolean {
  const n = /^(?:#|no\.?\s*)?(\d+)$/i.exec(q.trim());
  if (n && Number(n[1]) === row.id) return true;
  const label = normalize(row.label);
  return normalize(q).split(/\s+/).filter(Boolean).every((w) => label.includes(w));
}

export function queuePage(acc: DatabaseSync, o: QueueQuery = {}): QueuePage {
  const status = o.status ?? "pending", q = (o.q ?? "").trim();
  // what waits is in the order of its groups and dates; what is decided, newest decision first
  const order = status === "approved" || status === "rejected" ? "decided_at DESC, id DESC" : "source, kind, target_key, id";
  let rows = acc.prepare(`SELECT id, source, kind, target_key, label, checked_note${o.group ? ", evidence_json" : ""} FROM proposals WHERE status = ? ORDER BY ${order}`).all(status) as
    { id: number; source: string; kind: string; target_key: string; label: string; checked_note: string | null; evidence_json?: string | null }[];
  if (o.group) rows = rows.filter((r) => `${r.source}|${r.kind}|${groupKeyOf(r.kind, r.target_key, r.evidence_json, r.checked_note)}` === o.group);
  if (q) rows = rows.filter((r) => matches(r, q));
  const kinds: Record<string, number> = {};
  for (const r of rows) kinds[`${r.source}|${r.kind}`] = (kinds[`${r.source}|${r.kind}`] ?? 0) + 1;
  const from = Math.max(0, o.offset ?? 0), ids = rows.slice(from, from + Math.min(MAX_PAGE, Math.max(0, o.limit ?? PAGE_STEP))).map((r) => r.id);
  const byId = new Map(listProposals(acc, { status, ids }).map((r) => [r.id, r]));
  return { items: ids.flatMap((id) => byId.get(id) ?? []), total: rows.length, kinds };
}

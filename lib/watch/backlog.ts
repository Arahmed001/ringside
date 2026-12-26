import type { DatabaseSync } from "node:sqlite";

/**
 * Round 272 (the owner's option 4): what is waiting in the approval queue, by source and kind, and how long it has waited, for the top of /review/updates. While
 * the vendor's allowance is used up the queue only grows, and the groups below it say what each change is but not what is piling up or since when.
 */
export interface BacklogRow { source: string; kind: string; count: number; week: number; month: number; older: number; checked: number; oldest: string }
export interface Backlog { total: number; week: number; month: number; older: number; oldest: string | null; rows: BacklogRow[] }

const DAY = 86_400_000;
export function queueBacklog(acc: DatabaseSync, now = Date.now()): Backlog {
  const weekAgo = new Date(now - 7 * DAY).toISOString(), monthAgo = new Date(now - 30 * DAY).toISOString();
  const rows = (acc.prepare(`SELECT source, kind, COUNT(*) count,
      SUM(first_seen >= ?) week, SUM(first_seen < ? AND first_seen >= ?) month, SUM(first_seen < ?) older,
      SUM(checked_at IS NOT NULL) checked, MIN(first_seen) oldest
    FROM proposals WHERE status = 'pending' GROUP BY source, kind ORDER BY count DESC, source, kind`).all(weekAgo, weekAgo, monthAgo, monthAgo) as unknown as BacklogRow[])
    .map((r) => ({ source: r.source, kind: r.kind, count: Number(r.count), week: Number(r.week), month: Number(r.month), older: Number(r.older), checked: Number(r.checked), oldest: r.oldest }));
  const sum = (k: "count" | "week" | "month" | "older") => rows.reduce((n, r) => n + r[k], 0);
  return { total: sum("count"), week: sum("week"), month: sum("month"), older: sum("older"), oldest: rows.length ? rows.map((r) => r.oldest).sort()[0] : null, rows };
}

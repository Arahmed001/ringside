import type { DatabaseSync } from "node:sqlite";
import { heldFight } from "./held";

export interface NightSource {
  source: string;
  /** proposals first seen during the night */
  found: number;
  /** of those, still waiting */
  waiting: number;
  /** of those waiting, the ones the site has meanwhile (a result the vendor filled in, a fight already held): they cannot be approved */
  alreadyThere: number;
  /** decided since (approved or rejected) */
  decided: number;
  /** how many different articles (fighters) they were read from */
  articles: number;
}
export interface NightFound { startedAt: string; finishedAt: string | null; sources: NightSource[] }

/** Minutes after the night's end in which a proposal still counts as found that night (the status is written a moment after the watch step). */
const SLACK_MIN = 10;

/**
 * Round 251 (the owner's option 5): what last night's watch found, by source, for the top of /review/updates: from 25 December the nightly job also reads the
 * last fortnight's results from Wikipedia (PLAN 378), and the owner asked to see at a glance how many it found, from how many articles, and how many of them
 * the site has meanwhile (the vendor filled the result in, or the fight is already held). Null when there was no night, or it found nothing.
 */
export function lastNightFound(acc: DatabaseSync, main: DatabaseSync, night: { startedAt: string; finishedAt: string | null } | null): NightFound | null {
  if (!night?.startedAt || !Number.isFinite(Date.parse(night.startedAt))) return null;
  const to = night.finishedAt && Number.isFinite(Date.parse(night.finishedAt)) ? new Date(Date.parse(night.finishedAt) + SLACK_MIN * 60_000).toISOString() : "9999";
  const rows = acc.prepare("SELECT source, kind, status, evidence_json FROM proposals WHERE first_seen >= ? AND first_seen <= ? ORDER BY source").all(night.startedAt, to) as { source: string; kind: string; status: string; evidence_json: string | null }[];
  if (!rows.length) return null;
  const filled = main.prepare("SELECT COALESCE(method, '') <> '' OR winner_id IS NOT NULL x FROM bouts WHERE external_id = ?");
  const by = new Map<string, NightSource & { pages: Set<string> }>();
  for (const r of rows) {
    const s = by.get(r.source) ?? { source: r.source, found: 0, waiting: 0, alreadyThere: 0, decided: 0, articles: 0, pages: new Set<string>() };
    by.set(r.source, s);
    s.found++;
    const ev = r.evidence_json ? JSON.parse(r.evidence_json) as { page?: string; apply?: { boutExternalId?: string } } : null;
    if (ev?.page) s.pages.add(ev.page);
    if (r.status === "approved" || r.status === "rejected") { s.decided++; continue; }
    if (r.status !== "pending") continue;
    s.waiting++;
    const there = r.kind.startsWith("result_set") ? !!(ev?.apply?.boutExternalId && (filled.get(ev.apply.boutExternalId) as { x: number } | undefined)?.x)
      : r.kind === "fight_added" ? !!heldFight(main, { kind: r.kind, evidence: ev }) : false;
    if (there) s.alreadyThere++;
  }
  return { startedAt: night.startedAt, finishedAt: night.finishedAt, sources: [...by.values()].map(({ pages, ...s }) => ({ ...s, articles: pages.size })).sort((a, b) => b.found - a.found || a.source.localeCompare(b.source)) };
}

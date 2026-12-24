import type { DatabaseSync } from "node:sqlite";
import { championsSource } from "./champions";
import { newsResultsSource } from "./news-results";
import { newsTeamSource } from "./news-team";
import { resultsSource } from "./results";
import { fightsSource } from "./fights";
import { historySource } from "./history";
import { scoresSource } from "./fight-scores";
import { refereeSource } from "./fight-referee";
import { newBoxersSource } from "./new-boxers";
import { fixturesSource } from "./fixtures";
import { webPhotosSource } from "../photos/web";
import { teamSource } from "./team";
import { vendorSource } from "./vendor-apply";
import { reconcile, type ReconcileReport } from "./proposals";
import type { ApplyOutcome, WatchContext, WatchResult, WatchSource } from "./types";
import { audit } from "../accounts/store";

/** Every source the watcher knows. A new source is added here disabled, with its terms written down, and enabled once someone has read them. */export const SOURCES: WatchSource[] = [championsSource, resultsSource, fightsSource, historySource, newBoxersSource, newsResultsSource, teamSource, newsTeamSource, vendorSource, fixturesSource, webPhotosSource, scoresSource, refereeSource];

export interface WatchReport { source: string; compared: number; changes: number; refused: WatchResult["refused"]; proposals: ReconcileReport | null }

/** Looks at one source and stores what differs as pending proposals. With `dryRun` nothing is stored. Never touches the live data. */
export async function runWatch(sourceId: string, ctx: WatchContext, acc: DatabaseSync, o: { dryRun?: boolean; now?: string } = {}): Promise<WatchReport> {
  const src = SOURCES.find((s) => s.id === sourceId || s.id.endsWith(`:${sourceId}`));
  if (!src) throw new Error(`No such source: ${sourceId}. Choose from ${SOURCES.map((s) => s.id).join(", ")}.`);
  if (!src.enabled) throw new Error(`${src.id} is switched off until its terms have been read and recorded.`);
  if (!src.run) throw new Error(`${src.id} is not looked at by the watcher: its changes come from the daily update.`);
  // round 246 (option 2): a source that reports its progress has what it found so far stored as it goes; the counts of new proposals add up across the saves
  let earlier = 0;
  const run = o.dryRun ? ctx : { ...ctx, checkpoint: (soFar: WatchResult) => { earlier += reconcile(acc, src.id, soFar.changes, soFar.scope, o.now).added; ctx.progress?.flush?.(); ctx.log?.(`saved so far: ${soFar.changes.length} proposal(s) from what has been read`); } };
  const r = await src.run(run);
  const proposals = o.dryRun ? null : reconcile(acc, src.id, r.changes, r.retire ? (k: string) => r.scope.some((x) => k.startsWith(x)) || r.retire!(k) : r.scope, o.now);
  if (proposals) ctx.progress?.flush?.();
  if (proposals && earlier) { proposals.added += earlier; proposals.unchanged = Math.max(0, proposals.unchanged - earlier); }
  if (!o.dryRun && src.autoApply) {
    const a = applyAutomatically(src, ctx.main, acc, o.now);
    ctx.log?.(`applied by the run (${src.autoApply.note}): ${a.applied}${a.refused ? `; ${a.refused} could not be applied and wait for review` : ""}`);
  }
  return { source: src.id, compared: r.compared, changes: r.changes.length, refused: r.refused, proposals };
}

/** Round 241: applies the source's pending changes that its autoApply says yes to, each on its own; one that cannot be applied stays pending. */
export function applyAutomatically(src: WatchSource, main: DatabaseSync, acc: DatabaseSync, now = new Date().toISOString()): { applied: number; refused: number } {
  const auto = src.autoApply;
  if (!auto) return { applied: 0, refused: 0 };
  const rows = acc.prepare("SELECT id, kind, target_key, old_json, new_json, evidence_json FROM proposals WHERE source = ? AND status = 'pending' ORDER BY id").all(src.id) as
    { id: number; kind: string; target_key: string; old_json: string | null; new_json: string | null; evidence_json: string | null }[];
  const parse = (x: string | null) => (x == null ? null : JSON.parse(x));
  const mark = acc.prepare("UPDATE proposals SET status = 'approved', decided_by = NULL, decided_at = ?, note = ? WHERE id = ? AND status = 'pending'");
  let applied = 0, refused = 0;
  for (const p of rows) {
    const evidence = parse(p.evidence_json);
    if (!auto.when({ kind: p.kind, targetKey: p.target_key, evidence })) continue;
    let out: ApplyOutcome;
    try { out = src.apply(main, { kind: p.kind, targetKey: p.target_key, old: parse(p.old_json), new: parse(p.new_json), evidence }); } catch { refused++; continue; }
    if (!out.ok) { refused++; continue; }
    mark.run(now, `applied by the run: ${auto.note}`, p.id);
    audit(acc, null, "update.auto_approve", `proposal:${p.id}`, JSON.stringify({ source: src.id, kind: p.kind, key: p.target_key }));
    applied++;
  }
  return { applied, refused };
}

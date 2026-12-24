import type { DatabaseSync } from "node:sqlite";
import { audit, nowIso } from "../accounts/store";
import type { User } from "../accounts/users";
import { SOURCES } from "./run";
import { cleanUp, queueCleanup, type DecideError } from "./decide";
import { heldFight } from "./held";

export type OtherError = DecideError | "not_disputed" | "no_other_version" | "already_held";

interface Twin { targetKey: string; label?: string; new: unknown; apply: unknown; page?: string; quote?: string }
interface Disputed { toldBy?: string; otherVersion?: string; other?: Twin }

/**
 * The other version of a disputed fight, as a proposal of its own: the one the row carries (from round 251), else the other article's row in the queue, whatever
 * became of it (waiting, rejected, no longer true). Null when neither is there.
 */
export function otherVersion(acc: DatabaseSync, p: { id: number; source: string; target_key: string; evidence: unknown }): (Twin & { rowId: number | null; evidence: Record<string, unknown> }) | null {
  const ev = (p.evidence ?? {}) as { disputed?: Disputed } & Record<string, unknown>;
  if (!ev.disputed) return null;
  const at = p.target_key.lastIndexOf("|told-by|");
  const scope = at >= 0 ? p.target_key.slice(0, at) : null;
  const row = scope ? acc.prepare("SELECT id, target_key, label, new_json, evidence_json FROM proposals WHERE source = ? AND target_key LIKE ? AND target_key <> ? ORDER BY (status = 'pending') DESC, id DESC LIMIT 1")
    .get(p.source, `${scope.replace(/[%_]/g, (c) => `\\${c}`)}|told-by|%`, p.target_key) as { id: number; target_key: string; label: string; new_json: string | null; evidence_json: string | null } | undefined : undefined;
  if (row) {
    const e = row.evidence_json ? JSON.parse(row.evidence_json) as Record<string, unknown> : {};
    return { rowId: row.id, targetKey: row.target_key, label: row.label, new: row.new_json ? JSON.parse(row.new_json) : null, apply: e.apply, page: e.page as string | undefined, quote: e.quote as string | undefined, evidence: e };
  }
  const o = ev.disputed.other;
  if (!o?.apply) return null;
  const { disputed: _d, ...rest } = ev;
  void _d;
  return { ...o, rowId: null, evidence: { ...rest, page: o.page, quote: o.quote, apply: o.apply, disputed: { toldBy: "the other article", otherVersion: ev.disputed.otherVersion } } };
}

/**
 * Round 251 (the owner's option 2): approve the other article's version of a disputed fight instead of the one the row shows. On 24 December third sources
 * said the other version was right for Santa Cruz v Terrazas and Pulev v Abell, and only the wrong one could be approved. Writes the other version (as its own
 * row's approval would), marks the other row approved when it was waiting, and closes this row as rejected, saying which version was written. ADMINS only.
 * A fight already on the site is refused (`already_held`): correct it on its page instead.
 */
export function approveOther(admin: User | null, id: number, main: DatabaseSync, acc: DatabaseSync, after: "now" | "later" = "now"): { ok: true; otherRow: number | null } | { error: OtherError } {
  if (!admin || admin.role !== "admin") return { error: "forbidden" };
  const p = acc.prepare("SELECT * FROM proposals WHERE id = ?").get(id) as Record<string, string | number | null> | undefined;
  if (!p) return { error: "not_found" };
  if (p.status !== "pending") return { error: "not_pending" };
  const evidence = p.evidence_json ? JSON.parse(p.evidence_json as string) : null;
  if (p.kind !== "fight_added" || !(evidence as { disputed?: unknown } | null)?.disputed) return { error: "not_disputed" };
  const other = otherVersion(acc, { id, source: p.source as string, target_key: p.target_key as string, evidence });
  if (!other) return { error: "no_other_version" };
  if (heldFight(main, { kind: "fight_added", evidence: other.evidence })) return { error: "already_held" };
  const src = SOURCES.find((s) => s.id === p.source);
  if (!src) return { error: "unknown_source" };
  let r;
  try { r = src.apply(main, { kind: "fight_added", targetKey: other.targetKey, old: null, new: other.new, evidence: other.evidence }); } catch { return { error: "failed" }; }
  if (!r.ok) return { error: r.error as DecideError };
  const now = nowIso();
  const note = other.rowId ? `the other article's version was approved instead (row ${other.rowId})` : "the other article's version was approved instead";
  acc.exec("BEGIN IMMEDIATE");
  try {
    if (other.rowId) acc.prepare("UPDATE proposals SET status = 'approved', decided_by = ?, decided_at = ?, note = ? WHERE id = ? AND status = 'pending'").run(admin.id, now, `approved from row ${id}`, other.rowId);
    acc.prepare("UPDATE proposals SET status = 'rejected', decided_by = ?, decided_at = ?, note = ? WHERE id = ?").run(admin.id, now, note, id);
    audit(acc, admin.username, "update.approve_other", `proposal:${id}`, JSON.stringify({ source: p.source, key: p.target_key, other: other.targetKey, otherRow: other.rowId }));
    acc.exec("COMMIT");
  } catch (e) { acc.exec("ROLLBACK"); throw e; }
  if (r.changed) { if (after === "later") queueCleanup(main, acc, !!r.ratings); else cleanUp(main, acc, !!r.ratings); }
  return { ok: true, otherRow: other.rowId };
}

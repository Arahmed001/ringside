import type { DatabaseSync } from "node:sqlite";
import { audit } from "../accounts/store";
import type { User } from "../accounts/users";
import { decideInChunks, type After, type DecideError, type DecideReport } from "./decide";
import { baseField, groupKeyOf, isChecked } from "./group-key";
import { VENDOR_SOURCE_ID } from "./vendor-gate";

/**
 * The approval page's groups: the waiting proposals of one source and kind, by the field they are about ("boxers.height_cm: 412 changes, median change 2 cm, largest 15 cm", with
 * ten samples). An administrator can approve or reject a whole group at once, whatever its size: the server decides on exactly the proposals the page described (the count is
 * sent back and checked, so a proposal that arrived after the page loaded is never approved unseen).
 */
export interface GroupView {
  /** `source|kind|field`: the group's name for the page and the API */
  key: string; source: string; kind: string; field: string;
  count: number; fills: number; replaces: number; clears: number;
  numeric: boolean; medianDelta?: number; maxDelta?: number;
  samples: { id: number; label: string; old: unknown; new: unknown; /** round 246: the pages the proposal was read from (both articles when both were) */ links?: string[] }[];
  /** round 246 (the owner's option 4): the samples are a random draw (a big group), not the first rows */
  spot?: boolean;
  oldestSeen: string;
  /** round 245 (the owner's option 6): title reigns counted by title ("IBF Flyweight 6, WBA Heavyweight 4"), so a group can be read before it is approved */
  breakdown?: { label: string; count: number }[];
  /** round 251 (the owner's option 1): of a "fight added" group, how many rows are about a fight already on the site exactly as they say (filled in by the route) */
  heldSame?: number;
  /** round 273 (the owner's option 4): of a "fight added" group, how many rows fill a gap in both fighters' official records (lib/watch/gap-fill.ts; filled in by the route) */
  fillsGap?: number;
}
const SAMPLES = 10;
/** Round 245: a title-reign group shows every row (the backlog is a few dozen), so it can be approved after reading all of it. */
const REIGN_SAMPLES = 100;
const isReign = (kind: string) => kind.startsWith("reign_");
/** Round 246: a group bigger than this shows SPOT samples drawn at random, a fresh draw on every load, each with links to the pages it was read from. */
const SPOT_FROM = 50, SPOT = 20;
const wiki = (page: unknown) => (typeof page === "string" && page ? `https://en.wikipedia.org/wiki/${encodeURIComponent(page.replace(/ /g, "_"))}` : null);
/** The pages a proposal was read from: its own link, and the other article when there is one (history fights: both articles, or the other version's). */
function linksOf(evidence: string | null | undefined): string[] {
  let e: { url?: unknown; alsoPage?: unknown; disputed?: { otherPage?: unknown } } | null = null;
  try { e = evidence ? JSON.parse(evidence) : null; } catch { return []; }
  const out = [typeof e?.url === "string" && /^https:\/\//.test(e.url) ? e.url : null, wiki(e?.alsoPage), wiki(e?.disputed?.otherPage)].filter((x): x is string => !!x);
  return [...new Set(out)];
}
const blank = (v: unknown) => v === null || v === undefined || v === "";
const median = (xs: number[]) => { if (!xs.length) return undefined; const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** The one value a field_change is about (its old and new), for the statistics. */
function pair(kind: string, old: unknown, now: unknown): { old: unknown; new: unknown } {
  if (kind !== "field_change") return { old: undefined, new: undefined };
  const o = (old ?? {}) as Record<string, unknown>, n = (now ?? {}) as Record<string, unknown>, col = Object.keys(n)[0];
  return { old: o[col], new: n[col] };
}

export function proposalGroups(acc: DatabaseSync, status = "pending", random: () => number = Math.random): GroupView[] {
  const rows = acc.prepare("SELECT id, source, kind, target_key, label, old_json, new_json, evidence_json, first_seen, checked_note FROM proposals WHERE status = ? ORDER BY source, kind, target_key").all(status) as { id: number; source: string; kind: string; target_key: string; label: string; old_json: string | null; new_json: string | null; first_seen: string }[];
  const groups = new Map<string, GroupView & { deltas: number[] }>();
  // round 246: each row's group first, so a big group's samples can be drawn at random from all of it (a reservoir of SPOT)
  // round 250: a proposal checked and found unsourced sits in its group's checked part
  const keyOf = rows.map((r) => { const field = groupKeyOf(r.kind, r.target_key, (r as { evidence_json?: string | null }).evidence_json, (r as { checked_note?: string | null }).checked_note); return { field, key: `${r.source}|${r.kind}|${field}` }; });
  const sizes = new Map<string, number>(); for (const k of keyOf) sizes.set(k.key, (sizes.get(k.key) ?? 0) + 1);
  for (const [i, r] of rows.entries()) {
    const { field, key } = keyOf[i];
    const g = groups.get(key) ?? (() => { const x: GroupView & { deltas: number[] } = { key, source: r.source, kind: r.kind, field, count: 0, fills: 0, replaces: 0, clears: 0, numeric: false, samples: [], oldestSeen: r.first_seen, deltas: [] }; groups.set(key, x); return x; })();
    g.count++;
    if (r.first_seen < g.oldestSeen) g.oldestSeen = r.first_seen;
    const o = r.old_json ? JSON.parse(r.old_json) : null, n = r.new_json ? JSON.parse(r.new_json) : null;
    const { old, new: now } = pair(r.kind, o, n);
    if (r.kind === "field_change") {
      if (blank(old) && !blank(now)) g.fills++; else if (!blank(old) && blank(now)) g.clears++; else g.replaces++;
      if (typeof old === "number" && typeof now === "number") { g.numeric = true; g.deltas.push(Math.abs(now - old)); }
    }
    // round 250 (option 4): a group of fights from Wikipedia says, before any is opened, whether each goes on a card we hold or writes a new one, and when
    if (r.kind === "fight_added") {
      const cardNote = r.label.includes("a new one is written") ? "new card" : "held card";
      const decade = /, (\d{3})\d-\d\d-\d\d/.exec(r.label)?.[1];
      for (const label of [cardNote, ...(decade ? [`${decade}0s`] : [])]) { const b = (g.breakdown ??= []).find((x) => x.label === label); if (b) b.count++; else g.breakdown.push({ label, count: 1 }); }
    }
    if (isReign(r.kind)) { const t = r.label.split(": ")[0]; const b = (g.breakdown ??= []).find((x) => x.label === t); if (b) b.count++; else g.breakdown.push({ label: t, count: 1 }); }
    const sample = { id: r.id, label: r.label, old: r.kind === "field_change" ? old : o, new: r.kind === "field_change" ? now : n, links: linksOf((r as { evidence_json?: string | null }).evidence_json) };
    // a field change group keeps its first rows: its statistics (median, largest change) already describe the whole of it
    if (!isReign(r.kind) && r.kind !== "field_change" && sizes.get(key)! > SPOT_FROM) {
      g.spot = true;
      if (g.samples.length < SPOT) g.samples.push(sample);
      else { const j = Math.floor(random() * g.count); if (j < SPOT) g.samples[j] = sample; }
    } else if (g.samples.length < (isReign(r.kind) ? REIGN_SAMPLES : SAMPLES)) g.samples.push(sample);
  }
  for (const g of groups.values()) g.breakdown?.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  return [...groups.values()].map(({ deltas, ...g }) => ({ ...g, ...(deltas.length ? { medianDelta: median(deltas), maxDelta: Math.max(...deltas) } : {}) })).sort((a, b) => Number(isChecked(a.field)) - Number(isChecked(b.field)) || b.count - a.count || a.key.localeCompare(b.key)); // round 250: the checked parts last
}

export type GroupError = DecideError | "group_changed" | "group_empty" | "pick_one";
export interface GroupResult { report: DecideReport; failed: Record<string, number> }
const BIG = 100000;

function idsOf(acc: DatabaseSync, source: string, kind: string | null, field: string | null): number[] {
  const rows = acc.prepare("SELECT id, kind, target_key, evidence_json, checked_note FROM proposals WHERE status = 'pending' AND source = ? ORDER BY id").all(source) as { id: number; kind: string; target_key: string; evidence_json: string | null; checked_note: string | null }[];
  return rows.filter((r) => (kind === null || r.kind === kind) && (field === null || groupKeyOf(r.kind, r.target_key, r.evidence_json, r.checked_note) === field)).map((r) => r.id);
}

/** Decides on every waiting proposal of one group. `expectCount` is how many the administrator was shown: any other number is refused (`group_changed`). */
/** Round 247 (option 6): the sampled rows the page showed for the group (only ids in it), for the log: how many, and up to 100 of them. */
export function spotLog(ids: number[], shown: number[] = []): { shown?: number; shownIds?: number[] } {
  const inGroup = new Set(ids), seen = [...new Set(shown)].filter((id) => inGroup.has(id));
  return seen.length ? { shown: seen.length, shownIds: seen.slice(0, 100) } : {};
}

export async function decideGroup(admin: User | null, g: { source: string; kind: string; field: string; decision: "approved" | "rejected"; note: string; expectCount: number; shown?: number[] }, main: DatabaseSync, acc: DatabaseSync, after: After = "now"): Promise<GroupResult | { error: GroupError }> {
  if (!admin || admin.role !== "admin") return { error: "forbidden" };
  // round 245: each disputed fight is there twice (one version per article): approving both at once would keep whichever came first; reject-all is fine
  if (baseField(g.field) === "fight.disputed" && g.decision === "approved") return { error: "pick_one" };
  const ids = idsOf(acc, g.source, g.kind, g.field);
  if (!ids.length) return { error: "group_empty" };
  if (ids.length !== g.expectCount) return { error: "group_changed" };
  const report = await decideInChunks(admin, ids, g.decision, g.note, main, acc, BIG, undefined, after);
  if ("error" in report) return report;
  const failed: Record<string, number> = {};
  for (const r of report.results) if (!r.ok) failed[r.error ?? "failed"] = (failed[r.error ?? "failed"] ?? 0) + 1;
  audit(acc, admin.username, g.decision === "approved" ? "update.group_approve" : "update.group_reject", `group:${g.kind}|${g.field}`, JSON.stringify({ source: g.source, count: ids.length, done: report.approved + report.rejected, failed, ...spotLog(ids, g.shown) }));
  return { report, failed };
}

/**
 * The baseline action: accept the present state of the vendor's feed, in one logged step: every waiting vendor proposal. It is the answer to "the first night of holding left
 * a pile": after looking at the groups and their samples, an administrator accepts what is there so that what arrives afterwards is the real news. A note is required.
 */
export async function acceptEverythingWaiting(admin: User | null, o: { note: string; expectCount: number }, main: DatabaseSync, acc: DatabaseSync, after: After = "now"): Promise<GroupResult | { error: GroupError }> {
  if (!admin || admin.role !== "admin") return { error: "forbidden" };
  if (!o.note.trim()) return { error: "note_required" };
  const ids = idsOf(acc, VENDOR_SOURCE_ID, null, null);
  if (!ids.length) return { error: "group_empty" };
  if (ids.length !== o.expectCount) return { error: "group_changed" };
  const report = await decideInChunks(admin, ids, "approved", o.note, main, acc, BIG, undefined, after);
  if ("error" in report) return report;
  const failed: Record<string, number> = {};
  for (const r of report.results) if (!r.ok) failed[r.error ?? "failed"] = (failed[r.error ?? "failed"] ?? 0) + 1;
  audit(acc, admin.username, "update.baseline", "vendor:boxing-data-api", JSON.stringify({ count: ids.length, done: report.approved, failed, note: o.note.slice(0, 300) }));
  return { report, failed };
}

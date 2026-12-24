import type { DatabaseSync } from "node:sqlite";
import type { User } from "../accounts/users";
import { audit } from "../accounts/store";

/**
 * Round 250 (option 4): a waiting proposal an administrator has checked and found no trustworthy source for. It stays waiting (nothing is approved or
 * refused) but moves to its own folded group, `<group>.checked`, with the note, so the groups that need a decision are not buried under it: on 24 December
 * 28 of the disputed Wikipedia fights had been checked against third sources by research agents and nothing settled them. Undone by marking it again with no
 * note. The group names (`groupKeyOf`, `isChecked`, `baseField`) are in group-key.ts, for the browser.
 */
export type CheckedError = "forbidden" | "note_required" | "too_many" | "not_pending";
export const MAX_CHECKED = 100;

/** Marks (note) or unmarks (note null) waiting proposals as checked. Only pending ones; returns how many changed. */
export function markChecked(admin: User | null, ids: number[], note: string | null, acc: DatabaseSync): { ok: true; changed: number } | { ok: false; error: CheckedError } {
  if (!admin || admin.role !== "admin") return { ok: false, error: "forbidden" };
  if (ids.length > MAX_CHECKED) return { ok: false, error: "too_many" };
  const n = note === null ? null : note.replace(/\s+/g, " ").trim().slice(0, 500);
  if (n !== null && n.length < 5) return { ok: false, error: "note_required" };
  const set = acc.prepare("UPDATE proposals SET checked_note = ?, checked_at = ?, checked_by = ? WHERE id = ? AND status = 'pending'");
  let changed = 0;
  acc.exec("BEGIN");
  try {
    for (const id of ids) changed += Number(set.run(n, n === null ? null : new Date().toISOString(), n === null ? null : admin.username, id).changes);
    acc.exec("COMMIT");
  } catch (e) { acc.exec("ROLLBACK"); throw e; }
  if (!changed && ids.length) return { ok: false, error: "not_pending" };
  audit(acc, admin.username, n === null ? "update.unchecked" : "update.checked", `proposals:${ids.slice(0, 20).join(",")}${ids.length > 20 ? "…" : ""}`, JSON.stringify({ count: changed, note: n }));
  return { ok: true, changed };
}

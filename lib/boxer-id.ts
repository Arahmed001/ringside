import type { DatabaseSync } from "node:sqlite";

/**
 * The boxer an outside id leads to: the profile that carries it, or (round 317) the one it was merged into. A proposal approved for a profile that has since
 * been merged (data/corrections/fighters.json) still names the old id, and its fight belongs to the profile kept.
 */
export function boxerIdOf(db: DatabaseSync, ext: string | null | undefined): number | null {
  if (!ext) return null;
  const own = db.prepare("SELECT id FROM boxers WHERE external_id = ?").get(ext) as { id: number } | undefined;
  return own?.id ?? mergedInto(db, ext);
}

/** The profile kept when the one with this outside id was merged away, or null. */
export function mergedInto(db: DatabaseSync, ext: string): number | null {
  if (!db.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'boxer_aliases'").get()) return null;
  return (db.prepare("SELECT b.id FROM boxer_aliases a JOIN boxers b ON b.id = a.boxer_id WHERE a.external_id = ?").get(ext) as { id: number } | undefined)?.id ?? null;
}

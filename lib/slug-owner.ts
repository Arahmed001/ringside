import type { DatabaseSync } from "node:sqlite";
import { slugify } from "./slug";

/**
 * Round 242: the plain address of a name (/boxers/muhammad-ali) belongs to the fighter people mean by it. Slugs are handed out first come: a load gives
 * `muhammad-ali` to whichever Muhammad Ali the vendor listed first, and the Hall of Famer added later from Wikidata became `muhammad-ali-3`. Here a fighter of
 * that name best known (the Hall of Fame first, then a Wikipedia article) takes the plain address from a holder less known, and the holder takes the other
 * address. Only when that fighter is alone at the top (two Hall of Famers of one name are left as they are). Returns the swaps made.
 */
export function giveFamousSlugs(db: DatabaseSync, log: (m: string) => void = () => {}): number {
  const cols = new Set((db.prepare("PRAGMA table_info(boxers)").all() as { name: string }[]).map((c) => c.name));
  if (!cols.has("slug")) return 0;
  const hof = cols.has("ibhof_id") ? "COALESCE(ibhof_id, '') <> ''" : "0";
  const wiki = cols.has("wikipedia_title") ? "COALESCE(wikipedia_title, '') <> ''" : "0";
  // how well known: 2 in the Hall of Fame, 1 with a Wikipedia article, 0 neither
  const rows = db.prepare(`SELECT id, slug, name, CASE WHEN ${hof} THEN 2 WHEN ${wiki} THEN 1 ELSE 0 END famous FROM boxers`).all() as { id: number; slug: string; name: string; famous: number }[];
  const byBase = new Map<string, typeof rows>();
  for (const r of rows) {
    const base = slugify(r.name);
    if (!base || (r.slug !== base && !new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\\d+$`).test(r.slug))) continue;
    (byBase.get(base) ?? byBase.set(base, []).get(base)!).push(r);
  }
  const set = db.prepare("UPDATE boxers SET slug = ? WHERE id = ?");
  let swaps = 0;
  for (const [base, group] of byBase) {
    if (group.length < 2) continue;
    const holder = group.find((r) => r.slug === base);
    const top = Math.max(...group.map((r) => r.famous));
    const famous = group.filter((r) => r.famous === top);
    // the one best known, alone at that level and better known than the holder (a Hall of Famer over a namesake with an article; an article over neither)
    if (!holder || famous.length !== 1 || holder.famous >= top) continue;
    const star = famous[0];
    db.exec("BEGIN IMMEDIATE");
    try {
      set.run(`${base}--swap-${holder.id}`, holder.id); // the slug is unique: step aside first
      set.run(base, star.id);
      set.run(star.slug, holder.id);
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
    log(`/boxers/${base} is now ${star.name} (#${star.id}); #${holder.id} moved to /boxers/${star.slug}`);
    swaps++;
  }
  return swaps;
}

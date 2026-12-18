import type { DatabaseSync } from "node:sqlite";
import type { PunchLine } from "./types";

/**
 * Small lookups the pages and API routes need straight from the database (forms that name a fighter or a bout from the address, a bout's punch counts),
 * kept here so the SQL lives in lib/ and the same question is asked one way.
 */

/** A fighter named in an address (`?boxer=slug`), as the report and contribute forms show it. An over-long slug is cut, not looked up whole. */
export function boxerBySlug(db: DatabaseSync, slug: string): { slug: string; name: string } | undefined {
  return db.prepare("SELECT slug, name FROM boxers WHERE slug = ?").get(slug.slice(0, 120)) as { slug: string; name: string } | undefined;
}

/** The supplier's id for a fighter, which reports and contributions are filed against: "" when the slug is unknown. */
export function boxerExternalId(db: DatabaseSync, slug: string): string {
  return (db.prepare("SELECT external_id e FROM boxers WHERE slug = ?").get(slug) as { e: string } | undefined)?.e ?? "";
}

/** A bout as the report form names it: the supplier's id, the scheduled rounds, the method, and the two names. */
export function boutForReport(db: DatabaseSync, id: number): { ext: string; rounds: number | null; method: string | null; rn: string; un: string } | undefined {
  return db.prepare("SELECT x.external_id ext, x.rounds, x.method, r.name rn, u.name un FROM bouts x JOIN boxers r ON r.id = x.red_id JOIN boxers u ON u.id = x.blue_id WHERE x.id = ?").get(id) as { ext: string; rounds: number | null; method: string | null; rn: string; un: string } | undefined;
}

/** A bout's punch counts, round by round. */
export function punchLines(db: DatabaseSync, boutId: number): PunchLine[] {
  return db.prepare("SELECT bout_id AS boutId, boxer_id AS boxerId, round, thrown, landed, power_thrown AS powerThrown, power_landed AS powerLanded, jab_thrown AS jabThrown, jab_landed AS jabLanded FROM punch_stats WHERE bout_id = ? ORDER BY round").all(boutId) as unknown as PunchLine[];
}

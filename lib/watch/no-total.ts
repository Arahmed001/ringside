import type { DatabaseSync } from "node:sqlite";

/**
 * Round 277 (the owner's option 5, 2026-12-27): the fighters whose missing official total keeps waiting fights off the gap button, and which of them
 * the vendor night will ask about. The nightly update fetches the fighters of the vendor's cards from its start date (updateSince, lib/vendor-backfill.ts)
 * on, so a fighter on a vendor card held since then gets their total fetched again; the rest can only get one from somewhere else. (A fighter on a card
 * the vendor adds that we do not hold yet is asked too: that cannot be told before the night.) Reads only.
 */
export interface NoTotal { rows: number; fighters: number; askedByVendorNight: string[]; since: string | null }

export function noTotalFighters(main: DatabaseSync, acc: DatabaseSync, since: string | null, only?: number[]): NoTotal {
  // round 278 (option 2): `only` = the rows the gap report itself left out for a missing total (noTotalIds), so the line agrees with the report above it
  const keep = only ? new Set(only) : null;
  const who = main.prepare("SELECT id, name, vendor_wins w, vendor_losses l, vendor_draws d FROM boxers WHERE external_id = ?");
  const onVendorCard = main.prepare(`SELECT 1 x FROM bouts b JOIN events e ON e.id = b.event_id WHERE (b.red_id = ? OR b.blue_id = ?) AND e.date >= ?
    AND COALESCE(e.external_id, '') NOT LIKE 'wikipedia:%' AND COALESCE(e.external_id, '') NOT LIKE 'online:%' LIMIT 1`);
  const fighters = new Map<string, { id: number; name: string }>();
  let rows = 0;
  for (const p of acc.prepare("SELECT id, evidence_json e FROM proposals WHERE status = 'pending' AND kind = 'fight_added'").all() as { id: number; e: string | null }[]) {
    if (keep && !keep.has(p.id)) continue;
    const a = p.e ? (JSON.parse(p.e) as { apply?: { redExternalId?: string; blueExternalId?: string } }).apply : undefined;
    let blocked = false;
    for (const ext of [a?.redExternalId, a?.blueExternalId]) {
      if (!ext) continue;
      const b = who.get(ext) as { id: number; name: string; w: number | null; l: number | null; d: number | null } | undefined;
      if (!b || b.w === null || b.w + (b.l ?? 0) + (b.d ?? 0) === 0) { blocked = true; if (b) fighters.set(ext, { id: b.id, name: b.name }); }
    }
    if (blocked) rows++;
  }
  const asked = since ? [...fighters.values()].filter((f) => onVendorCard.get(f.id, f.id, since)).map((f) => f.name).sort() : [];
  return { rows, fighters: fighters.size, askedByVendorNight: asked, since };
}

export function noTotalLine(n: NoTotal): string {
  if (!n.fighters) return "No waiting fight is held up by a fighter without an official total.";
  const k = n.askedByVendorNight.length;
  const head = `${n.rows} waiting fight(s) wait for a total for ${n.fighters} fighter(s)`;
  if (!n.since) return `${head}; the vendor night's start date is not known here.`;
  if (!k) return `${head}; none of them is on a vendor card since ${n.since}, so the vendor night is not expected to bring their totals (only a card the vendor adds for them could): they need a total from somewhere else.`;
  return `${head}; ${k} of them ${k === 1 ? "is" : "are"} on a vendor card since ${n.since}, so the vendor night asks for ${k === 1 ? "that total" : "their totals"} (${n.askedByVendorNight.slice(0, 8).join(", ")}${k > 8 ? ", ..." : ""}); the other ${n.fighters - k} need a total from somewhere else.`;
}

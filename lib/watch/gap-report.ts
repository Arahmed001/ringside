import type { DatabaseSync } from "node:sqlite";
import { gapFill, type GapRow } from "./gap-fill";
import { proposalGroups } from "./groups";

/**
 * Round 274 (the owner's option 2): before anyone presses "Approve the N that fill a gap" (round 273), what it would approve, group by group: how many of the
 * group's waiting fights, and a sample of them with the gap each fills ("Joe Bloggs: 2 wins missing of 25"). Reads only; nothing is decided.
 */
export interface GapGroupReport { source: string; field: string; waiting: number; fills: number; samples: { id: number; label: string; why: string }[] }

const WORD = { w: ["win", "wins"], l: ["loss", "losses"], d: ["draw", "draws"] } as const;

export function gapReport(main: DatabaseSync, acc: DatabaseSync, o: { samples?: number; random?: () => number } = {}): GapGroupReport[] {
  const n = o.samples ?? 10, random = o.random ?? Math.random;
  const label = acc.prepare("SELECT label FROM proposals WHERE id = ?");
  const who = main.prepare("SELECT name, vendor_wins w, vendor_losses l, vendor_draws d FROM boxers WHERE external_id = ?");
  const why = (g: GapRow) => g.sides.map((s) => {
    const b = who.get(s.ext) as { name: string; w: number; l: number; d: number } | undefined;
    const total = b ? b[s.result] : null;
    return `${b?.name ?? s.ext}: ${s.left} ${WORD[s.result][s.left === 1 ? 0 : 1]} missing${total !== null ? ` of ${total}` : ""}`;
  }).join("; ");
  const out: GapGroupReport[] = [];
  for (const g of proposalGroups(acc, "pending", random)) {
    if (g.kind !== "fight_added") continue;
    const rows = gapFill(main, acc, g.source, g.kind, g.field);
    // a random draw from the whole group, shown in the order the rows came
    const pick = rows.map((r) => ({ r, k: random() })).sort((a, b) => a.k - b.k).slice(0, n).map((x) => x.r).sort((a, b) => a.id - b.id);
    out.push({ source: g.source, field: g.field, waiting: g.count, fills: rows.length, samples: pick.map((r) => ({ id: r.id, label: (label.get(r.id) as { label: string } | undefined)?.label ?? `proposal ${r.id}`, why: why(r) })) });
  }
  return out;
}

export function printGapReport(rep: GapGroupReport[], print: (s: string) => void = console.log) {
  const waiting = rep.reduce((a, g) => a + g.waiting, 0), fills = rep.reduce((a, g) => a + g.fills, 0);
  print(`updates:gap  (reads only: nothing is approved)\n  ${fills} of ${waiting} waiting "fight added" row(s) fill a gap in both fighters' official records.\n`);
  for (const g of rep) {
    print(`${g.field}  (${g.source})\n  ${g.fills} of ${g.waiting} would be approved by "Approve the ${g.fills} that fill a gap"${g.field.startsWith("fight.disputed") ? " (never for the disputed group)" : ""}`);
    for (const s of g.samples) print(`   #${s.id} ${s.label}\n        ${s.why}`);
    print("");
  }
  print("The check is the result against each fighter's official totals; the round and method are not checked. The button is on /review/updates.");
}

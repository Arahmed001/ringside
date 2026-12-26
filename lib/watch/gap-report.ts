import type { DatabaseSync } from "node:sqlite";
import { gapFill, type GapRow } from "./gap-fill";
import { proposalGroups } from "./groups";

/**
 * Round 274 (the owner's option 2): before anyone presses "Approve the N that fill a gap" (round 273), what it would approve, group by group: how many of the
 * group's waiting fights, and a sample of them with the gap each fills ("Joe Bloggs: 2 wins missing of 25"). Reads only; nothing is decided.
 */
export interface GapGroupReport { source: string; field: string; waiting: number; fills: number; samples: { id: number; label: string; why: string }[];
  /** round 275 (the owner's option 1): the rows left out, by reason, most first, each with a few samples */
  left: { reason: string; count: number; ids: number[]; samples: { id: number; label: string; fighter?: string }[];
    /** round 276 (the owner's option 3): for a reason about one fighter, how many different fighters, and those behind more than one row, most first */
    fighters?: { distinct: number; repeated: { name: string; rows: number }[] } }[] }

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
    const skipped = new Map<string, number[]>(), fighterOf = new Map<number, string>();
    const rows = gapFill(main, acc, g.source, g.kind, g.field, (id, reason, fighter) => { (skipped.get(reason) ?? skipped.set(reason, []).get(reason)!).push(id); if (fighter) fighterOf.set(id, fighter); });
    const fightersOf = (ids: number[]) => {
      const named = ids.map((id) => fighterOf.get(id)).filter((x): x is string => !!x);
      if (!named.length) return {};
      const by = new Map<string, number>();
      for (const n of named) by.set(n, (by.get(n) ?? 0) + 1);
      return { fighters: { distinct: by.size, repeated: [...by].filter(([, c]) => c > 1).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8).map(([name, rows]) => ({ name, rows })) } };
    };
    const lab = (id: number) => (label.get(id) as { label: string } | undefined)?.label ?? `proposal ${id}`;
    const left = [...skipped].sort((a, b) => b[1].length - a[1].length).map(([reason, ids]) => ({ reason, count: ids.length, ids, samples: ids.map((id) => ({ id, k: random() })).sort((a, b) => a.k - b.k).slice(0, Math.min(n, 5)).map((x) => x.id).sort((a, b) => a - b).map((id) => ({ id, label: lab(id), ...(fighterOf.has(id) ? { fighter: fighterOf.get(id) } : {}) })), ...fightersOf(ids) }));
    // a random draw from the whole group, shown in the order the rows came
    const pick = rows.map((r) => ({ r, k: random() })).sort((a, b) => a.k - b.k).slice(0, n).map((x) => x.r).sort((a, b) => a.id - b.id);
    out.push({ source: g.source, field: g.field, waiting: g.count, fills: rows.length, samples: pick.map((r) => ({ id: r.id, label: lab(r.id), why: why(r) })), left });
  }
  return out;
}

export function printGapReport(all: GapGroupReport[], print: (s: string) => void = console.log, o: { whyNot?: boolean } = {}) {
  // round 275: the disputed groups are never approved together (one version each), so they are named once rather than listed as "0 of N"
  const disputed = all.filter((g) => g.field.startsWith("fight.disputed")), rep = all.filter((g) => !g.field.startsWith("fight.disputed"));
  const waiting = rep.reduce((a, g) => a + g.waiting, 0), fills = rep.reduce((a, g) => a + g.fills, 0);
  print(`updates:gap  (reads only: nothing is approved)\n  ${fills} of ${waiting} waiting "fight added" row(s) fill a gap in both fighters' official records.\n`);
  for (const g of rep) {
    print(`${g.field}  (${g.source})\n  ${g.fills} of ${g.waiting} would be approved by "Approve the ${g.fills} that fill a gap"`);
    for (const s of g.samples) print(`   #${s.id} ${s.label}\n        ${s.why}`);
    if (o.whyNot && g.left.length) {
      print(`  left out, ${g.waiting - g.fills}:`);
      for (const l of g.left) {
        print(`   ${l.count}  ${l.reason}${l.fighters ? ` (${l.fighters.distinct} different fighter${l.fighters.distinct === 1 ? "" : "s"}${l.fighters.repeated.length ? `; more than one row: ${l.fighters.repeated.map((f) => `${f.name} ${f.rows}`).join(", ")}` : ""})` : ""}`);
        for (const s of l.samples) print(`        #${s.id} ${s.label}${s.fighter ? `\n            ${s.fighter}` : ""}`);
      }
    }
    print("");
  }
  if (disputed.length) print(`The disputed groups (${disputed.map((g) => `${g.field} ${g.waiting}`).join(", ")}) are decided one by one on /review/updates, never by this button.`);
  if (!o.whyNot && rep.some((g) => g.left.length)) print("Why the others are left out: npm run updates:gap -- --why-not");
  print("The check is the result against each fighter's official totals; the round and method are not checked. The button is on /review/updates.");
}

/** Round 278 (option 2): the waiting fights the report leaves out because a fighter has no usable total (none, or a total of nothing, or not held). */
export const NO_TOTAL_REASONS = ["a fighter has no official total", "a fighter has an official total of nothing", "a fighter not held"];
export const noTotalIds = (rep: GapGroupReport[]): number[] => rep.flatMap((g) => g.left.filter((l) => NO_TOTAL_REASONS.includes(l.reason)).flatMap((l) => l.ids));


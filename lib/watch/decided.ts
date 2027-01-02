import { femaleId, loadFighterCorrections, type FighterCorrection } from "../fighter-merge";
import { loadFightCorrections, type FightCorrection } from "../fight-corrections";
import type { ChangeSet, FieldChange } from "./vendor-gate";

/**
 * Round 355: what a committed correction (data/corrections/*.json) has already decided. The vendor sends its own value again with every update; the corrections are put
 * back after each load (lib/ingest.ts), so asking an administrator about it is asking whether to undo a decision, which the next load would do over again anyway.
 * Rehearsing the vendor's return, 1,700 of 4,700 held changes were of this kind, among them every woman the corrections had set right ("female" -> "male").
 *
 * Only the value the correction was made against is decided. A value it has never seen (the vendor moved the card to a third date) is still a question.
 */
export interface Decided { field(c: FieldChange): boolean; result(boutExt: string): boolean }

const year = (s: unknown) => String(s ?? "").slice(0, 4);

export function decidedBy(fighters: FighterCorrection[] = loadFighterCorrections(), fights: FightCorrection[] = loadFightCorrections()): Decided {
  const rules = new Map<string, (c: FieldChange) => boolean>(); // "table|ext|column"
  const any = () => true;
  const put = (table: string, ext: string, columns: string[], test: (c: FieldChange) => boolean) => { for (const c of columns) rules.set(`${table}|${ext}|${c}`, test); };
  for (const c of fighters) {
    for (const line of c.female ?? []) put("boxers", femaleId(line), ["sex"], (x) => x.old === "female");
    if (c.rename) put("boxers", c.rename, ["name"], (x) => x.old === c.to);
    if (c.born) put("boxers", c.born, ["birth_year"], (x) => year(x.old) === year(c.to));
    if (c.debut) put("boxers", c.debut, ["turned_pro", "debut_date"], (x) => year(x.old) === year(c.to));
    if (c.country) put("boxers", c.country, ["country"], (x) => x.old === c.to && (c.instead === undefined || x.new === c.instead));
    if (c.clear) put("boxers", c.clear, c.fields ?? [], (x) => x.kind === "fill");
  }
  const results = new Set<string>();
  for (const c of fights) {
    if (c.result) results.add(c.result);
    if (c.notHeld) results.add(c.notHeld);
    if (c.cardDate) put("events", c.cardDate, ["date"], (x) => x.old === c.to && x.new === c.from);
    if (c.titles) {
      // the vendor's titles as the entry found them, in any order; a title it did not name then is news
      const was = new Set([...(c.held ?? []), ...(c.wasTitles ?? [])]);
      const known = (v: unknown): boolean => {
        if (v === null || v === undefined || v === "") return true;
        if (typeof v !== "string") return false;
        if (!v.startsWith("[")) return was.has(v);
        try { return (JSON.parse(v) as string[]).every((t) => was.has(t)); } catch { return false; }
      };
      put("bouts", c.titles, ["title", "more_titles"], (x) => known(x.new) && (was.size === 0 || x.column !== "title" || !!x.new));
      put("bouts", c.titles, ["title_org_id"], any); // follows its title: see dropDecided
    }
  }
  return { field: (c) => rules.get(`${c.table}|${c.ext}|${c.column}`)?.(c) ?? false, result: (ext) => results.has(ext) };
}

/** The change set without what the corrections decide, and that part alone (it is put back all the same, but nobody is asked). */
export function dropDecided(cs: ChangeSet, d: Decided = decidedBy()): { asked: ChangeSet; decided: ChangeSet; count: number } {
  const openTitle = new Set(cs.fields.filter((c) => c.table === "bouts" && (c.column === "title" || c.column === "more_titles") && !d.field(c)).map((c) => c.ext));
  const settled = (c: FieldChange) => d.field(c) && !(c.column === "title_org_id" && openTitle.has(c.ext));
  const results = cs.results.filter((r) => d.result(r.ext));
  // the career totals that rode with a decided result are still news of their own
  const loose = new Set(results.flatMap((r) => r.totals.map((t) => t.boxerExt)));
  const freed = cs.folded.filter((f) => loose.has(f.ext));
  const fields = cs.fields.filter(settled);
  return {
    asked: { ...cs, fields: [...cs.fields.filter((c) => !settled(c)), ...freed], folded: cs.folded.filter((f) => !loose.has(f.ext)), results: cs.results.filter((r) => !d.result(r.ext)) },
    decided: { ...cs, fields, folded: [], results, lists: [] },
    count: fields.length + results.length,
  };
}

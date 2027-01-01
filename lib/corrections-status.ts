import type { DatabaseSync } from "node:sqlite";
import { cardDateState, cardPlaceState, dateCheckedState, loadFightCorrections, movedCards, notHeldState, refereeState, resultState, scoresState, titlesState, type FightCorrection } from "./fight-corrections";
import { bornFields, femaleId, loadFighterCorrections, splitBouts, type FighterCorrection } from "./fighter-merge";

/**
 * Round 280 (the owner's option 5, 2026-12-27): whether each committed correction (data/corrections/fights.json and fighters.json) has taken effect in
 * a database. Reads only. "applied": the database shows it; "pending": it would change something (it runs after the next load or update, or with
 * `npm run fight-corrections`); "waiting": what it needs is not held (the copy or profile to keep); "nothing to do": neither side is held; "note": an
 * entry that only records a decision ("different"; round 302: "dateChecked" while the card holds the checked date).
 * Round 314: a card a later moveCard merged into another (the same night held twice) is no longer held, so its own date, place or checked-date entry
 * would read "nothing to do"; it reads "applied" (the date: when the card it went to holds the date the entry gives) or "note" instead.
 */
export type CorrectionState = "applied" | "pending" | "waiting" | "nothing to do" | "note";
export interface CorrectionStatus { file: "fights.json" | "fighters.json"; kind: string; label: string; state: CorrectionState; detail: string; decided: string }

export function correctionsStatus(db: DatabaseSync, o: { fights?: FightCorrection[]; fighters?: FighterCorrection[] } = {}): CorrectionStatus[] {
  const fights = o.fights ?? loadFightCorrections(), fighters = o.fighters ?? loadFighterCorrections();
  const bout = (ext: string) => db.prepare("SELECT id, red_id r, blue_id u FROM bouts WHERE external_id = ?").get(ext) as { id: number; r: number; u: number } | undefined;
  const card = (ext: string) => db.prepare("SELECT id FROM events WHERE external_id = ?").get(ext) as { id: number } | undefined;
  const boxer = (ext: string) => db.prepare("SELECT * FROM boxers WHERE external_id = ?").get(ext) as Record<string, unknown> | undefined;
  const out: CorrectionStatus[] = [];
  const movedTo = movedCards(fights);
  /** the card `ext` went to by a moveCard, when `ext` is gone and that card is held */
  const mergedInto = (ext: string) => { const to = movedTo.get(ext); if (!to || card(ext)) return undefined; return db.prepare("SELECT id, date FROM events WHERE external_id = ?").get(to) as { id: number; date: string } | undefined; };
  const push = (file: CorrectionStatus["file"], kind: string, label: string, state: CorrectionState, detail: string, decided: string) => out.push({ file, kind, label, state, detail, decided });
  for (const c of fights) {
    if (c.drop && c.keep) {
      const d = bout(c.drop), k = bout(c.keep), label = `drop ${c.drop}, keep ${c.keep}`;
      if (!d && k) push("fights.json", "drop", label, "applied", `the copy is gone; the kept one is /bouts/${k.id}`, c.decided);
      else if (d && k) push("fights.json", "drop", label, "pending", `both copies are held (/bouts/${d.id} goes, /bouts/${k.id} stays)`, c.decided);
      else if (d && !k) push("fights.json", "drop", label, "waiting", "the copy to keep is not held, so the other is never removed", c.decided);
      else push("fights.json", "drop", label, "nothing to do", "neither copy is held", c.decided);
    } else if (c.result !== undefined) {
      const st = resultState(db, c), label = `result of ${c.result}: ${c.winner === "draw" ? "draw" : `${c.winner} wins`}, ${c.method}`;
      push("fights.json", "result", label, st === "same" ? "applied" : st === "differs" ? "pending" : st === "no fighter" ? "waiting" : "nothing to do",
        st === "same" ? "the fight holds this result" : st === "differs" ? "the fight holds another result" : st === "no fighter" ? "the winner named is not in this fight" : "the fight is not held", c.decided);
    } else if (c.remove !== undefined) {
      const b = bout(c.remove);
      push("fights.json", "remove", `remove ${c.remove}`, b ? "pending" : "applied", b ? `still held (/bouts/${b.id})` : "the fight is not held", c.decided);
    } else if (c.notHeld !== undefined) {
      const st = notHeldState(db, c);
      push("fights.json", "notHeld", `${c.notHeld} never took place`, st === "same" ? "applied" : st === "differs" ? "pending" : st === "has result" ? "waiting" : "nothing to do",
        st === "same" ? "shown as cancelled" : st === "differs" ? "shown as a fight with no result" : st === "has result" ? "the fight has a result now: check it again" : "the fight is not held", c.decided);
    } else if (c.titles !== undefined) {
      const st = titlesState(db, c);
      push("fights.json", "titles", `titles of ${c.titles}: ${c.is!.join(", ") || "none"}`, st === "same" ? "applied" : st === "differs" ? "pending" : st === "other" ? "waiting" : "nothing to do",
        st === "same" ? "the fight holds these titles" : st === "differs" ? "the fight holds the wrong titles" : st === "other" ? "the fight holds other titles: left alone" : "the fight is not held", c.decided);
    } else if (c.scores !== undefined) {
      const st = scoresState(db, c);
      push("fights.json", "scores", `judges' scores of ${c.scores}: ${c.is!.join(", ") || "none"}`, st === "same" ? "applied" : st === "differs" ? "pending" : st === "other" ? "waiting" : "nothing to do",
        st === "same" ? "the fight shows these scores" : st === "differs" ? "the fight shows the supplier's scores, or none" : st === "other" ? "the supplier gives other scores now: left alone" : "the fight is not held", c.decided);
    } else if (c.referee !== undefined) {
      const st = refereeState(db, c);
      push("fights.json", "referee", `referee of ${c.referee}: ${c.is!.join(", ") || "none"}`, st === "same" ? "applied" : st === "differs" ? "pending" : st === "other" ? "waiting" : "nothing to do",
        st === "same" ? "the fight holds this referee" : st === "differs" ? "the fight holds the wrong referee, or none" : st === "other" ? "the fight holds another referee now: left alone" : "the fight is not held", c.decided);
    } else if (c.cardDate !== undefined && mergedInto(c.cardDate) && mergedInto(c.cardDate)!.date === c.to) {
      push("fights.json", "cardDate", `date of card ${c.cardDate}: ${c.from} to ${c.to}`, "applied", `the card was merged into /events/${mergedInto(c.cardDate)!.id}, which holds this date`, c.decided);
    } else if (c.dateChecked !== undefined && mergedInto(c.dateChecked)) {
      push("fights.json", "dateChecked", `date of card ${c.dateChecked} checked: ${c.date}`, "note", `the card was merged into /events/${mergedInto(c.dateChecked)!.id}`, c.decided);
    } else if (c.cardPlace !== undefined && mergedInto(c.cardPlace)) {
      push("fights.json", "cardPlace", `place of card ${c.cardPlace}`, "applied", `the card was merged into /events/${mergedInto(c.cardPlace)!.id}`, c.decided);
    } else if (c.cardDate !== undefined) {
      const st = cardDateState(db, c), label = `date of card ${c.cardDate}: ${c.from} to ${c.to}`;
      push("fights.json", "cardDate", label, st === "same" ? "applied" : st === "differs" ? "pending" : st === "other" ? "waiting" : "nothing to do",
        st === "same" ? "the card holds this date" : st === "differs" ? "the card holds the old date" : st === "other" ? "the card holds a third date: left alone" : "the card is not held", c.decided);
    } else if (c.dateChecked !== undefined) {
      // round 302: records a decision (the held date is right); it speaks while the card holds that date
      const st = dateCheckedState(db, c), label = `date of card ${c.dateChecked} checked: ${c.date}`;
      push("fights.json", "dateChecked", label, st === "same" ? "note" : st === "other" ? "waiting" : "nothing to do",
        st === "same" ? "the card holds the checked date" : st === "other" ? "the card holds another date now: check it again" : "the card is not held", c.decided);
    } else if (c.cardPlace !== undefined) {
      const st = cardPlaceState(db, c), label = `place of card ${c.cardPlace}: ${c.was?.city}, ${c.was?.country} to ${c.place?.venue ? `${c.place.venue}, ` : ""}${c.place?.city}, ${c.place?.country}`;
      push("fights.json", "cardPlace", label, st === "same" ? "applied" : st === "differs" ? "pending" : st === "other" ? "waiting" : "nothing to do",
        st === "same" ? "the card holds this place" : st === "differs" ? "the card holds the old place" : st === "other" ? "the card holds a third place: left alone" : "the card is not held", c.decided);
    } else if (c.moveCard) {
      const f = card(c.moveCard.from), t = card(c.moveCard.to), label = `move card ${c.moveCard.from} to ${c.moveCard.to}`;
      push("fights.json", "moveCard", label, !f && t ? "applied" : f && t ? "pending" : f ? "waiting" : "nothing to do",
        !f && t ? "the card is gone, its fights on the other" : f && t ? "both cards are held" : f ? "the card to move to is not held" : "neither card is held", c.decided);
    }
  }
  for (const c of fighters) {
    if (c.merge && c.into) {
      const m = boxer(c.merge), i = boxer(c.into), label = `merge ${c.merge} into ${c.into}`;
      push("fighters.json", "merge", label, !m && i ? "applied" : m && i ? "pending" : m ? "waiting" : "nothing to do",
        !m && i ? `one profile: ${String(i.name)}` : m && i ? `both profiles are held (${String(m.name)})` : m ? "the profile to keep is not held" : "neither profile is held", c.decided);
    } else if (c.different) {
      push("fighters.json", "different", `${c.different[0]} and ${c.different[1]} are two people`, "note", "a decision only: the duplicate check stops listing them", c.decided);
    } else if (c.unlink) {
      const b = boxer(c.unlink);
      push("fighters.json", "unlink", `unlink ${c.wikidata} from ${c.unlink}`, !b ? "nothing to do" : b.wikidata_id === c.wikidata ? "pending" : "applied", !b ? "the profile is not held" : b.wikidata_id === c.wikidata ? "the link is still there" : "the link is gone", c.decided);
    } else if (c.clear) {
      const b = boxer(c.clear), left = b ? (c.fields ?? []).filter((f) => b[f] !== null && b[f] !== undefined) : [];
      push("fighters.json", "clear", `clear ${(c.fields ?? []).join(", ")} on ${c.clear}`, !b ? "nothing to do" : left.length ? "pending" : "applied", !b ? "the profile is not held" : left.length ? `still set: ${left.join(", ")}` : "emptied", c.decided);
    } else if (c.country) {
      const b = boxer(c.country);
      const state: CorrectionState = !b ? "nothing to do" : b.country === c.to ? "applied" : "pending";
      push("fighters.json", "country", `${c.country}: ${c.to}`, state, !b ? "the profile is not held" : `held as ${String(b.country ?? "no country")}`, c.decided);
    } else if (c.female) {
      const held = c.female.map((x) => boxer(femaleId(x))).filter((b) => !!b), left = held.filter((b) => b!.sex !== "female").length;
      push("fighters.json", "female", `${c.female.length} fighters are women`, !held.length ? "nothing to do" : left ? "pending" : "applied", `${held.length} held, ${left} still male`, c.decided);
    } else if (c.sexUnclear) {
      push("fighters.json", "sexUnclear", `${c.sexUnclear.length} fighters whose sex is unclear`, "note", "a decision only: the rule for women leaves them and their opponents alone", c.decided);
    } else if (c.born) {
      const b = boxer(c.born), n = b ? bornFields(c.to!, b.birth_date as string | null) : null;
      push("fighters.json", "born", `${c.born}: born ${c.to}`, !b ? "nothing to do" : b.birth_date === n!.date && b.birth_year === n!.year ? "applied" : "pending",
        !b ? "the profile is not held" : `held as ${String(b.birth_date ?? "no date")}, year ${String(b.birth_year ?? "not known")}`, c.decided);
    } else if (c.debut) {
      const b = boxer(c.debut), n = b ? bornFields(c.to!, b.debut_date as string | null) : null;
      push("fighters.json", "debut", `${c.debut}: first fight ${c.to}`, !b ? "nothing to do" : b.debut_date === n!.date && b.turned_pro === n!.year ? "applied" : "pending",
        !b ? "the profile is not held" : `held as ${String(b.debut_date ?? "no date")}, year ${String(b.turned_pro ?? "not known")}`, c.decided);
    } else if (c.rename) {
      const b = boxer(c.rename);
      push("fighters.json", "rename", `${c.rename}: ${c.to}`, !b ? "nothing to do" : b.name === c.to ? "applied" : "pending", !b ? "the profile is not held" : `named ${String(b.name)}`, c.decided);
    } else if (c.checked) {
      push("fighters.json", "checked", `${c.checked}: Wikipedia fights ${c.from}-${c.until} checked`, "note", "a decision only: wiki:wrong-era stops listing them", c.decided);
    } else if (c.split) {
      const b = boxer(c.split), n = c.splitInto ? boxer(c.splitInto) : c.newId ? boxer(c.newId) : undefined;
      if (c.splitInto && !n) { push("fighters.json", "split", `split ${c.bouts?.length ?? 0} fight(s) off ${c.split} into ${c.splitInto}`, "waiting", "the profile to move to is not held", c.decided); continue; }
      const still = b ? splitBouts(db, b.id as number, c.bouts ?? []).map(bout).filter((x): x is NonNullable<typeof x> => !!x && (x.r === b.id || x.u === b.id)) : [];
      push("fighters.json", "split", `split ${c.bouts?.length ?? 0} fight(s) off ${c.split} ${c.splitInto ? `into ${c.splitInto}` : `to ${c.newId}`}`, !b ? "waiting" : still.length ? "pending" : n ? "applied" : "nothing to do",
        !b ? "the profile is not held" : still.length ? `${still.length} still on the first profile` : n ? `on ${String(n.name)} (${c.splitInto ?? c.newId})` : "none of the fights is held", c.decided);
    }
  }
  return out;
}

export function printCorrectionsStatus(list: CorrectionStatus[], print: (s: string) => void = console.log, o: { all?: boolean } = {}) {
  const count = (s: CorrectionState) => list.filter((x) => x.state === s).length;
  print(`${list.length} committed correction(s): ${count("applied")} applied, ${count("pending")} pending, ${count("waiting")} waiting, ${count("nothing to do")} with nothing to do, ${count("note")} note(s).`);
  const shown = o.all ? list : list.filter((x) => x.state === "pending" || x.state === "waiting");
  if (!shown.length) { print(o.all ? "" : "Nothing pending or waiting. (--all lists every one)"); return; }
  print("");
  for (const x of shown) print(`  ${x.state.padEnd(13)} ${x.file}  ${x.label}: ${x.detail}  (${x.decided})`);
  if (count("pending")) print("\nA pending entry runs after the next load or update, or now with npm run fight-corrections.");
}

import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { boxField, boxNamesOthers } from "./fight-infobox";
import { cacheFile } from "./rtd-check";

/**
 * Round 258 (the owner's option 2): corrections already made from a fight article's summary box ("result: …" quoted, rounds 254-256) that may have read
 * another fight's box. An undercard fight with no article of its own had its title redirected to the main event's, so its box was read as this fight's
 * (Tucker v Douglas: "Tyson wins via 6th-round TKO"). A correction is listed when the quoted result names a winner who is neither fighter, or the cited
 * article, as cached, has a box naming two other fighters. Nothing is changed: an administrator looks and corrects the fight again from its page.
 */
export interface RecheckRow { id: number; boutId: number; date: string; red: string; blue: string; field: string; value: string; quote: string; article: string; url: string; why: string }

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").toLowerCase();
const surname = (name: string) => name.trim().split(/\s+/).filter((w) => !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(w)).pop() ?? name;

/** The winner a result line names before "wins", "defeats" …, when it is neither fighter; else null. */
export function otherWinner(line: string, red: string, blue: string): string | null {
  const m = /^(.*?)\b(?:wins?|won|defeats?|defeated|beats?|retains?|retained)\b/i.exec(line.replace(/^result:\s*/i, ""));
  if (!m) return null;
  const who = m[1].replace(/[^\p{L}\s.'’-]/gu, " ").trim();
  if (!who || !/\p{Lu}/u.test(who)) return null;
  const w = fold(who);
  return w.includes(fold(surname(red))) || w.includes(fold(surname(blue))) ? null : who;
}

export function boxCorrectionsToRecheck(main: DatabaseSync, acc: DatabaseSync, cacheDir: string): RecheckRow[] {
  const rows = acc.prepare(`SELECT id, target_ext ext, field, proposed_value value, quote, source_url url FROM reports
    WHERE status = 'accepted' AND state IN ('active', 'vendor_changed') AND target_type = 'bout' AND quote LIKE 'result:%' ORDER BY id`).all() as { id: number; ext: string; field: string; value: string; quote: string; url: string | null }[];
  const bout = main.prepare(`SELECT b.id, e.date, r.name red, u.name blue FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id WHERE b.external_id = ?`);
  const out: RecheckRow[] = [];
  for (const r of rows) {
    const b = bout.get(r.ext) as { id: number; date: string; red: string; blue: string } | undefined;
    if (!b) continue;
    const article = r.url && /wikipedia\.org\/wiki\//.test(r.url) ? decodeURIComponent(r.url.split("/wiki/")[1] ?? "").replace(/_/g, " ") : "";
    let why = "";
    const other = otherWinner(r.quote, b.red, b.blue);
    if (other) why = `the quoted result names ${other}, neither fighter`;
    if (!why && article) {
      try {
        const w = (JSON.parse(fs.readFileSync(cacheFile(cacheDir, article), "utf8")) as { wikitext: string }).wikitext;
        if (boxNamesOthers(w, b.red, b.blue)) why = `the article's box is ${boxField(w, "fighter1")} v ${boxField(w, "fighter2")}`;
      } catch { /* not cached: the quote alone decides */ }
    }
    if (why) out.push({ id: r.id, boutId: b.id, date: b.date, red: b.red, blue: b.blue, field: r.field, value: r.value, quote: r.quote, article, url: r.url ?? "", why });
  }
  return out;
}

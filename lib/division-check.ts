import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { farDivisionFights, freshDivisionRefs } from "./division-far";
import { aboutThisFight, cacheFile, fightArticleFiles } from "./rtd-check";
import { boxDivision } from "./watch/fight-articles";
import { noteDivision } from "./watch/fights";
import { parseRecordTable } from "./watch/results";

/**
 * Round 269 (the owner's option 1): fights the site holds in a division far from both fighters' own. The vendor sends some lighter fights as Light
 * Heavyweight in its own data (`division.name`, 175 lb): Mayweather v Castillo I (2002), Crawford v Burns (2014) and some hundreds between two lighter
 * fighters. A fight is listed when both fighters' other fights within three years are mostly in one division (at least two each), those two divisions are
 * the same or neighbours, and the fight's held division is two or more away from both. The likely division is theirs (the heavier of two neighbours, as
 * for the vendor's catchweight fights).
 *
 * A row can be ticked only with a source outside the site: the fight's own Wikipedia article (its box's titles line, or both weights in one division's
 * band) or a fighter's record-table row for that night whose notes name the title's division. A row whose source gives the held division is dropped
 * (the site is right); one with no source is shown with the fight's form, for a source to be found.
 */
export interface DivisionFinding {
  boutId: number; date: string; red: string; blue: string; held: string;
  /** the fighters' own divisions around that date */
  usual: [string, string];
  /** the likely division, from the fighters' own */
  likely: string;
  /** a source outside the site for the division, when one is found */
  source?: { division: string; url: string; quote: string; from: string };
  /** round 270 (option 3): marked by the last load (it came in far from both fighters' divisions) */
  fresh?: boolean;
}
export interface DivisionReport { at?: string; checked: number; listed: DivisionFinding[]; backed: number }

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const surname = (n: string) => n.replace(/\s+(?:jr\.?|sr\.?|ii|iii|iv)$/i, "").trim().split(/\s+/).pop() ?? n;
export { usualDivision, farDivision } from "./division-far";

export function checkDivisions(main: DatabaseSync, cacheDir: string): DivisionReport {
  const out: DivisionReport = { checked: 0, listed: [], backed: 0 };
  const far = farDivisionFights(main);
  out.checked = far.checked;
  const fresh = freshDivisionRefs(main);
  const read = (file: string): string | null => { try { return (JSON.parse(fs.readFileSync(file, "utf8")) as { wikitext: string }).wikitext; } catch { return null; } };
  for (const r of far.fights) {
    const { likely, usual: [a, b] } = r;
    let source: DivisionFinding["source"];
    // the fight's own article: its box's titles line, or both weights in one band
    for (const { file, article } of fightArticleFiles(cacheDir, r.red, r.blue)) {
      const w = read(file);
      if (!w || !aboutThisFight(w, r.date, r.red, r.blue)) continue;
      const d = boxDivision(w);
      if (d) { source = { division: d.division, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(article)}`, quote: boxQuote(w, d.from), from: d.from }; break; }
    }
    // a fighter's record-table row for that night naming the title's division
    for (const [t, opp] of [[r.rt, r.blue], [r.ut, r.red]] as const) {
      if (source || !t) continue;
      const w = read(cacheFile(cacheDir, t));
      if (!w) continue;
      for (const row of parseRecordTable(w)) {
        if (row.date !== r.date || !fold(row.opponent).includes(fold(surname(opp)))) continue;
        const d = noteDivision(row);
        if (d && d !== "none") { source = { division: d, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(t.replace(/ /g, "_"))}`, quote: row.quote.slice(0, 300), from: "a fighter's record table (the notes)" }; break; }
      }
    }
    if (source?.division === r.wc) { out.backed++; continue; } // a source outside the site gives the held division: the site is right
    out.listed.push({ boutId: r.id, date: r.date, red: r.red, blue: r.blue, held: r.wc, usual: [a, b], likely, ...(source ? { source } : {}), ...(r.ext && fresh.has(r.ext) ? { fresh: true } : {}) });
  }
  out.listed.sort((x, y) => Number(!!y.fresh) - Number(!!x.fresh) || Number(!!y.source) - Number(!!x.source) || y.date.localeCompare(x.date));
  return out;
}

/** The box's line the division was read from, as a quote. */
function boxQuote(w: string, from: string): string {
  const keys = /titles/.test(from) ? ["titles"] : ["weight1", "weight2"];
  return keys.map((k) => new RegExp(`\\n\\s*\\|\\s*${k}\\s*=\\s*([^\\n]*)`, "i").exec(w)?.[1] ?? "").map((v) => v.replace(/<ref[^>]*\/>|<ref[^>]*>[\s\S]*?<\/ref>/gi, "").replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1").replace(/\{\{[^}]*\}\}|'{2,}/g, "").trim())
    .filter(Boolean).map((v, i) => `${keys[i]} = ${v}`).join("; ").slice(0, 300);
}

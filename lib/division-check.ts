import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { DIVISIONS } from "./divisions";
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
}
export interface DivisionReport { at?: string; checked: number; listed: DivisionFinding[]; backed: number }

const idx = new Map(DIVISIONS.map((d, i) => [d.name, i]));
const yearsApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / (365.25 * 86_400_000);
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const surname = (n: string) => n.replace(/\s+(?:jr\.?|sr\.?|ii|iii|iv)$/i, "").trim().split(/\s+/).pop() ?? n;

/** The division most of a fighter's other fights within three years are in (at least two), or null. */
export function usualDivision(fights: { id: number; date: string; wc: string | null }[], except: number, date: string): string | null {
  const n = new Map<string, number>();
  for (const f of fights) if (f.id !== except && f.wc && idx.has(f.wc) && yearsApart(f.date, date) <= 3) n.set(f.wc, (n.get(f.wc) ?? 0) + 1);
  const [best, second] = [...n.entries()].sort((a, b) => b[1] - a[1]);
  if (!best || best[1] < 2 || (second && second[1] === best[1])) return null;
  return best[0];
}

/**
 * Whether a held division is far from both fighters' own, and the likely one; null when it is not listed. `stored` are the divisions the site keeps on
 * each fighter's profile: the held division must be far from those too, because a fighter whose wrongly labelled fights outnumber the right ones would
 * otherwise have the one right fight listed (Justin Pauldo, a lightweight, with three "Light Heavyweight" fights). The likely division is not held to the
 * profile's: a profile keeps the latest division (Mayweather and Castillo are both kept at Welterweight; their 2002 fight was at Lightweight).
 */
export function farDivision(held: string, a: string | null, b: string | null, stored: [string | null, string | null] = [null, null]): string | null {
  const h = idx.get(held), i = a ? idx.get(a) : undefined, j = b ? idx.get(b) : undefined;
  if (h === undefined || i === undefined || j === undefined || Math.abs(i - j) > 1) return null;
  if (Math.abs(h - i) < 2 || Math.abs(h - j) < 2) return null;
  const s = stored.map((x) => (x ? idx.get(x) : undefined)).filter((x): x is number => x !== undefined);
  if (s.some((x) => Math.abs(h - x) < 2)) return null;
  return DIVISIONS[Math.max(i, j)]!.name;
}

export function checkDivisions(main: DatabaseSync, cacheDir: string): DivisionReport {
  const rows = main.prepare(`SELECT b.id, e.date, b.red_id, b.blue_id, r.name red, u.name blue, r.wikipedia_title rt, u.wikipedia_title ut, b.weight_class wc, r.weight_class rw, u.weight_class uw
    FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id
    WHERE COALESCE(b.status, '') <> 'cancelled'`).all() as { id: number; date: string; red_id: number; blue_id: number; red: string; blue: string; rt: string | null; ut: string | null; wc: string | null; rw: string | null; uw: string | null }[];
  const by = new Map<number, { id: number; date: string; wc: string | null }[]>();
  for (const r of rows) for (const x of [r.red_id, r.blue_id]) { const l = by.get(x) ?? []; l.push({ id: r.id, date: r.date, wc: r.wc }); by.set(x, l); }
  const out: DivisionReport = { checked: 0, listed: [], backed: 0 };
  const read = (file: string): string | null => { try { return (JSON.parse(fs.readFileSync(file, "utf8")) as { wikitext: string }).wikitext; } catch { return null; } };
  for (const r of rows) {
    if (!r.wc || !idx.has(r.wc)) continue;
    out.checked++;
    const a = usualDivision(by.get(r.red_id) ?? [], r.id, r.date), b = usualDivision(by.get(r.blue_id) ?? [], r.id, r.date);
    const likely = farDivision(r.wc, a, b, [r.rw, r.uw]);
    if (!likely) continue;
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
    out.listed.push({ boutId: r.id, date: r.date, red: r.red, blue: r.blue, held: r.wc, usual: [a!, b!], likely, ...(source ? { source } : {}) });
  }
  out.listed.sort((x, y) => Number(!!y.source) - Number(!!x.source) || y.date.localeCompare(x.date));
  return out;
}

/** The box's line the division was read from, as a quote. */
function boxQuote(w: string, from: string): string {
  const keys = /titles/.test(from) ? ["titles"] : ["weight1", "weight2"];
  return keys.map((k) => new RegExp(`\\n\\s*\\|\\s*${k}\\s*=\\s*([^\\n]*)`, "i").exec(w)?.[1] ?? "").map((v) => v.replace(/<ref[^>]*\/>|<ref[^>]*>[\s\S]*?<\/ref>/gi, "").replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1").replace(/\{\{[^}]*\}\}|'{2,}/g, "").trim())
    .filter(Boolean).map((v, i) => `${keys[i]} = ${v}`).join("; ").slice(0, 300);
}

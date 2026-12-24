import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { cacheFile, fightTitles, sentencesOf, type Origin } from "./rtd-check";

/**
 * Round 253 (the owner's option 4): KO or TKO, as the articles' words tell it. A fighter "counted out" (or who "failed to beat the count") lost by KO; one
 * the referee or the doctor stopped, or who lost by a "technical knockout", by TKO. Read from the page cache only (the fighters' articles and the fights'
 * own articles, as the retirement check), and only where the words sit next to the opponent's name in a sentence of that year: a sentence naming several
 * fights is read for the one nearest the name. It changes nothing: what differs is listed on the Retirement rounds tab with a link to correct the fight.
 */

const KO = /\b(?:(?:was|were|is|got) counted out|counted (?:him|her) out|out for the (?:full )?count|(?:failed|unable|could not|couldn't|did not|didn't) (?:to )?beat the (?:ten[- ])?count|ten[- ]count)\b/gi;
const TKO = /\b(?:referee (?:stopped|halted|waved off|waved it off|called off|called a halt to|ended|stepped in)|stopped by the referee|waved off by the referee|technical knockout|TKO(?:'d|ed)?|(?:ringside )?(?:doctor|physician) (?:stopped|ended|called off)|stopped on cuts)\b/gi;
/** how near (in characters) the words must be to the opponent's name */
export const NEAR = 70;

/** KO or TKO from a sentence, read at the opponent's name: the nearest of the words within NEAR characters; null when none is, or both kinds are as near. */
export function stoppageNear(raw: string, name: string): { method: "KO" | "TKO"; phrase: string } | null {
  // records in brackets ("(44–4 with 31 Win by TKO)") and picture captions left in the text ("thumb|right|…") say nothing about this fight
  const sentence = raw.split(/\b(?:thumb|right|left|upright)\|/)[0].replace(/\([^()]*\)/g, " ");
  const at: number[] = [];
  for (let i = sentence.indexOf(name); i > -1; i = sentence.indexOf(name, i + 1)) at.push(i);
  if (!at.length) return null;
  const hits: { method: "KO" | "TKO"; d: number; phrase: string }[] = [];
  for (const [re, method] of [[KO, "KO"], [TKO, "TKO"]] as const) {
    re.lastIndex = 0;
    for (let m = re.exec(sentence); m; m = re.exec(sentence)) {
      const d = Math.min(...at.map((i) => (m!.index >= i + name.length ? m!.index - (i + name.length) : i >= m!.index + m![0].length ? i - (m!.index + m![0].length) : 0)));
      // "a first-round TKO over Dwayne Jones": words followed by "over / of / against" and a name belong to that name, unless it is ours
      const after = sentence.slice(m.index + m[0].length);
      const owner = /^\s*(?:win\s+|victory\s+)?(?:over|of|against|versus|vs\.?)\s+((?:[A-Z][\w'’.-]*\s?){1,3})/.exec(after)?.[1];
      if (owner && !owner.includes(name)) continue;
      if (d <= NEAR) hits.push({ method, d, phrase: m[0] });
    }
  }
  if (!hits.length) return null;
  hits.sort((a, b) => a.d - b.d);
  const best = hits[0];
  return hits.some((h) => h.method !== best.method && h.d - best.d < 15) ? null : { method: best.method, phrase: best.phrase };
}

export interface StopFinding { boutId: number; date: string; red: string; blue: string; held: "KO" | "TKO"; says: "KO" | "TKO"; sentence: string; article: string; url: string; origin: Origin }
export interface StopReport { at?: string; checked: number; withText: number; agree: number; differ: StopFinding[]; agreed: StopFinding[]; bySource: Record<Origin, number> }

const surname = (name: string) => name.trim().split(/\s+/).filter((w) => !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(w)).pop() ?? name;
const NTH = `(SELECT COUNT(*) FROM bouts p JOIN events pe ON pe.id = p.event_id WHERE ((p.red_id = b.red_id AND p.blue_id = b.blue_id) OR (p.red_id = b.blue_id AND p.blue_id = b.red_id)) AND COALESCE(p.status, '') <> 'cancelled' AND (pe.date < e.date OR (pe.date = e.date AND p.id <= b.id)))`;

export function checkStoppages(main: DatabaseSync, cacheDir: string): StopReport {
  const bouts = main.prepare(`SELECT b.id, e.date, r.name red, u.name blue, b.method held, r.wikipedia_title rt, u.wikipedia_title ut, ${NTH} nth
    FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id
    WHERE b.method IN ('KO', 'TKO') ORDER BY e.date`).all() as { id: number; date: string; red: string; blue: string; held: "KO" | "TKO"; rt: string | null; ut: string | null; nth: number }[];
  const pages = new Map<string, { sentences: string[]; text: string } | null>();
  const read = (file: string) => {
    if (!pages.has(file)) { try { const w = (JSON.parse(fs.readFileSync(file, "utf8")) as { wikitext: string }).wikitext; pages.set(file, { sentences: sentencesOf(w), text: w }); } catch { pages.set(file, null); } }
    return pages.get(file)!;
  };
  const out: StopReport = { checked: 0, withText: 0, agree: 0, differ: [], agreed: [], bySource: { fighter: 0, fight: 0, list: 0 } };
  for (const b of bouts) {
    const year = b.date.slice(0, 4);
    const sources: { title: string; opp: string; origin: Origin; any: boolean }[] = [];
    if (b.rt) sources.push({ title: b.rt, opp: surname(b.blue), origin: "fighter", any: false });
    if (b.ut) sources.push({ title: b.ut, opp: surname(b.red), origin: "fighter", any: false });
    for (const t of fightTitles(b.red, b.blue, b.nth)) if (fs.existsSync(cacheFile(cacheDir, t))) sources.push({ title: t, opp: surname(b.blue), origin: "fight", any: true });
    if (!sources.length) continue;
    out.checked++;
    let found: { says: "KO" | "TKO"; sentence: string; article: string; origin: Origin } | null = null;
    for (const src of sources) {
      const page = read(cacheFile(cacheDir, src.title));
      if (!page || (src.any && !page.text.includes(year))) continue;
      for (const s of page.sentences) {
        // a fighter's article tells many fights: the sentence must give the year; the fight's own article is about this fight
        if (!src.any && !s.includes(year)) continue;
        const names = src.any ? [surname(b.red), surname(b.blue)] : [src.opp];
        const r = names.map((n) => stoppageNear(s, n)).find(Boolean);
        if (r) { found = { says: r.method, sentence: s, article: src.title.replace(/ /g, "_"), origin: src.origin }; break; }
      }
      if (found) break;
    }
    if (!found) continue;
    out.withText++; out.bySource[found.origin]++;
    const f: StopFinding = { boutId: b.id, date: b.date, red: b.red, blue: b.blue, held: b.held, says: found.says, sentence: found.sentence.slice(0, 400), article: found.article, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(found.article)}`, origin: found.origin };
    if (found.says === b.held) { out.agree++; out.agreed.push(f); } else out.differ.push(f);
  }
  return out;
}

export const stoppagePath = (accounts: string) => path.join(path.dirname(accounts), "stoppage-check.json");
export function loadStopReport(file: string): StopReport | null {
  try { const r = JSON.parse(fs.readFileSync(file, "utf8")) as StopReport; return r && Array.isArray(r.differ) ? r : null; } catch { return null; }
}

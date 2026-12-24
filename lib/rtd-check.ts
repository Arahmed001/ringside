import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { boxResult } from "./fight-infobox";
import { plain } from "./importers/wikipedia-champions";

/**
 * Round 250 (option 5): corner retirements (RTD) whose round may be counted the other way. A fighter who does not come out for a round has retired after the
 * round before it: the site records the round just finished (the rule chosen for the disputed fights on 24 December; Grant v Hearns is RTD 2). Some sources
 * count the round not answered instead, so an RTD can sit one round too high. This reads the fighters' Wikipedia articles from the page cache (no network),
 * finds the sentences about each retirement, works out the round just finished from what they say, and lists the fights where that differs from the round
 * held. It changes nothing: the list is for an administrator to look at, and correct a fight from its page where the source is good.
 */

const WORDS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth",
  "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth"];
/** "third", "3rd", "3" → 3; "eight" (a common slip for "eighth") too; null when not a round number. */
export function ordinal(w: string): number | null {
  const s = w.toLowerCase().replace(/-/g, "");
  const i = WORDS.indexOf(s);
  if (i > -1) return i + 1;
  const n = /^(\d{1,2})(?:st|nd|rd|th)?$/.exec(s);
  if (n) return Number(n[1]);
  const plainNum = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"].indexOf(s);
  return plainNum > -1 ? plainNum + 1 : null;
}

const ORD = "(\\d{1,2}(?:st|nd|rd|th)?|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth)";
/** Each pattern gives the round named and how it maps to the round just finished (0: that round; -1: the round before it). */
const PATTERNS: [RegExp, 0 | -1][] = [
  [new RegExp(`(?:failed|unable|refused|did not|didn't|could not|couldn't)\\s+(?:to\\s+)?(?:answer|respond to|come out (?:for|at))\\s+(?:the\\s+)?bell\\s+(?:for|to start|to begin|of)\\s+(?:the\\s+)?(?:round\\s+)?${ORD}(?:\\s+round)?`, "i"), -1],
  [new RegExp(`(?:did not|didn't|failed to|could not|couldn't|refused to|would not|wouldn't)\\s+(?:come|get)\\s+(?:out|up)\\s+(?:of (?:his|her) (?:stool|corner)\\s+)?(?:for|to start|to begin)\\s+(?:the\\s+)?(?:round\\s+)?${ORD}(?:\\s+round)?`, "i"), -1],
  // round 252: "before the start of 4th", "before the beginning of round 4" (Dempsey v Willard: the round named is never fought, so the one before it is the
  // round just finished); these come first, ahead of any other round the sentence names ("after the first round" earlier in Dempsey's sentence)
  [new RegExp(`(?:before|prior to)\\s+(?:the\\s+)?(?:start|beginning|opening bell)\\s+of\\s+(?:the\\s+)?(?:round\\s+)?${ORD}(?:\\s+round)?(?![\\w-])`, "i"), -1],
  [new RegExp(`(?:remained|stayed|sat)\\s+(?:on (?:his|her) stool|in (?:his|her) corner)\\s+(?:for|at the start of|at the bell for)\\s+(?:the\\s+)?(?:round\\s+)?${ORD}(?:\\s+round)?`, "i"), -1],
  [new RegExp(`between\\s+(?:the\\s+)?${ORD}\\s+and\\s+(?:the\\s+)?${ORD}\\s+rounds?`, "i"), 0],
  [new RegExp(`(?:retired|quit|stayed|remained|was pulled out|was retired|pulled (?:him|her) out)\\s+(?:(?:him|her)\\s+)?(?:on (?:his|her) stool\\s+|in (?:his|her) corner\\s+)?(?:after|at the end of|following|between)\\s+(?:the\\s+)?(?:round\\s+)?${ORD}(?:\\s+round)?`, "i"), 0],
  [new RegExp(`(?:at the end of|after)\\s+(?:the\\s+)?(?:round\\s+)?${ORD}(?:\\s+round)?[^.]{0,80}?(?:retire|stool|threw in the towel|stopped the fight|corner)`, "i"), 0],
  [/between rounds\s+(\d{1,2})\s+and\s+\d{1,2}/i, 0],
  [new RegExp(`(?:before|prior to)\\s+(?:the\\s+)?(?:round\\s+)?${ORD}(?:\\s+round)(?![\\w-])`, "i"), -1],
];
const RETIRE_WORD = /retire|stool|corner|towel|bell|come out|came out/i;

/** The round just finished as a sentence tells it, or null when it does not say. */
export function finishedRound(sentence: string): { round: number; phrase: string } | null {
  if (!RETIRE_WORD.test(sentence)) return null;
  for (const [re, shift] of PATTERNS) {
    const m = re.exec(sentence);
    if (!m) continue;
    const n = ordinal(m[1]);
    if (n === null) continue;
    const round = n + shift;
    if (round >= 1) return { round, phrase: m[0] };
  }
  return null;
}

/** An article's text as sentences (prose only: tables, templates and references dropped). */
/**
 * Round 254 (the owner's option 1): what is left of a template after the text ("* . before=Dodie Boy Peñalosa|. title=IBF Flyweight Champion|…", a
 * succession box) is cut off: a name in it is not part of the sentence (production read Choi v Peñalosa from a sentence about another fight).
 */
export const cutTemplate = (s: string) => s.replace(/\s*(?:[*.|]\s*)*\b[a-z_]{2,20}\s*=[\s\S]*$/, "").trim();

export function sentencesOf(wikitext: string): string[] {
  // headings and line ends end a sentence too ("== Professional career ==" is not part of the first sentence after it)
  const prose = wikitext.split("\n").filter((l) => !/^\s*[|!{]/.test(l) && !/^\s*\|\}/.test(l) && !/^\s*\}\}/.test(l)).map((l) => l.replace(/^\s*=+[^=]+=+\s*$/, "")).join(". ");
  return plain(prose).replace(/(\.\s*){2,}/g, ". ").split(/(?<=[.!?])\s+(?=[A-Z"“])/).map((s) => cutTemplate(s.trim())).filter((s) => s.length > 20 && s.length < 700);
}

/** Round 251 (the owner's option 4): where the words came from: a fighter's article, the fight's own article, or a title-history list. */
export type Origin = "fighter" | "fight" | "list" | "box"; // round 254: "box" = the fight article's summary box (its result line)
export interface RtdFinding { boutId: number; date: string; red: string; blue: string; winner: string | null; held: number; says: number; sentence: string; article: string; url: string; origin: Origin }
/** Round 252: `agreed` lists the fights whose words agree too (for the Retirement rounds tab); a report saved before round 252 has none. */
export interface RtdReport { at: string; checked: number; withText: number; agree: number; differ: RtdFinding[]; agreed?: RtdFinding[]; bySource: Record<Origin, number>; fetched?: { found: number; missing: number } }

const surname = (name: string) => name.trim().split(/\s+/).filter((w) => !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(w)).pop() ?? name;
export const cacheFile = (dir: string, title: string) => path.join(dir, `${title.replace(/ /g, "_").replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
/** The titles a fight's own article usually has ("Thomas Hearns vs. Uriah Grant"), either way round; a rematch adds " II", " III" ("Sugar Ray Leonard vs. Roberto Durán II"). */
export const fightTitles = (red: string, blue: string, nth = 1) => {
  const suffix = nth > 1 ? ` ${["II", "III", "IV", "V"][nth - 2] ?? nth}` : "";
  return [`${red} vs. ${blue}${suffix}`, `${blue} vs. ${red}${suffix}`];
};
/** Which meeting of the two this is (1 for their first), by date. */
const NTH = `(SELECT COUNT(*) FROM bouts p JOIN events pe ON pe.id = p.event_id WHERE ((p.red_id = b.red_id AND p.blue_id = b.blue_id) OR (p.red_id = b.blue_id AND p.blue_id = b.red_id)) AND COALESCE(p.status, '') <> 'cancelled' AND (pe.date < e.date OR (pe.date = e.date AND p.id <= b.id)))`;
/** Cached pages that are title-history lists ("List of WBC world champions"): their notes sometimes say how a title changed hands. */
const isList = (file: string) => /^List_of_.*(?:champions|title|lineal)/i.test(file);

/**
 * Every RTD with a round, against what the page cache holds: the fighters' articles (a sentence naming the opponent, with the year in it or just before),
 * from round 251 also the fight's own article (any sentence; the article must name the year) and the title-history lists (a sentence naming both fighters and
 * the year). The first that tells the round is taken, in that order. `npm run rtd:check -- --fetch` fills the cache with the fights' own articles first.
 */
export function checkRetirements(main: DatabaseSync, cacheDir: string, now = new Date()): RtdReport {
  const bouts = main.prepare(`SELECT b.id, e.date, r.name red, u.name blue, w.name winner, b.end_round held, r.wikipedia_title rt, u.wikipedia_title ut, ${NTH} nth
    FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id LEFT JOIN boxers w ON w.id = b.winner_id
    WHERE b.method = 'RTD' AND b.end_round IS NOT NULL ORDER BY e.date`).all() as { id: number; date: string; red: string; blue: string; winner: string | null; held: number; rt: string | null; ut: string | null; nth: number }[];
  const pages = new Map<string, { sentences: string[]; text: string } | null>();
  const read = (file: string) => {
    if (!pages.has(file)) { try { const w = (JSON.parse(fs.readFileSync(file, "utf8")) as { wikitext: string }).wikitext; pages.set(file, { sentences: sentencesOf(w), text: w }); } catch { pages.set(file, null); } }
    return pages.get(file)!;
  };
  let lists: string[] | null = null;
  const listFiles = () => (lists ??= (() => { try { return fs.readdirSync(cacheDir).filter((f) => f.endsWith(".json") && isList(f)).map((f) => path.join(cacheDir, f)); } catch { return []; } })());
  const out: RtdReport = { at: now.toISOString(), checked: bouts.length, withText: 0, agree: 0, differ: [], agreed: [], bySource: { fighter: 0, fight: 0, list: 0, box: 0 } };
  for (const b of bouts) {
    const year = b.date.slice(0, 4), rs = surname(b.red), bs = surname(b.blue);
    let found: { round: number; sentence: string; article: string; origin: Origin } | null = null;
    // round 254 (option 4): the fight article's summary box first, when it says the corner retired the fighter and the round
    for (const title of fightTitles(b.red, b.blue, b.nth)) {
      const page = read(cacheFile(cacheDir, title));
      if (!page || !page.text.includes(year)) continue;
      const box = boxResult(page.text, b.red, b.blue);
      if (box?.method === "RTD" && box.round) { found = { round: box.round, sentence: `result: ${box.line}`, article: title.replace(/ /g, "_"), origin: "box" }; break; }
    }
    if (!found) for (const [title, opponent] of [[b.rt, b.blue], [b.ut, b.red]] as const) {
      if (!title) continue;
      const page = read(cacheFile(cacheDir, title));
      if (!page) continue;
      const list = page.sentences, opp = surname(opponent);
      // a sentence naming the opponent, with the year in it or in the sentence before (articles name the year once and go on)
      for (const [i, s] of list.entries()) {
        if (!s.includes(opp) || !(s.includes(year) || (list[i - 1] ?? "").includes(year))) continue;
        const f = finishedRound(s);
        if (f) { found = { round: f.round, sentence: s, article: title, origin: "fighter" }; break; }
      }
      if (found) break;
    }
    if (!found) for (const title of fightTitles(b.red, b.blue, b.nth)) {
      const page = read(cacheFile(cacheDir, title));
      if (!page || !page.text.includes(year)) continue;
      for (const s of page.sentences) { if (!s.includes(rs) && !s.includes(bs)) continue; const f = finishedRound(s); if (f) { found = { round: f.round, sentence: s, article: title.replace(/ /g, "_"), origin: "fight" }; break; } }
      if (found) break;
    }
    if (!found) for (const file of listFiles()) {
      const page = read(file);
      if (!page) continue;
      for (const s of page.sentences) { if (!s.includes(rs) || !s.includes(bs) || !s.includes(year)) continue; const f = finishedRound(s); if (f) { found = { round: f.round, sentence: s, article: path.basename(file, ".json"), origin: "list" }; break; } }
      if (found) break;
    }
    if (!found) continue;
    out.withText++;
    out.bySource[found.origin]++;
    const f: RtdFinding = { boutId: b.id, date: b.date, red: b.red, blue: b.blue, winner: b.winner, held: b.held, says: found.round, sentence: found.sentence.slice(0, 400), article: found.article, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(found.article)}`, origin: found.origin };
    if (found.round === b.held) { out.agree++; out.agreed!.push(f); continue; }
    out.differ.push(f);
  }
  return out;
}

/** The RTD fights whose own article is not in the cache yet, as titles to try (both ways round), for `--fetch`. */
export function fightArticlesToFetch(main: DatabaseSync, cacheDir: string, missing: Set<string>): string[] {
  const rows = main.prepare(`SELECT r.name red, u.name blue, ${NTH} nth FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id WHERE b.method = 'RTD' AND b.end_round IS NOT NULL`).all() as { red: string; blue: string; nth: number }[];
  const out: string[] = [];
  for (const r of rows) {
    const titles = fightTitles(r.red, r.blue, r.nth);
    if (titles.some((t) => fs.existsSync(cacheFile(cacheDir, t)))) continue;
    out.push(...titles.filter((t) => !missing.has(t)));
  }
  return [...new Set(out)];
}

/** Round 252: where the last check is saved (beside the accounts database), and reading it back (null when no check has run, or the file is unreadable). */
export const rtdCheckPath = (accounts: string) => path.join(path.dirname(accounts), "rtd-check.json");
export function loadRtdReport(file: string): RtdReport | null {
  try { const r = JSON.parse(fs.readFileSync(file, "utf8")) as RtdReport; return r && Array.isArray(r.differ) ? r : null; } catch { return null; }
}

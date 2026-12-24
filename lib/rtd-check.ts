import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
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
  [new RegExp(`(?:before|prior to)\\s+the\\s+(?:start of the\\s+)?${ORD}\\s+round`, "i"), -1],
  [new RegExp(`(?:retired|quit|stayed|remained|was pulled out|was retired)\\s+(?:on (?:his|her) stool\\s+|in (?:his|her) corner\\s+)?(?:after|at the end of|following|between)\\s+(?:the\\s+)?(?:round\\s+)?${ORD}(?:\\s+round)?`, "i"), 0],
  [new RegExp(`(?:at the end of|after)\\s+(?:the\\s+)?(?:round\\s+)?${ORD}(?:\\s+round)?[^.]{0,80}?(?:retire|stool|threw in the towel|stopped the fight|corner)`, "i"), 0],
  [/between rounds\s+(\d{1,2})\s+and\s+\d{1,2}/i, 0],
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
export function sentencesOf(wikitext: string): string[] {
  // headings and line ends end a sentence too ("== Professional career ==" is not part of the first sentence after it)
  const prose = wikitext.split("\n").filter((l) => !/^\s*[|!{]/.test(l) && !/^\s*\|\}/.test(l) && !/^\s*\}\}/.test(l)).map((l) => l.replace(/^\s*=+[^=]+=+\s*$/, "")).join(". ");
  return plain(prose).replace(/(\.\s*){2,}/g, ". ").split(/(?<=[.!?])\s+(?=[A-Z"“])/).map((s) => s.trim()).filter((s) => s.length > 20 && s.length < 700);
}

export interface RtdFinding { boutId: number; date: string; red: string; blue: string; winner: string | null; held: number; says: number; sentence: string; article: string; url: string }
export interface RtdReport { at: string; checked: number; withText: number; agree: number; differ: RtdFinding[] }

const surname = (name: string) => name.trim().split(/\s+/).filter((w) => !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(w)).pop() ?? name;
const cacheFile = (dir: string, title: string) => path.join(dir, `${title.replace(/ /g, "_").replace(/[^A-Za-z0-9_-]/g, "_")}.json`);

/** Every RTD with a round, against the fighters' cached articles. */
export function checkRetirements(main: DatabaseSync, cacheDir: string, now = new Date()): RtdReport {
  const bouts = main.prepare(`SELECT b.id, e.date, r.name red, u.name blue, w.name winner, b.end_round held, r.wikipedia_title rt, u.wikipedia_title ut
    FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id LEFT JOIN boxers w ON w.id = b.winner_id
    WHERE b.method = 'RTD' AND b.end_round IS NOT NULL ORDER BY e.date`).all() as { id: number; date: string; red: string; blue: string; winner: string | null; held: number; rt: string | null; ut: string | null }[];
  const pages = new Map<string, string[] | null>();
  const sentences = (title: string) => {
    if (!pages.has(title)) { try { pages.set(title, sentencesOf((JSON.parse(fs.readFileSync(cacheFile(cacheDir, title), "utf8")) as { wikitext: string }).wikitext)); } catch { pages.set(title, null); } }
    return pages.get(title)!;
  };
  const out: RtdReport = { at: now.toISOString(), checked: bouts.length, withText: 0, agree: 0, differ: [] };
  for (const b of bouts) {
    const year = b.date.slice(0, 4);
    let found: { round: number; sentence: string; article: string } | null = null;
    for (const [title, opponent] of [[b.rt, b.blue], [b.ut, b.red]] as const) {
      if (!title) continue;
      const list = sentences(title);
      if (!list) continue;
      const opp = surname(opponent);
      // a sentence naming the opponent, with the year in it or in the sentence before (articles name the year once and go on)
      for (const [i, s] of list.entries()) {
        if (!s.includes(opp) || !(s.includes(year) || (list[i - 1] ?? "").includes(year))) continue;
        const f = finishedRound(s);
        if (f) { found = { round: f.round, sentence: s, article: title }; break; }
      }
      if (found) break;
    }
    if (!found) continue;
    out.withText++;
    if (found.round === b.held) { out.agree++; continue; }
    out.differ.push({ boutId: b.id, date: b.date, red: b.red, blue: b.blue, winner: b.winner, held: b.held, says: found.round, sentence: found.sentence.slice(0, 400), article: found.article, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(found.article.replace(/ /g, "_"))}` });
  }
  return out;
}

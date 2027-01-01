import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { boxDate, boxNamesOthers, boxResult, ringNamesOf } from "./fight-infobox";
import { heldScoresSql } from "./judges-scores";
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
  // round 267 (the owner's option 6): the corner stopping it between rounds, told the other way round ("McGirt stopped the fight following the sixth round")
  [new RegExp(`(?:stopped the (?:fight|bout|contest)|stopped it|pulled (?:him|her) out|threw in the towel|retired (?:him|her))\\s+(?:after|at the end of|following|between)\\s+(?:the\\s+)?(?:round\\s+)?${ORD}(?:\\s+round)?`, "i"), 0],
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

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MON = "(January|February|March|April|May|June|July|August|September|October|November|December)";
/**
 * Round 255 (the owner's option 1): does a sentence's date fit the fight? A full date in it ("June 19, 1934", "19 June 1934") must be within 10 days of
 * the fight's (none being means the sentence is about other fights: Godfrey v Sharkey was read from Wills v Sharkey's "October 12, 1926"); a month alone
 * ("in April, 1995") must be the fight's month or next to it; and when the site holds two fights between the pair in that year, a sentence with no
 * month says nothing about which (Jones v Griffin, Velásquez v Muangsurin, Norris v Santana were each read from the other fight that year).
 */
export function dateFits(sentence: string, boutDate: string, pairInYear = 1): boolean {
  const at = Date.parse(boutDate), month = Number(boutDate.slice(5, 7)) - 1;
  const full: number[] = [];
  for (const m of sentence.matchAll(new RegExp(`\\b${MON}\\s+(\\d{1,2}),?\\s+(\\d{4})\\b|\\b(\\d{1,2})\\s+${MON},?\\s+(\\d{4})\\b`, "g"))) {
    const mon = MONTHS.indexOf((m[1] ?? m[5]).toLowerCase()), day = Number(m[2] ?? m[4]), y = Number(m[3] ?? m[6]);
    full.push(Date.UTC(y, mon, day));
  }
  if (full.length) return full.some((d) => Math.abs(d - at) <= 10 * 86400000);
  const months = [...sentence.matchAll(new RegExp(`\\b${MON}\\b`, "g"))].map((m) => MONTHS.indexOf(m[1].toLowerCase()));
  // ("May" the word is lower-case inside a sentence; only the capitalised month is matched)
  if (months.length) return months.some((x) => Math.abs(x - month) <= 1 || Math.abs(x - month) === 11);
  return pairInYear <= 1;
}

/** Round 251 (the owner's option 4): where the words came from: a fighter's article, the fight's own article, or a title-history list. */
export type Origin = "fighter" | "fight" | "list" | "box"; // round 254: "box" = the fight article's summary box (its result line)
export interface RtdFinding {
  boutId: number; date: string; red: string; blue: string; winner: string | null; held: number; says: number; sentence: string; article: string; url: string; origin: Origin;
  /** round 264 (option 3): what other Wikipedias give for the round, and how many articles agree (the English one counted) */
  others?: import("./other-wikis").OtherVote[]; articles?: number;
  /** round 264 (option 2): other Wikipedias giving the held round, none the English one's */
  heldBacked?: number;
  /** round 267 (option 4): the other Wikipedias disagree among themselves (counted neither way) */
  split?: boolean;
}
/** Round 252: `agreed` lists the fights whose words agree too (for the Retirement rounds tab); a report saved before round 252 has none. */
export interface RtdReport { at: string; checked: number; withText: number; agree: number; differ: RtdFinding[]; agreed?: RtdFinding[]; bySource: Record<Origin, number>; fetched?: { found: number; missing: number }; /** round 256 (option 5): fight articles cached, and still to fetch (linked ones first) */ articles?: { cached: number; linkedLeft: number; guessedLeft: number; /** round 257: guesses no longer asked for (the pair missed twice) */ dropped?: number }; /** round 258 (option 2): corrections made from another fight's box (lib/correction-audit.ts) */ recheck?: import("./correction-audit").RecheckRow[]; /** round 259 (option 5): waiting proposals this run withdrew, the readers no longer giving them */ withdrawn?: { fights: number; scores: number; referees: number } }

const surname = (name: string) => name.trim().split(/\s+/).filter((w) => !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(w)).pop() ?? name;
export const cacheFile = (dir: string, title: string) => path.join(dir, `${title.replace(/ /g, "_").replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
/** The titles a fight's own article usually has ("Thomas Hearns vs. Uriah Grant"), either way round; a rematch adds " II", " III" ("Sugar Ray Leonard vs. Roberto Durán II"). */
export const fightTitles = (red: string, blue: string, nth = 1) => {
  const suffix = nth > 1 ? ` ${["II", "III", "IV", "V"][nth - 2] ?? nth}` : "";
  return [`${red} vs. ${blue}${suffix}`, `${blue} vs. ${red}${suffix}`];
};
/** Which meeting of the two this is (1 for their first), by date. */
const NTH = `(SELECT COUNT(*) FROM bouts p JOIN events pe ON pe.id = p.event_id WHERE ((p.red_id = b.red_id AND p.blue_id = b.blue_id) OR (p.red_id = b.blue_id AND p.blue_id = b.red_id)) AND COALESCE(p.status, '') <> 'cancelled' AND (pe.date < e.date OR (pe.date = e.date AND p.id <= b.id)))`;
/** round 255: how many fights between the pair the site holds in this fight's year */
export const SAMEYEAR = `(SELECT COUNT(*) FROM bouts p JOIN events pe ON pe.id = p.event_id WHERE ((p.red_id = b.red_id AND p.blue_id = b.blue_id) OR (p.red_id = b.blue_id AND p.blue_id = b.red_id)) AND COALESCE(p.status, '') <> 'cancelled' AND substr(pe.date, 1, 4) = substr(e.date, 1, 4))`;
/** Cached pages that are title-history lists ("List of WBC world champions"): their notes sometimes say how a title changed hands. */
const isList = (file: string) => /^List_of_.*(?:champions|title|lineal)/i.test(file);

/**
 * Every RTD with a round, against what the page cache holds: the fighters' articles (a sentence naming the opponent, with the year in it or just before),
 * from round 251 also the fight's own article (any sentence; the article must name the year) and the title-history lists (a sentence naming both fighters and
 * the year). The first that tells the round is taken, in that order. `npm run rtd:check -- --fetch` fills the cache with the fights' own articles first.
 */
export function checkRetirements(main: DatabaseSync, cacheDir: string, now = new Date()): RtdReport {
  const bouts = main.prepare(`SELECT b.id, e.date, r.name red, u.name blue, w.name winner, b.end_round held, r.wikipedia_title rt, u.wikipedia_title ut, ${NTH} nth, ${SAMEYEAR} pairs
    FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id LEFT JOIN boxers w ON w.id = b.winner_id
    WHERE b.method = 'RTD' AND b.end_round IS NOT NULL ORDER BY e.date`).all() as { id: number; date: string; red: string; blue: string; winner: string | null; held: number; rt: string | null; ut: string | null; nth: number; pairs: number }[];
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
    const fightFiles = fightArticleFiles(cacheDir, b.red, b.blue, b.nth); // round 255: by the pair of surnames too
    for (const { file, article } of fightFiles) {
      const page = read(file);
      if (!page || !aboutThisFight(page.text, b.date, b.red, b.blue, ringNamesOf(main))) continue;
      const box = boxResult(page.text, b.red, b.blue);
      if (box?.method === "RTD" && box.round) { found = { round: box.round, sentence: `result: ${box.line}`, article, origin: "box" }; break; }
    }
    if (!found) for (const [title, opponent] of [[b.rt, b.blue], [b.ut, b.red]] as const) {
      if (!title) continue;
      const page = read(cacheFile(cacheDir, title));
      if (!page) continue;
      const list = page.sentences, opp = surname(opponent);
      // a sentence naming the opponent, with the year in it or in the sentence before (articles name the year once and go on)
      for (const [i, s] of list.entries()) {
        if (!s.includes(opp) || !(s.includes(year) || (list[i - 1] ?? "").includes(year))) continue;
        if (!dateFits(s, b.date, b.pairs)) continue; // round 255: another fight's date, or another fight that year
        const f = finishedRound(s);
        if (f) { found = { round: f.round, sentence: s, article: title, origin: "fighter" }; break; }
      }
      if (found) break;
    }
    if (!found) for (const { file, article } of fightFiles) {
      const page = read(file);
      if (!page || !aboutThisFight(page.text, b.date, b.red, b.blue, ringNamesOf(main))) continue;
      for (const s of page.sentences) { if (!s.includes(rs) && !s.includes(bs)) continue; const f = finishedRound(s); if (f) { found = { round: f.round, sentence: s, article, origin: "fight" }; break; } }
      if (found) break;
    }
    if (!found) for (const file of listFiles()) {
      const page = read(file);
      if (!page) continue;
      for (const s of page.sentences) { if (!s.includes(rs) || !s.includes(bs) || !s.includes(year) || !dateFits(s, b.date, b.pairs)) continue; const f = finishedRound(s); if (f) { found = { round: f.round, sentence: s, article: path.basename(file, ".json"), origin: "list" }; break; } }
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
/**
 * Round 255 (the owner's option 3): fight articles by the pair of surnames, not only by the exact names: Wikipedia titles them with its own spelling
 * ("Floyd Mayweather Jr. vs. Manny Pacquiao"), which is not always the site's. The key folds accents and case; a rematch is " II", " III".
 */
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const ROMAN: Record<string, number> = { II: 2, III: 3, IV: 4, V: 5 };
export const fightKey = (a: string, b: string, nth = 1) => `${[fold(surname(a)), fold(surname(b))].sort().join("|")}|${nth}`;
export function titleKey(title: string): string | null {
  const m = /^(.+?) vs\.? (.+?)(?: (II|III|IV|V))?(?: \([^)]*\))?$/.exec(title.replace(/_/g, " ").trim());
  return m ? fightKey(m[1], m[2], m[3] ? ROMAN[m[3]] : 1) : null;
}
const indexes = new Map<string, Map<string, { file: string; article: string }>>();
/** The fight articles in the cache, by key (read once per cache folder and run). */
export function fightIndex(cacheDir: string): Map<string, { file: string; article: string }> {
  let ix = indexes.get(cacheDir);
  if (ix) return ix;
  ix = new Map();
  let files: string[] = [];
  try { files = fs.readdirSync(cacheDir).filter((f) => /_vs_?/.test(f) && f.endsWith(".json")); } catch { /* no cache */ }
  for (const f of files) {
    const file = path.join(cacheDir, f);
    try { const page = (JSON.parse(fs.readFileSync(file, "utf8")) as { page?: string }).page ?? f.replace(/\.json$/, ""); const k = titleKey(page); if (k && !ix.has(k)) ix.set(k, { file, article: page.replace(/ /g, "_") }); } catch { /* unreadable */ }
  }
  indexes.set(cacheDir, ix);
  return ix;
}
export const forgetFightIndex = (cacheDir: string) => indexes.delete(cacheDir);
/** This fight's own articles in the cache: by the exact titles, and by the pair of surnames. */
export function fightArticleFiles(cacheDir: string, red: string, blue: string, nth = 1): { file: string; article: string }[] {
  const out = new Map<string, { file: string; article: string }>();
  for (const t of fightTitles(red, blue, nth)) { const file = cacheFile(cacheDir, t); if (fs.existsSync(file)) out.set(file, { file, article: t.replace(/ /g, "_") }); }
  const hit = fightIndex(cacheDir).get(fightKey(red, blue, nth));
  if (hit) out.set(hit.file, hit);
  return [...out.values()];
}
/**
 * Round 255: is this fight article about this fight? Matching by surnames finds "Beterbiev vs. Joe Smith Jr." for Beterbiev v Callum Smith, and the 2010
 * "Froch vs. Kessler" for their 2013 rematch: the box's own date has to fit (dateFits: within 10 days, or the month); an article with no dated box is
 * read only when it names the year, as before.
 */
export function aboutThisFight(wikitext: string, boutDate: string, red?: string, blue?: string, ringNames?: Set<string>): boolean {
  // round 258 (option 1): a page whose box names two other fighters is another fight's (an undercard title redirected to the main event's article)
  if (red && blue && boxNamesOthers(wikitext, red, blue, ringNames)) return false;
  const d = boxDate(wikitext);
  if (d && /\d{4}/.test(d)) return dateFits(d.replace(/(\d{1,2})(?:st|nd|rd|th)\b/g, "$1"), boutDate, 2) && d.includes(boutDate.slice(0, 4));
  return wikitext.includes(boutDate.slice(0, 4));
}

/** The fight articles the cached pages link to ("[[Diego Corrales vs. José Luis Castillo|…]]"): titles Wikipedia has, unlike guessed ones. */
export function linkedFightTitles(cacheDir: string): string[] {
  const out = new Set<string>();
  let files: string[] = [];
  // round 261: only the cache's own lists are left out; a page whose title begins with an accent ("Érik Morales vs. …" -> _rik_…) is read
  try { files = fs.readdirSync(cacheDir).filter((f) => f.endsWith(".json") && !/^_(?:missing|search)/.test(f)); } catch { return []; }
  for (const f of files) {
    let w = "";
    try { w = (JSON.parse(fs.readFileSync(path.join(cacheDir, f), "utf8")) as { wikitext?: string }).wikitext ?? ""; } catch { continue; }
    for (const m of w.matchAll(/\[\[([^\]|#]+? vs\.? [^\]|#]+?)(?:[|#][^\]]*)?\]\]/g)) out.add(m[1].trim());
  }
  return [...out];
}

/**
 * The fight articles to fetch, at most `max` titles. Round 251: the corner retirements'. Round 255 (the owner's option 3): then the title fights between two
 * fighters with articles, the other title fights with one, and the other fights between two fighters with articles, newest first: production had fetched
 * only the retirements', so the summary boxes gave nothing for KO or TKO and disqualifications. Titles Wikipedia does not have are skipped (`missing`).
 */
export const FETCH_MAX = 500;
/** Round 260 (option 5): the most a run may fetch (--fetch-max), about 35 minutes at one request a second. */
export const FETCH_CAP = 2000;
/**
 * Round 263 (the owner's option 3): guessing stops once this many requests in a row (50 guessed titles each) find no article. Production's round 261 run
 * checked 10,554 guesses and found 4; the titles the cached articles link to are always checked. --keep-guessing goes on to the usual limit.
 */
export const DRY_REQUESTS = 10;
/**
 * `counts.linked`, when given, is set to how many of the titles come from links (round 256: the progress line); `counts.dropped` (round 257) to how many
 * guesses are no longer asked for, their pair's titles having been missing twice.
 *
 * Round 257 (the owner's option 4): the guesses go by what their article could settle: first a fight with an open question (a corner retirement's round;
 * a KO, TKO or disqualification, which the method checks read; a unanimous or majority decision held without scores, which the scores reader fills), then
 * the rest; within each, title fights between two fighters with articles first, as before, newest first. A pair two of whose guessed titles Wikipedia has
 * not got (both ways round for one fight, or one way for two) is not guessed again: an article about a later meeting is then very unlikely.
 */
export function fightArticlesToFetch(main: DatabaseSync, cacheDir: string, missing: Set<string>, max = FETCH_MAX, counts?: { linked: number; dropped?: number }): string[] {
  const out = new Set<string>();
  const add = (t: string) => { if (out.size >= max) return false; if (!missing.has(t)) out.add(t); return true; };
  // the fights the site holds, by key (the nth fight between the pair counted in date order); an old database without bouts.title has no title fights
  const hasTitle = (main.prepare("SELECT COUNT(*) n FROM pragma_table_info('bouts') WHERE name = 'title'").get() as { n: number }).n > 0;
  const hasScores = (main.prepare("SELECT COUNT(*) n FROM pragma_table_info('bouts') WHERE name = 'vendor_scores'").get() as { n: number }).n > 0;
  const hasOfficials = (main.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type = 'table' AND name = 'officials'").get() as { n: number }).n > 0;
  const rows = main.prepare(`SELECT r.name red, u.name blue, b.method, b.end_round er, ${hasTitle ? "COALESCE(b.title, '')" : "''"} title, (r.wikipedia_title IS NOT NULL) + (u.wikipedia_title IS NOT NULL) arts, e.date,
      ${hasScores ? `${heldScoresSql(main)} IS NOT NULL` : "0"} scored, COALESCE(b.rounds, 0) rounds,
      ${hasOfficials ? "EXISTS (SELECT 1 FROM officials o WHERE o.bout_id = b.id AND o.role = 'referee')" : "1"} reffed
    FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id
    WHERE COALESCE(b.status, '') <> 'cancelled' AND b.method IS NOT NULL AND e.date <= date('now') ORDER BY e.date, b.id`).all() as { red: string; blue: string; method: string; er: number | null; title: string; arts: number; date: string; scored: number; rounds: number; reffed: number }[];
  const seen = new Map<string, number>(), keys = new Set<string>();
  const ranked: { key: string; red: string; blue: string; nth: number; rank: number; date: string }[] = [];
  for (const r of rows) {
    const pair = fightKey(r.red, r.blue, 0), nth = (seen.get(pair) ?? 0) + 1; seen.set(pair, nth);
    const key = fightKey(r.red, r.blue, nth); keys.add(key);
    // round 257 (option 4): the question an article could settle, then how likely one exists
    const rtd = r.method === "RTD" && r.er !== null;
    const unscored = ["UD", "MD"].includes(r.method) && !r.scored && r.rounds > 0;
    const open = rtd || ["KO", "TKO", "DQ"].includes(r.method) || unscored;
    // round 263 (option 3): no guess for a fight where neither fighter has an article (a corner retirement included): such guesses all but never hit
    const known = r.arts === 0 ? -1 : rtd ? 0 : r.title && r.arts === 2 ? 1 : r.title && r.arts === 1 ? 2 : r.arts === 2 ? 3 : -1;
    // round 260 (the owner's option 5): within the open questions, title fights first, then decisions without cards, then the stoppages; then fights with
    // no referee held; then the rest
    const tier = rtd ? 0 : open && r.title ? 1 : unscored ? 2 : open ? 3 : !r.reffed ? 4 : 5;
    if (known >= 0) ranked.push({ key, red: r.red, blue: r.blue, nth, rank: tier * 4 + known, date: r.date });
  }
  const have = fightIndex(cacheDir);
  // first the titles the cached articles link to, for fights the site holds (they exist; a guess mostly does not)
  const linked = linkedFightTitles(cacheDir);
  for (const t of linked) { const k = titleKey(t); if (k && keys.has(k) && !have.has(k) && !fs.existsSync(cacheFile(cacheDir, t))) if (!add(t)) { if (counts) counts.linked = out.size; return [...out]; } }
  // round 256 (option 1): then those between two fighters the site holds, for a fight it does not (Pryor v Argüello): they may be proposed
  const surnames = new Set((main.prepare("SELECT name FROM boxers").all() as { name: string }[]).map((b) => fightKey(b.name, b.name, 0).split("|")[0]));
  for (const t of linked) { const k = titleKey(t); if (!k || keys.has(k) || have.has(k) || fs.existsSync(cacheFile(cacheDir, t))) continue; const [x, y] = k.split("|"); if (surnames.has(x) && surnames.has(y)) if (!add(t)) { if (counts) counts.linked = out.size; return [...out]; } }
  if (counts) counts.linked = out.size;
  // then the guessed titles: the open questions first (round 257), and within them the corner retirements', title fights', and fights between two
  // fighters with articles, newest first; a pair whose guesses have missed twice is left
  const pairOf = (k: string) => k.split("|").slice(0, 2).join("|");
  const misses = new Map<string, number>();
  for (const t of missing) { const k = titleKey(t); if (k) misses.set(pairOf(k), (misses.get(pairOf(k)) ?? 0) + 1); }
  let dropped = 0;
  ranked.sort((a, b) => a.rank - b.rank || b.date.localeCompare(a.date));
  for (const r of ranked) {
    if (have.has(r.key) || fightTitles(r.red, r.blue, r.nth).some((t) => fs.existsSync(cacheFile(cacheDir, t)))) continue;
    const titles = fightTitles(r.red, r.blue, r.nth).filter((t) => !missing.has(t));
    if (!titles.length) continue;
    if ((misses.get(pairOf(r.key)) ?? 0) >= 2) { dropped += titles.length; continue; }
    for (const t of titles) if (!add(t)) { if (counts) counts.dropped = dropped; return [...out]; }
  }
  if (counts) counts.dropped = dropped;
  return [...out];
}

/** Round 252: where the last check is saved (beside the accounts database), and reading it back (null when no check has run, or the file is unreadable). */
export const rtdCheckPath = (accounts: string) => path.join(path.dirname(accounts), "rtd-check.json");
export function loadRtdReport(file: string): RtdReport | null {
  try { const r = JSON.parse(fs.readFileSync(file, "utf8")) as RtdReport; return r && Array.isArray(r.differ) ? r : null; } catch { return null; }
}

/**
 * Round 261 (the owner's option 2): the last run of the check as it went, beside the accounts database (rtd-run.json): when it started and finished,
 * whether it finished or was stopped, how far the fetching got, and what it printed, so its outcome is not lost with the terminal. Written at the start,
 * every 50 titles while fetching, and at the end (or on Ctrl-C, or when the connection drops).
 */
export interface RtdRun {
  startedAt: string; updatedAt: string; finishedAt?: string; state: "running" | "finished" | "stopped"; args: string[];
  fetch?: { max: number; checked: number; exist: number; fetched: number; missingNew: number; requests: number; linked?: number; guessStopped?: number };
  /** round 264 (option 4): the other Wikipedias' part of the run */
  other?: import("./other-wikis").OtherRun;
  lines: string[];
}
export const rtdRunPath = (accounts: string) => path.join(path.dirname(accounts), "rtd-run.json");
export function loadRtdRun(file: string): RtdRun | null {
  try { const r = JSON.parse(fs.readFileSync(file, "utf8")) as RtdRun; return r && typeof r.startedAt === "string" && Array.isArray(r.lines) ? r : null; } catch { return null; }
}
/** A run still marked running with no word for this long has stopped without saying so (the machine restarted, or it was killed). */
export const RUN_SILENT_MS = 10 * 60_000;
export const runState = (r: RtdRun, now = Date.now()): RtdRun["state"] | "silent" => (r.state === "running" && now - Date.parse(r.updatedAt) > RUN_SILENT_MS ? "silent" : r.state);

/**
 * Round 262 (the owner's option 3): the titles Wikipedia did not have, each with the day it was last found missing (_missing-since.json beside the list),
 * so a title is asked again after MISSING_RECHECK_DAYS: Wikipedia keeps adding fight articles, and asking is cheap (50 titles a request, round 261). A
 * title on the list from before round 262 counts from the first run that reads it.
 */
export const MISSING_RECHECK_DAYS = 90;
const missingFiles = (cacheDir: string) => ({ list: path.join(cacheDir, "_missing-fight-articles.json"), since: path.join(cacheDir, "_missing-since.json") });
export function loadMissing(cacheDir: string, now = Date.now()): { missing: Set<string>; since: Record<string, string>; expired: number } {
  const f = missingFiles(cacheDir);
  const read = <T>(file: string, empty: T): T => { try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; } catch { return empty; } };
  const list = read<string[]>(f.list, []), saved = read<Record<string, string>>(f.since, {});
  const today = new Date(now).toISOString().slice(0, 10), cut = now - MISSING_RECHECK_DAYS * 86_400_000;
  const missing = new Set<string>(), since: Record<string, string> = {};
  let expired = 0;
  for (const t of Array.isArray(list) ? list : []) {
    const d = typeof saved[t] === "string" && Number.isFinite(Date.parse(saved[t])) ? saved[t] : today;
    if (Date.parse(d) < cut) { expired++; continue; }
    missing.add(t); since[t] = d;
  }
  return { missing, since, expired };
}
/** Writes the list and the days back: a title new to the list is dated today; one asked again and missing again is dated today too. */
export function saveMissing(cacheDir: string, missing: Set<string>, since: Record<string, string>, now = Date.now(), again: Set<string> = new Set()): void {
  const f = missingFiles(cacheDir), today = new Date(now).toISOString().slice(0, 10);
  const days: Record<string, string> = {};
  for (const t of [...missing].sort()) days[t] = again.has(t) || !since[t] ? today : since[t];
  fs.writeFileSync(f.list, JSON.stringify(Object.keys(days)));
  fs.writeFileSync(f.since, JSON.stringify(days));
}

import type { DatabaseSync } from "node:sqlite";
import { nameKey } from "../research/check";
import { firstOf } from "../research/short-names";

/**
 * Weigh-ins written as prose: "Barrios weighed 147 pounds, while Garcia stepped on the scale at 146.5", "Edwards and Curiel both weighed 112 lbs",
 * "Vanhouter and Akpejiori tipped the scales at 231.5 lbs and 246 lbs, respectively". Prose is where a reader goes wrong, so this is strict:
 *
 * - only boxers of a bout in the database within days of the page, both of whose surnames are on the page, can be credited; a surname two of them share is not used;
 * - a weight is credited only inside a clause that has a weigh-in verb and names exactly that boxer before the number (the opponent may be named after it), or both boxers and "both", or "respectively";
 * - the boxer's first name is on the page too, and the surname is not preceded by some other first name ("Brayan Leon" is not Juan Leon);
 * - a weight written as a limit or a division ("the 175lbs limit", "147-pound title"), and clauses about retries, fight night, rehydration or check weights, are skipped;
 * - so are sentences about another fight ("for their first fight", "when he met McBride", "in May", "hadn't weighed in at more than 140¾ pounds before"), and clauses about a rule rather than the scale ("must stay within 170 pounds",
 *   "the maximum he was allowed"; "…was 145.5lbs, both men clearing the 147 limit" is two clauses, and only the second is about the limit);
 * - a clause with no verb of its own borrows the sentence's only when it reads "was/at <weight>" ("A stepped on the scale at 167.6 pounds, while B, who defends, was 167.8 pounds");
 * - names are matched without accents ("Canelo Álvarez" in the database is "Alvarez" on the page);
 * - the quote is the whole sentence, which the checker must find word for word on the live page with the number in it.
 */

export interface Candidate { date: string; red: string; blue: string }
export interface ProseWeight { bout: Candidate; fighter: string; lb: number; quote: string }

const SUFFIX = /^(jr\.?|sr\.?|ii|iii|iv)$/i;
/** The word a story calls a boxer by: the last word of the name, leaving out Jr./Sr./II. */
export function surnameOf(name: string): string {
  const w = name.replace(/["“”].*?["“”]|'[^']+'/g, " ").trim().split(/\s+/);
  while (w.length > 1 && SUFFIX.test(w[w.length - 1])) w.pop();
  return w[w.length - 1] ?? "";
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Accents removed, for matching names only ("Álvarez" = "Alvarez"); a precomposed letter stays one letter, so positions in a folded clause still compare. */
export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC");
const word = (s: string) => new RegExp(`(?<![\\p{L}])${esc(fold(s))}(?![\\p{L}])`, "iu");

// round 226: \"officially weighed-in at 139.7lbs\" (a hyphen, then \"at\"), \"coming in at\", \"stepped onto the scales\", \"tipped them at\"
const VERB = /\b(weigh(?:ed|s|ing)?(?:[-‑]in(?=\s+at\b)|(?![-‑]ins?\b))|scaled?|tipped the scales?|tipped (?:them|it)(?= at\b)|tipping(?= (?:the scales? (?:at )?)?\d)|came in|comes in|coming in(?= at\b)|registered|stepped on(?:to)? the scales?|showed|hit the scales?|made weight|made(?=\s+\d{2,3}(?:\.\d+)?\s*(?:lbs?\b|pounds))|stopped the scales?(?= at\b)|tilted the scales?|checked in(?= at\b)|made (?:the )?(?:[\w-]+ )?limit|was announced as)\b/i;
/** Clauses about a rule rather than the scale (tested per clause: "…was 145.5lbs, both men clearing the 147 limit" still gives the weight). */
const A_RULE = /\b(?:maximum|allowed|must|stay within|limit)\b|\b(?:can['’]?t|cannot|can not|won['’]t be able to) weigh\b|\bto make (?:the )?\d{2,3}\s?(?:lbs?|pounds)\b/i;
/** Where a weight sat against the limit, which is not a rule ("weighed in at 154 pounds, right at the division limit", "made the middleweight limit", round 217). */
const AT_THE_LIMIT = /\b(?:(?:right|just|exactly) )?(?:at|on|under|below|inside|made) the (?:[a-z-]+ )?limit\b(?!\s+(?:of|is|was|for))/gi;
/** Round 221: "who weighed in at the limit of 154 pounds" is where a weight sat, as "at the limit" is: a weigh-in verb straight before it. "must come in at the limit of 154" is still a rule. */
const WEIGHED_AT_THE_LIMIT_OF = /\b(?:weighed(?: in)?|came in|tipped the scales?|stepped on the scales?) (?:right |just |exactly )?at the (?:[a-z-]+ )?limit of\b/gi;
/** A "sentence" that is a page's script data, not its text (The Ring's pages carry their article as JSON too: "Nunez weighed \\",\\"nodeType\\"…"). */
const SCRIPT_DATA = /\\"|"nodeType"|\{"|":\s*[\[{"]/;
/** Sentences about another fight. */
export const NOT_THIS_FIGHT = /\b(?:when (?:he|she) (?:weighed|came in|scaled|tipped)|has been (?:heavier|lighter)|first fight|first meeting|(?:their|the|his|her) (?:first|previous|last|original|earlier) (?:fight|bout|meeting|clash|encounter)|when (?:he|she|they) (?:met|fought|faced|beat|lost to|took on)|(?:more|less) than|(?:his|her|their) (?:19|20)\d\d (?:fight|bout|win|loss|defen[cs]e)|had(?:n['’]t| not| never)|never|back in|years? ago|in (?:January|February|March|April|May|June|July|August|September|October|November|December)\b|(?:for|in|at) that (?:fight|bout)|started (?:at|out at)|first (?:contest|fight|meeting|bout)|(?:the )?first time around|last year|first time in (?:his|her|their) (?:entire |whole )?career|\b(?:could|might) (?:soon |easily |still )?(?:be )?weigh|possible that|(?:north|south|upwards) of \d|over the (?:past|last) (?:few |couple of |\w+ )?(?:years|fights|outings)|claim(?:s|ed)? (?:he|she|that)|says? (?:he|she)(?:'s| is| will)|expects? to)/i;
/** Round 233: two weights joined by "vs" ("283lbs 7oz vs 237lbs 8oz") are a list's line under the names: the list reader pairs them, prose would give the first to the name nearest it. */
const PAIRED = /\d{2,3}(?:\.\d+)?\s?(?:lbs?\.?|pounds)(?:\s*\d{1,2}\s?oz)?\s+(?:vs\.?|v)\s+\d{2,3}(?:\.\d+)?\s?(?:lbs?|pounds)/i;
const NOT_OFFICIAL = /first stepped|fight[\s-]night|fight[\s-]day|second time|secondary weigh|rehydrat|day[\s-]of\b|next[\s-]day|second[\s-]day|attempt|re-?weigh|initially|first try|second try|hour later|check weight|\d+-day|pre-?weigh|ceremon|last time|previous|in (?:his|her|their) last|career-(?:heaviest|lightest)|heaviest of (?:his|her) career|lightest of (?:his|her) career/i;
/** A weight with its unit ("146.5 lbs", "147 pounds", "146½lbs", "236 ¼ pounds", "117lbs 8oz"), not part of a hyphenated adjective, not a limit or a division. */
// round 224: two boxers' weights added together ("a COMBINED 244 pounds") is nobody's weight
const COMBINED = /\b(?:combined|between them)\b/i;
const SMALL = new Set(["a", "an", "the", "and", "or", "of", "in", "at", "on", "for", "to", "vs", "v", "with", "as", "by", "lbs", "lb", "pounds"]);
/** round 224: a headline ("Andre Ward Weighs 199 For Cruiserweight Talk") is not a report of the weigh-in: every word of three or more letters is capitalised */
export function headline(s: string): boolean {
  const w = s.replace(/[“”"'‘’:!?.,()]/g, " ").split(/\s+/).filter((x) => /^\p{L}{3,}/u.test(x) && !SMALL.has(x.toLowerCase()));
  return w.length >= 4 && w.every((x) => /^\p{Lu}/u.test(x));
}
const UNITW = /(?<![\d.-])(\d{2,3}(?:\.\d+)?)(\s*[¼½¾]|\s+[13]\/[24](?=\s*(?:lbs?|pounds)))?\s*(?:lbs?\.?|pounds)(?:\s*(\d{1,2})\s*oz\b)?(?![\p{L}-])(?!\s*(?:-|–)?\s*(?:limit|title|division|class|championship|belt|weight class|catchweight|contract))/giu;
/** A bare number right after a weigh-in verb ("stepped on the scale at 146.5"). */
// the whole number or nothing: without (?!\.?\d) "weighed in at 106.4 kg" backed off to "106" (the next character a point, not "kg") and read 106 lb (round 212)
const BARE = /(?:weighed(?:[ -‑]in)?(?: at)?|came in at|comes in at|coming in at|tipped the scales? at|tilted the scales? at|stopped the scales? at|checked in at|tipped (?:them|it) at|scaled|registered|stepped on(?:to)? the scales? at|showed|was announced as)\s+(?:a\s+)?(?:\w+\s+)?(\d{2,3}(?:\.\d+)?)(?!\.?\d)(\s*[¼½¾]|\s+[13]\/[24](?![\d\/]))?(?!\s*(?:-|–|kg|kilo|st\b|\d|\/))/gi;

/** "¼", "½", "¾" after a whole number ("236 ¼ pounds"): until round 213 only "½" was read, and "236 ¼" gave 236. */
// round 218: also written with a slash ("255 1/4 lbs", "117 1/2lbs"), which gave 255 for Parker's 255¼
const FRACTION: Record<string, number> = { "": 0, "¼": 0.25, "½": 0.5, "¾": 0.75, "1/4": 0.25, "1/2": 0.5, "3/4": 0.75 };

/** Round 229: a rough figure ("weighing in at about 215 pounds", "both came in around 142") is not a weight, nor (round 233) a bound ("weighing in above 129lbs", "just over 260 pounds"); a conversion ("109.5 kg, which is approximately 241.83 lbs") is. */
function rough(clause: string, at: number): boolean {
  const before = clause.slice(Math.max(0, at - 40), at);
  return /\b(?:about|around|roughly|approximately|somewhere near|above|over|under|below|nearly|almost|upwards of)\s*$/i.test(before) && !/\b(?:which|that) is\s+(?:about|around|roughly|approximately)\s*$/i.test(before);
}

function weightsIn(clause: string): { lb: number; at: number }[] {
  const out = new Map<number, { lb: number; at: number }>();
  for (const re of [UNITW, BARE]) {
    re.lastIndex = 0;
    for (const m of clause.matchAll(re)) {
      const oz = m[3] ? Number(m[3]) : 0;
      if (oz >= 16) continue;
      const lb = Number(m[1]) + FRACTION[(m[2] ?? "").trim()] + oz / 16;
      if (lb < 95 || lb > 400) continue;
      const at = (m.index ?? 0) + m[0].lastIndexOf(m[1]);
      if (rough(clause, at)) continue;
      if (!out.has(at)) out.set(at, { lb, at });
    }
  }
  return [...out.values()].sort((a, b) => a.at - b.at);
}

/** The weights in a clause, and a bare "at <weight>" straight after a name or a record ("Sierra at 172½", "De La Rosa (23-2, 13 KO) at 159.8", not "who has
 * fought at 140"): only for a clause that borrows the sentence's weigh-in verb. */
const BARE_AT = /(?<=(?:\p{Lu}[\p{L}'’.-]*|\))\s+)at\s+(\d{2,3}(?:\.\d+)?)(?!\.?\d)(\s*[¼½¾])?(?![\d\p{L}]|\s*(?:-|–|kg|kilo|st\b|\/|percent|%))/gu; // no i flag: \p{Lu} must stay a capital
function withBareAt(clause: string): { lb: number; at: number }[] {
  const out = new Map(weightsIn(clause).map((x) => [x.at, x]));
  BARE_AT.lastIndex = 0;
  for (const m of clause.matchAll(BARE_AT)) {
    const lb = Number(m[1]) + FRACTION[(m[2] ?? "").trim()];
    const at = (m.index ?? 0) + m[0].lastIndexOf(m[1]);
    if (lb >= 95 && lb <= 400 && !out.has(at) && !rough(clause, at)) out.set(at, { lb, at });
  }
  return [...out.values()].sort((a, b) => a.at - b.at);
}

/** Where a sentence ends: a full stop after a small letter, a digit or a closing bracket or quote, or (round 233) after a fight's result in capitals
 * ("…won via seventh round TKO. Rios is favored…"), before a capital. "Jr." and other abbreviations in capitals stay inside. */
const SENTENCE_END = /(?<=[\p{Ll}0-9¼½¾)”"'][.!?]|\b(?:T?KO|UD|SD|MD|DQ|RTD|NC)[.!?])\s+(?=[\p{Lu}“"‘])/u;
/** The sentences of a page's text: lines first, then full stops followed by a capital (abbreviations such as "Jr." stay inside). Accented letters count
 * as letters: until round 213 "…meets Filip Hrgović. Hrgovic came in at 236 ¼ pounds" was one sentence. */
export function sentencesOf(text: string): string[] {
  return text.split("\n").flatMap((l) => l.split(SENTENCE_END)).map((s) => s.trim()).filter((s) => s.length > 10 && s.split(/\s+/).length <= 80);
}

/** Round 231: a date written as a month and a day ("on Sept. 20", "on May 4"), or "at the time", sets a sentence in another fight, and so does the one after it
 * in the same paragraph. The Ring: "…a tenth-round knockout of Erik Bazinyan (32-0-1 at the time) on Sept. 20 … Munguia weighed 167.7 pounds during the
 * official pre-fight weigh-in." was read as his weight for Surace, though the page gives 169.1 a paragraph earlier. */
export const ANOTHER_FIGHT_CONTEXT = /\bon (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.? \d{1,2}\b|\bat the time\b|\bearlier (?:this|that|last) year\b/;
/** The sentences of a page whose paragraph, up to and including the sentence before, is set in another fight by a date or "at the time" (ANOTHER_FIGHT_CONTEXT). */
export function afterAnotherFight(text: string): Set<string> {
  const out = new Set<string>();
  for (const l of text.split("\n")) {
    const ss = l.split(SENTENCE_END).map((s) => s.trim());
    for (let i = 1; i < ss.length; i++) if (ANOTHER_FIGHT_CONTEXT.test(ss[i - 1])) out.add(ss[i]);
  }
  return out;
}

/** Bouts in the database from two days before the page to four days after it whose two boxers' surnames are both on the page. */
/** The page's words, lower-cased, to test a surname against without a regex per boxer. */
function wordsOf(text: string): Set<string> { return new Set(fold(text).toLowerCase().match(/\p{L}+/gu) ?? []); }
const onPage = (words: Set<string>, text: string, w: string) => (/^\p{L}+$/u.test(fold(w)) ? words.has(fold(w).toLowerCase()) : word(w).test(fold(text)));

/** True when the boxer's first name is somewhere on the page (a one-word name passes). */
export function firstOnPage(fighter: string, text: string, words = wordsOf(text)): boolean {
  const w = fighter.trim().split(/\s+/);
  if (w.length < 2 || onPage(words, text, w[0])) return true;
  // or a short form of it, either way round ("Chris Pearson" on the page, Christopher Pearson in the database; round 217)
  const first = firstOf(fold(w[0]).toLowerCase());
  for (const x of words) if (firstOf(x) === first) return true;
  return false;
}

const STARTERS = new Set(["the", "a", "an", "and", "but", "while", "when", "as", "then", "after", "before", "both", "meanwhile", "unbeaten", "undefeated", "champion", "challenger", "veteran", "former", "mr", "his", "her", "their", "jr", "sr"]);
/** True when the surname at `at` in `clause` is preceded by a capitalised word that is not part of this boxer's name: another man of the same surname. */
export function otherFirstName(clause: string, at: number, fighter: string): boolean {
  const before = fold(clause).slice(0, at).match(/(\p{Lu}[\p{L}'’.-]*)\s+$/u);
  if (!before) return false;
  // round 227: a possessive ("Argentina's Lemos") is not a first name
  if (/['’]s$/i.test(before[1])) return false;
  const w = before[1].replace(/[.'’]+$/, "").toLowerCase();
  if (STARTERS.has(w) || w.length < 2) return false;
  return !fold(fighter).toLowerCase().split(/[\s-]+/).some((t) => t.replace(/[.'’]/g, "") === w.replace(/[.'’]/g, ""));
}

export function candidatesOnPage(db: DatabaseSync, text: string, published: string, before = 2, after = 4): Candidate[] {
  const day = (n: number) => new Date(Date.parse(published + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const rows = db.prepare(`SELECT e.date date, r.name red, u.name blue FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id
    WHERE e.date BETWEEN ? AND ? AND COALESCE(b.status, '') <> 'cancelled'`).all(day(-before), day(after)) as unknown as Candidate[];
  const words = wordsOf(text);
  return rows.filter((r) => { const a = surnameOf(r.red), b = surnameOf(r.blue); return a.length > 2 && b.length > 2 && onPage(words, text, a) && onPage(words, text, b); });
}

/** Round 232: the words of a sentence before a comparison ("more than", "less than") that follows a weight in pounds, or the whole sentence. A sentence whose
 * comparison comes before any weight ("hadn't weighed in at more than 140¾ pounds before") is left whole, so the other-fight rule still skips it. */
export function beforeComparison(s: string): string {
  const cmp = s.search(/\b(?:more|less) than\b/i);
  if (cmp < 0) return s;
  const head = s.slice(0, cmp);
  return /\d{2,3}(?:\.\d+)?(?:\s*[¼½¾])?\s*(?:lbs?\.?|pounds)/i.test(head) ? head : s;
}

const TITLE_WORDS = new Set(["world", "british", "commonwealth", "european", "olympic", "silver", "interim", "super", "unified", "undisputed", "former", "champion", "the", "a", "an", "his", "her", "their", "unbeaten", "undefeated", "veteran", "mexican", "american", "colombian", "japanese", "filipino", "argentine", "puerto", "rican", "cuban", "russian", "ukrainian", "irish", "scottish", "welsh", "english", "australian", "german", "french", "boxing", "council", "association", "organization", "organisation", "federation", "lightweight", "heavyweight", "cruiserweight", "middleweight", "welterweight", "featherweight", "bantamweight", "flyweight", "saturday", "friday", "sunday", "and"]);
/** Round 233: true when the sentence sets the weight in a fight against someone not in this bout: "Hrgovic weighed 247 lbs for his fight against Dubois"
 * (the bout is Joyce v Hrgovic). Only a capitalised name straight after "fight/bout/clash/rematch against/with/versus" counts. */
export function namesAnotherOpponent(sentence: string, bout: Candidate, lb?: number): boolean {
  const ours = new Set(fold(`${bout.red} ${bout.blue}`).toLowerCase().split(/[\s-]+/));
  for (const m of fold(sentence).matchAll(/\b(?:(?:fight|bout|clash|rematch|meeting) (?:against|with|versus|vs\.?)|(?:win|victory|decision|stoppage|knockout) (?:over|against)|(?:loss|defeat) (?:to|against)) ([^,.;:()]{1,120})/giu)) {
    // the words after it, up to ten or the next punctuation: a title and a description come before the name ("against WBC champion Devin Haney")
    const words = m[1].split(/\s+/).slice(0, 10).map((w) => w.replace(/['’]s$/, ""));
    if (words.some((w) => ours.has(w.toLowerCase()))) continue;
    // round 233: only when the other fight follows this boxer's own weight closely ("247 lbs for his fight against Dubois"): a sentence that gives
    // the weight and mentions another fight elsewhere ("fresh off a loss to Flanagan, weighed in at 135½") is still read
    if (lb !== undefined) {
      const before = sentence.slice(0, m.index ?? 0);
      const last = [...before.matchAll(/(\d{2,3})(?:\.\d+)?/g)].pop();
      if (!last || Math.floor(lb) !== Number(last[1]) || before.length - ((last.index ?? 0) + last[0].length) > 40) continue;
    }
    // someone else is named: a capitalised word that is not an abbreviation (WBC, IBF) and not a title word
    if (words.some((w) => /^\p{Lu}\p{Ll}[\p{L}'’-]*$/u.test(w) && !TITLE_WORDS.has(w.toLowerCase()))) return true;
  }
  return false;
}

export function proseWeights(text: string, candidates: Candidate[]): ProseWeight[] {
  // surname -> the one boxer it means on this page; a surname two candidates share means nobody
  const who = new Map<string, { bout: Candidate; fighter: string } | null>();
  for (const c of candidates) for (const f of [c.red, c.blue]) {
    const k = nameKey(surnameOf(f));
    const have = who.get(k);
    who.set(k, have === undefined ? { bout: c, fighter: f } : have && have.fighter === f && have.bout === c ? have : null);
  }
  const words = wordsOf(text);
  const names = [...who.entries()].filter(([, v]) => v && firstOnPage(v.fighter, text, words)).map(([k, v]) => ({ k, re: word(surnameOf(v!.fighter)), ...v! }));
  const out: ProseWeight[] = [];
  const seen = new Set<string>();
  const add = (n: (typeof names)[number], lb: number, quote: string) => {
    if (namesAnotherOpponent(quote, n.bout, lb)) return;
    const key = `${n.bout.date}|${n.bout.red}|${n.bout.blue}|${n.fighter}`;
    if (seen.has(key)) { const prev = out.find((o) => `${o.bout.date}|${o.bout.red}|${o.bout.blue}|${o.fighter}` === key); if (prev && prev.lb !== lb) prev.lb = NaN; return; } // two different weights for one boxer on one page: neither is used
    seen.add(key);
    out.push({ bout: n.bout, fighter: n.fighter, lb, quote });
  };
  const elsewhere = afterAnotherFight(text);
  for (const s of sentencesOf(text)) {
    // round 232: a comparison after the weight ("…at 169.1 pounds (76.7 kilograms), more than a full pound than in each of his wins…") does not set the
    // weight in another fight: only the words before it are read, and the quote stays the whole sentence
    const read = beforeComparison(s);
    if (!VERB.test(read) || PAIRED.test(s) || NOT_OFFICIAL.test(s) || NOT_THIS_FIGHT.test(read) || COMBINED.test(read) || headline(s) || elsewhere.has(s)) continue;
    if (SCRIPT_DATA.test(s)) continue;
    const quote = s;
    const f = fold(read);
    // round 224: a surname that is the end or start of a double-barrelled name is not that boxer ("Smith" in "Billam-Smith")
    // …unless the joined word is the boxer's own ("Barney-Smith" for Royston Barney Smith)
    const own = (fighter: string, w: string | undefined) => !!w && fold(fighter).toLowerCase().split(/[\s-]+/).includes(fold(w).toLowerCase());
    const barrelled = (c: string, h: { n: (typeof names)[number]; at: number }) => {
      const pre = c.slice(0, h.at).match(/(\p{L}+)[-‑]$/u), post = c.slice(h.at + (c.slice(h.at).match(h.n.re)?.[0].length ?? 0)).match(/^[-‑](\p{L}+)/u);
      return (!!pre && !own(h.n.fighter, pre[1])) || (!!post && !own(h.n.fighter, post[1]));
    };
    // round 233: a name in the possessive before "opponent", "career" and the like ("Miller's opponent … weighed in at 244.2") is not the one weighed
    const possessive = (c: string, h: { n: (typeof names)[number]; at: number }) => /^['’]s\s+(?:[\w-]+\s+){0,4}?(?:opponent|foe|rival|challenger|career|promoter|trainer|team|camp|brother|father|son)\b/i.test(c.slice(h.at + (c.slice(h.at).match(h.n.re)?.[0].length ?? 0)));
    const hits = (c: string) => names.map((n) => ({ n, at: c.search(n.re) })).filter((h) => h.at >= 0 && !otherFirstName(c, h.at, h.n.fighter) && !barrelled(c, h) && !possessive(c, h)).sort((a, b) => a.at - b.at);
    // "A and B tipped the scales at 231.5 lbs and 246 lbs, respectively"
    if (/respectively/i.test(f)) {
      const h = hits(f), w = weightsIn(f);
      // round 226: the two weights side by side ("231.5 lbs and 246 lbs"), not one from each half of a long sentence ("…weighed in at 156½ …, with the fighters coming in at 126 and 125½, respectively")
      const paired = w.length === 2 && /^[\d.¼½¾\s\/]*(?:lbs?\.?|pounds)?(?:\s*\d{1,2}\s*oz)?\s*(?:and|&|,)\s*$/i.test(f.slice(w[0].at, w[1].at));
      if (!A_RULE.test(f) && h.length === 2 && paired && h[1].at < w[0].at && h[0].n.bout === h[1].n.bout) { add(h[0].n, w[0].lb, quote); add(h[1].n, w[1].lb, quote); }
      continue;
    }
    // round 217: also at ", with" ("Jack weighed in at 169½ pounds, with Sierra at 172½") and before "and <Name> at" ("with Lemieux at 160 and Rosado at 159.8");
    // round 218: at ", with" only when a name follows within three words ("with former IBF titleholder Smith"): "made weight easily, with him coming in at 156.4"
    // and "Usyk, with the champion weighing…" are one clause, as before round 217; round 220: "with the 26-year-old Paul at 189½" and "with a limit of 149"
    // split too (Bad Left Hook's way: six weights lost without it)
    const clauses = f.split(/,\s*(?:while|whilst|whereas|and|but|as)\s+|,\s*with\s+(?=(?:(?:[\p{Ll}\d][\p{L}\d-]*|\p{Lu}{2,})\s+){0,3}\p{Lu}\p{Ll}[\p{L}'’.-]*|(?:a|an|the)\s+(?:[\p{L}\d-]+\s+)?limit\b)|;\s*|\s+(?:while|whilst|whereas)\s+|\s*,\s*(?=both (?:men|women|fighters|boxers)\b)|\s+and\s+(?=\p{Lu}[\p{L}'’.-]+(?:\s+\p{Lu}[\p{L}'’.-]+)*\s+(?:at|was)\s+\d)/u);
    clauses.forEach((clause, i) => {
      if (A_RULE.test(clause.replace(WEIGHED_AT_THE_LIMIT_OF, " ").replace(AT_THE_LIMIT, " "))) return;
      const h = hits(clause);
      // a clause with no verb of its own reads a bare "at 172½" too: the sentence's verb, borrowed below, says it is a weight
      // …unless an earlier clause is a rule ("Lara must weigh 154 pounds, with Smith at 153": the verb is the rule's)
      const ruled = clauses.slice(0, i).some((c) => A_RULE.test(c.replace(WEIGHED_AT_THE_LIMIT_OF, " ").replace(AT_THE_LIMIT, " ")));
      const w = !VERB.test(clause) && i > 0 && !ruled ? withBareAt(clause) : weightsIn(clause);
      // a clause with no verb of its own after one that has it: "…, while Mbilli, who defends his title, was 167.8 pounds"
      const borrowed = !VERB.test(clause) && i > 0 && !ruled && h.length === 1 && w.length === 1 && new RegExp(`\\b(?:was|at)\\s+${esc(clause.slice(w[0].at).match(/^[\d.]+/)![0])}`).test(clause);
      if (!VERB.test(clause) && !borrowed) return;
      // round 219: a weight in brackets straight after a name is that boxer's ("…came in at 160lbs for his clash with Glen Tapia (159 1/2lbs)"): it is
      // given to the name, and the clause's other weight is read as if it stood alone
      const bracketed = w.filter((x) => {
        if (!/^[\d.]+(?:\s*[¼½¾]|\s+[13]\/[24])?\s*(?:lbs?\.?|pounds)?\s*\)/i.test(clause.slice(x.at))) return false;
        const open = clause.slice(0, x.at).match(/\(\s*$/);
        if (!open) return false;
        const owner = h.filter((y) => y.at < x.at).pop();
        // the name must end right before the bracket: nothing but the name's own words between them
        return !!owner && /^[\p{L}'’.\s-]*$/u.test(clause.slice(owner.at, x.at - open[0].length)) && clause.slice(owner.at, x.at - open[0].length).split(/\s+/).length <= 4;
      });
      if (bracketed.length === 1 && w.length === 2 && h.length === 2 && h[0].n.bout === h[1].n.bout) {
        const owner = h.filter((y) => y.at < bracketed[0].at).pop()!;
        const rest = w.find((x) => x !== bracketed[0])!;
        const other = h.find((y) => y !== owner)!;
        if (other.at < rest.at && owner.at > rest.at && !/\bboth\b/i.test(clause)) { add(owner.n, bracketed[0].lb, quote); add(other.n, rest.lb, quote); }
        return;
      }
      // round 220: "A weighed X …, where he'll defend … against B (33-3-1, 24 KO), who came in at Y": each boxer named, then his own verb and weight
      if (w.length === 2 && h.length === 2 && h[0].n.bout === h[1].n.bout && h[0].at < w[0].at && w[0].at < h[1].at && h[1].at < w[1].at && !/\bboth\b/i.test(clause)
        && VERB.test(clause.slice(h[0].at, w[0].at)) && VERB.test(clause.slice(h[1].at, w[1].at))) { add(h[0].n, w[0].lb, quote); add(h[1].n, w[1].lb, quote); return; }
      // round 227: "Kovalev scaled 174.6lbs, Chilemba was 174.8lbs", "Wilder weighed 224 pounds, Gavern 247 pounds": the first boxer's verb, then only a
      // comma, then the second boxer's name (and record) with "was" or "at" or nothing before his weight
      if (w.length === 2 && h.length === 2 && h[0].n.bout === h[1].n.bout && h[0].at < w[0].at && w[0].at < h[1].at && h[1].at < w[1].at && !/\bboth\b/i.test(clause)
        && VERB.test(clause.slice(h[0].at, w[0].at)) && /^[\d.¼½¾\s\/]*(?:lbs?\.?|pounds)\s*,\s*$/i.test(clause.slice(w[0].at, h[1].at))
        && /^[\p{L}'’. -]+(?:\s*\([^)]*\))?,?\s*(?:was\s+(?:at\s+)?|at\s+)?$/u.test(clause.slice(h[1].at, w[1].at))) { add(h[0].n, w[0].lb, quote); add(h[1].n, w[1].lb, quote); return; }
      if (w.length !== 1 || !h.length) return;
      // the second of two weights written as a pair ("Oubaali at 118 and 116.5 pounds for Warren"): whose is which is not said by the reader's count of one
      if (/\d{2,3}(?:\.\d+)?\s*(?:lbs?\.?|pounds)?\s*(?:and|&|\/)\s*$/i.test(clause.slice(0, w[0].at))) return;
      const before = h.filter((x) => x.at < w[0].at);
      // one boxer named before the weight, the other after it ("Plant weighed in at 167.2 lbs … for his fight against Jose Armando Resendiz"): the weight is the first one's
      if (before.length === 1 && (h.length === 1 || !/\bboth\b/i.test(clause))) add(before[0].n, w[0].lb, quote);
      else if (h.length === 2 && /\bboth\b/i.test(clause) && h[0].n.bout === h[1].n.bout && h[1].at < w[0].at) { add(h[0].n, w[0].lb, quote); add(h[1].n, w[0].lb, quote); }
    });
  }
  // round 226: a list of weigh-in results, with no verb: "Angel Fierro (23-2-2, 18 KOs), Tijuana, 139 pounds", "Charles Martin – 246 pounds", "Luka Lozo (159.2 lbs)",
  // "Pedro Guevara (114.9)", "Jarrell Miller 317.6 lbs (144.1 kg)". Read only on a page about a weigh-in, only after a candidate's full name as we hold it.
  // a boxer the sentences above already gave a weight for keeps it: the list only adds boxers they did not ("came in at a fraction above 277" stays, and is not undone by "277.7")
  const fromSentences = new Set(seen);
  if (WEIGH_PAGE.test(text)) {
    // positions in the folded text are the original's (a precomposed letter stays one letter), so the quote is cut from the page as written
    const folded = fold(text);
    for (const n of names) {
      const full = esc(fold(n.fighter)).replace(/ /g, "\\s+");
      const OZ = "(?:\\s*(\\d{1,2})\\s*oz\\b)?";
      const re = new RegExp(`(?<![\\p{L}])${full}(?:\\s+\\([\\d\\s,–-]+(?:KOs?|KO)?\\),\\s+[^,()\\d]{2,40}(?:,\\s+[^,()\\d]{2,40}){0,2},\\s+(${W_NUM})\\s*(?:lbs?\\.?|pounds)${OZ}|\\s+[–-]\\s+(${W_NUM})\\s*(?:lbs?\\.?|pounds)${OZ}|\\s+\\((${W_NUM})(?:\\s*lbs?\\.?|\\s*pounds)?\\)|\\s+(${W_NUM})\\s*(?:lbs?\\.?|pounds)${OZ}(?![\\p{L}-]))`, "giu");
      for (const m of folded.matchAll(re)) {
        const at = m.index ?? 0;
        // round 226: "Joe Joyce vs. Filip Hrgovic – 275lbs vs. 250lbs": a name straight after "vs." does not own the weight that follows it
        if (fromSentences.has(`${n.bout.date}|${n.bout.red}|${n.bout.blue}|${n.fighter}`)) break;
        if (m[3] !== undefined && /\bvs?\.?\s*$/i.test(folded.slice(Math.max(0, at - 6), at))) continue;
        // round 233: "Andy Ruiz Jr vs Anthony Joshua" / "283lbs 7oz vs 237lbs 8oz": a weight followed by "vs" and another weight is a paired line, read by the list reader
        if (/^\s*vs?\.?\s+\d{2,3}/i.test(folded.slice(at + m[0].length, at + m[0].length + 12))) continue;
        const lb0 = listNumber(m[1] ?? m[3] ?? m[5] ?? m[6]);
        if (lb0 === null) continue;
        const oz = Number(m[2] ?? m[4] ?? m[7] ?? 0);
        if (oz >= 16) continue;
        add(n, lb0 + oz / 16, text.slice(Math.max(0, at - 60), at + m[0].length + 20).replace(/\s+/g, " ").trim());
      }
    }
  }
  // round 228: the separator may be missing ("Joseph Parker – 262.4 Fabio Wardley – 242.7"): the two full names of one bout side by side are enough
  // round 227: a results pair with no unit, "Canelo Alvarez 159½ vs Daniel Jacobs 160", "Joseph Parker – 262.4 Fabio Wardley – 242.7",
  // "Srisaket Sor Rungvisai 114.2, Juan Francisco Estrada 114.6": only the two full names of one held bout, side by side, on a weigh-in page
  if (WEIGH_PAGE.test(text)) {
    const folded = fold(text);
    const byBout = new Map<Candidate, (typeof names)[number][]>();
    for (const n of names) (byBout.get(n.bout) ?? byBout.set(n.bout, []).get(n.bout)!).push(n);
    for (const [, pair] of byBout) {
      if (pair.length !== 2) continue;
      for (const [a, b] of [[pair[0], pair[1]], [pair[1], pair[0]]]) {
        const full = (x: (typeof names)[number]) => esc(fold(x.fighter)).replace(/ /g, "\\s+");
        const W = `(?:\\s+[–-])?\\s+(${W_NUM})(?:\\s*(?:lbs?\\.?|pounds))?`;
        const re = new RegExp(`(?<![\\p{L}])${full(a)}${W}\\s*(?:vs?\\.?|–|-|,)?\\s+${full(b)}${W}(?!\\.?\\d|[\\p{L}-])`, "giu");
        for (const m of folded.matchAll(re)) {
          const x = listNumber(m[1]), y = listNumber(m[2]);
          if (x === null || y === null) continue;
          const at = m.index ?? 0, q = text.slice(at, at + m[0].length).replace(/\s+/g, " ").trim();
          for (const [n, lb] of [[a, x], [b, y]] as const) if (!fromSentences.has(`${n.bout.date}|${n.bout.red}|${n.bout.blue}|${n.fighter}`)) add(n, lb, q);
        }
      }
    }
  }
  // round 229: weights given only in kilograms ("Agit Kabayel weighed in at 106.4 kg", "Keith Thurman (69.76kg) vs. Brock Jarvis (69.74kg)", "Tszyu weighed 71.19kg"),
  // on a weigh-in page, for a boxer no pound figure above was read for; converted to pounds to a tenth (the check reads "X kg" as its pounds too)
  if (WEIGH_PAGE.test(text)) {
    const folded = fold(text);
    const KG = "(\\d{2,3}(?:[.,]\\d{1,2})?)\\s?(?:kg|kgs|kilos|kilograms)\\b";
    const VERBKG = "(?:weighed(?:[ -]in)?(?: at)?|came in at|tipped the scales? at|scaled|made|registered)";
    const have = new Set(seen), sentences = sentencesOf(text);
    for (const n of names) {
      const key = `${n.bout.date}|${n.bout.red}|${n.bout.blue}|${n.fighter}`;
      if (have.has(key)) continue;
      const full = esc(fold(n.fighter)).replace(/ /g, "\\s+"), sur = esc(fold(surnameOf(n.fighter))).replace(/ /g, "\\s+");
      const res = [
        new RegExp(`(?<![\\p{L}-])(?:${full}|${sur})\\s+${VERBKG}\\s+${KG}`, "giu"),
        new RegExp(`(?<![\\p{L}-])${full}\\s+(?:\\(${KG}\\)|[–-]\\s+${KG})`, "giu"),
      ];
      for (const re of res) for (const m of folded.matchAll(re)) {
        const at = m.index ?? 0;
        const hit = m[0].replace(/\s+/g, " ");
        const sentence = sentences.find((x) => fold(x).replace(/\s+/g, " ").includes(hit)) ?? hit;
        if (NOT_OFFICIAL.test(sentence) || NOT_THIS_FIGHT.test(sentence) || COMBINED.test(sentence)) continue;
        const kg = Number((m[1] ?? m[2] ?? m[3]).replace(",", "."));
        const lb = Math.round(kg * 2.20462262 * 10) / 10;
        if (lb < 95 || lb > 400) continue;
        add(n, lb, text.slice(at, at + m[0].length).replace(/\s+/g, " ").trim());
      }
    }
  }
  return out.filter((o) => Number.isFinite(o.lb));
}

/** A page about a weigh-in: the word is in it ("weigh-in", "weights", "weighed"). */
const WEIGH_PAGE = /\bweigh(?:-|\s)?ins?\b|\bweights\b|\bweighed\b/i;
const W_NUM = "\\d{2,3}(?:\\.\\d{1,2})?(?:\\s*[¼½¾]|\\s+[13]\\/[24])?";
function listNumber(raw: string): number | null {
  const m = raw.match(/^(\d{2,3}(?:\.\d{1,2})?)\s*([¼½¾]|[13]\/[24])?$/);
  if (!m) return null;
  const lb = Number(m[1]) + (FRACTION[(m[2] ?? "").trim()] ?? 0);
  return lb >= 95 && lb <= 400 ? lb : null;
}

import type { OtherVote } from "./other-wikis";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { type MisfitName, boxField, boxIsThisFight, boxResult, firstNamesSetAsideWith, ringNamesOf } from "./fight-infobox";
/** Round 258: moved to lib/fight-infobox.ts (every reader of the fight articles uses them); kept here for the earlier rounds' callers. */
export { boxField, boxIsThisFight };
import { countryCode } from "./format";
import { placeOf } from "./place";
import { parseRecordTable } from "./watch/results";
import { noteDivision } from "./watch/fights";
import { SAMEYEAR, aboutThisFight, cacheFile, dateFits, fightArticleFiles, finishedRound, sentencesOf, type Origin } from "./rtd-check";

/**
 * Round 253 (the owner's option 4): KO or TKO, as the articles' words tell it. A fighter "counted out" (or who "failed to beat the count") lost by KO; one
 * the referee or the doctor stopped, or who lost by a "technical knockout", by TKO. Read from the page cache only (the fighters' articles and the fights'
 * own articles, as the retirement check), and only where the words sit next to the opponent's name in a sentence of that year: a sentence naming several
 * fights is read for the one nearest the name. It changes nothing: what differs is listed on the Retirement rounds tab with a link to correct the fight.
 *
 * Round 254: the fight article's summary box first (option 4); a hedged phrase ("was on the verge of losing by TKO", "nearly stopped") is not read
 * (option 1: production read Graziano v Zale so); and disqualifications (option 3): "disqualified", "DQ'd" beside the opponent's name, against the method
 * the site holds.
 */

const KO = /\b(?:(?:was|were|is|got) counted out|counted (?:him|her) out|out for the (?:full )?count|(?:failed|unable|could not|couldn't|did not|didn't) (?:to )?beat the (?:ten[- ])?count|ten[- ]count)\b/gi;
const TKO = /\b(?:referee (?:stopped|halted|waved off|waved it off|called off|called a halt to|ended|stepped in)|stopped by the referee|waved off by the referee|technical knockout|TKO(?:'d|ed)?|(?:ringside )?(?:doctor|physician) (?:stopped|ended|called off)|stopped on cuts)\b/gi;
const DQ = /\b(?:disqualifi\w+|DQ(?:'d|ed)?)\b/g;
/** a disqualification sentence about something else: amateurs, a trial, doping, a disqualification undone */
const DQ_ELSEWHERE = /\b(?:amateur|Olympic|Games|trials?|doping|drug|nandrolone|suspen\w+|banned|licen[cs]e|rescind\w*|overturn\w*|reversed|changed to|no contest|should have been)\b/i;
/**
 * Round 258 (the owner's option 3): a disqualification the sentence does not say ended this fight: a warning or a threat ("warned Norris … that he would be
 * disqualified"), a change asked for ("Hopkins later decided to seek a change … to a disqualification"), another fight told beside it ("Velázquez later on
 * fought Pacquiao's brother … and won via disqualification"; Muangsurin "regained it four months later"; the rematch article retelling the first fight).
 */
const DQ_NOT_THIS = /\b(?:warn\w*|would be|could be|might be|threat\w*|seek\w*|sought|ask\w* for|appeal\w*|protest\w*|later|regain\w*|rematch|first (?:fight|bout|meeting)|previous\w*|earlier|initially|brother|nearly|almost)\b/i;
/** words that make what follows something that nearly happened, or might have, within this many characters before the phrase */
const HEDGE = /\b(?:verge of|brink of|nearly|almost|close to|came close|from being|would have|could have|might have|threaten\w*|avoid\w*|escap\w*|surviv\w*|risk\w*|warn\w*|appeal\w*|overturn\w*|disput\w*)\b[^.;]{0,40}$/i;
/** how near (in characters) the words must be to the opponent's name */
export const NEAR = 70;

type Kind = "KO" | "TKO" | "DQ";
/** The method from a sentence, read at the opponent's name: the nearest of the words within NEAR characters; null when none is, or two kinds are as near. */
export function methodNear(raw: string, name: string, kinds: [RegExp, Kind][]): { method: Kind; phrase: string } | null {
  // records in brackets ("(44–4 with 31 Win by TKO)") and picture captions left in the text ("thumb|right|…") say nothing about this fight
  const sentence = raw.split(/\b(?:thumb|right|left|upright)\|/)[0].replace(/\([^()]*\)/g, " ");
  const at: number[] = [];
  for (let i = sentence.indexOf(name); i > -1; i = sentence.indexOf(name, i + 1)) at.push(i);
  if (!at.length) return null;
  const hits: { method: Kind; d: number; phrase: string }[] = [];
  for (const [re, method] of kinds) {
    re.lastIndex = 0;
    for (let m = re.exec(sentence); m; m = re.exec(sentence)) {
      if (HEDGE.test(sentence.slice(Math.max(0, m.index - 60), m.index))) continue; // round 254: "on the verge of losing the fight by TKO"
      // "a first-round TKO over Dwayne Jones": words followed by "over / of / against" and a name belong to that name, unless it is ours
      const after = sentence.slice(m.index + m[0].length);
      const owner = /^\s*(?:win\s+|victory\s+)?(?:over|of|against|versus|vs\.?)\s+((?:[A-Z][\w'’.-]*\s?){1,3})/.exec(after)?.[1];
      if (owner && !owner.includes(name)) continue;
      const d = Math.min(...at.map((i) => (m!.index >= i + name.length ? m!.index - (i + name.length) : i >= m!.index + m![0].length ? i - (m!.index + m![0].length) : 0)));
      if (d <= NEAR) hits.push({ method, d, phrase: m[0] });
    }
  }
  if (!hits.length) return null;
  hits.sort((a, b) => a.d - b.d);
  const best = hits[0];
  return hits.some((h) => h.method !== best.method && h.d - best.d < 15) ? null : { method: best.method, phrase: best.phrase };
}
/** KO or TKO only (round 253's reading). */
export const stoppageNear = (sentence: string, name: string) => methodNear(sentence, name, [[KO, "KO"], [TKO, "TKO"]]) as { method: "KO" | "TKO"; phrase: string } | null;
/** Round 254: a disqualification beside the name. */
export const dqNear = (sentence: string, name: string) => (DQ_ELSEWHERE.test(sentence) || DQ_NOT_THIS.test(sentence) ? null : methodNear(sentence, name, [[DQ, "DQ"]]));

export interface StopFinding {
  boutId: number; date: string; red: string; blue: string; held: string; says: string; sentence: string; article: string; url: string; origin: Origin;
  /** round 257 (options 1-3): for a listed title, place or scores row, what a correction sends (POST /api/review/correct) */
  set?: { title?: string; venue?: string; city?: string; country?: string; scores?: string };
  /** round 262 (option 2): how many different articles give the same method (the summary box counts as its article) */
  articles?: number;
  /** round 262 (option 5): for a place row, how many fights the card holds (a place correction goes on all of them) */
  card?: number;
  /** round 263 (option 2): what the same fight's article in other Wikipedias gives (only those that give one); those agreeing are counted in `articles` */
  others?: OtherVote[];
  /** round 264 (option 2): other Wikipedias giving what the site holds, none what the English article says */
  heldBacked?: number;
  /** round 267 (option 4): the other Wikipedias give different answers among themselves (counted neither way) */
  split?: boolean;
  /** round 267 (option 6): a fight held as KO or TKO that the words tell as a corner retirement (says "RTD"): the round just finished */
  round?: number;
  /** round 267 (option 2): a place row where only the town differs (the same venue), or where the site's own place looks broken */
  placeKind?: "town" | "broken";
  /** round 268 (option 2): for a corner retirement read in the words, what the two fighters' English record tables give for that night */
  records?: { article: string; says: string; agrees: boolean }[];
  /** round 268 (option 5): for a titles row, the division the box's titles line names and the fight's own (null when the box names none) */
  division?: { box: string; fight: string | null; match: boolean };
}
/** Round 261 (the owner's option 3): a fight whose article's box names its two surnames, set aside because a first name does not fit. */
export interface SetAside { boutId: number; date: string; red: string; blue: string; box: string; article: string; url: string; /** round 262: the misfitting first names, to teach */ names?: MisfitName[] }
export interface MethodPart { checked: number; withText: number; agree: number; differ: StopFinding[]; agreed: StopFinding[]; bySource: Record<Origin, number> }
const STOPPED = new Set(["KO", "TKO", "DQ"]);
/** KO or TKO at the top (round 253's shape, so a report saved then still reads); `dq` from round 254. */
/** Round 266 (the owner's option 3): a fight held as KO, TKO or DQ whose English fight article gives no method, and which other languages' articles describe otherwise. */
export interface OtherOnly { boutId: number; date: string; red: string; blue: string; held: string; says: string; article: string; others: OtherVote[] }
export interface StopReport extends MethodPart { /** round 266 (option 1): rows left out, kept as the site has them */ kept?: number; /** round 266 (option 3) */ otherOnly?: OtherOnly[]; at?: string; dq?: MethodPart; box?: MethodPart; titles?: MethodPart; place?: MethodPart; /** round 256: held judges' scores against the fight articles' (written by scripts/rtd-check.ts) */ scores?: MethodPart; /** round 257: held referees against the fight articles' (the same) */ referee?: MethodPart ; /** round 261 (option 3): fights whose box names both surnames but not the first names held, set aside */ setAside?: SetAside[]; /** round 269 (option 1): fights held in a division far from both fighters' own (written by scripts/rtd-check.ts) */ divisions?: import("./division-check").DivisionReport }

/** Round 256 (option 2): the bodies a title text names ("WBC, WBO and The Ring lightweight titles" -> The Ring, WBC, WBO), sorted. */
export function bodiesOf(text: string | null | undefined): string[] {
  const out = new Set<string>();
  for (const m of (text ?? "").matchAll(/\b(WBA|WBC|IBF|WBO|IBO|Ring)\b/g)) out.add(m[1] === "Ring" ? "The Ring" : m[1]);
  return [...out].sort();
}
/** Round 257: the last part of a place, when it is a country the site would keep (a state or a county is not: "Paradise, Nevada"). */
const isCountry = (x: string | null) => !!x && (!!countryCode(x) || /^(England|Scotland|Wales|Northern Ireland)$/i.test(x));
/** Round 256: a city as the site keeps it and the names Wikipedia gives the same place (the Strip's casinos stand in Paradise, Nevada). */
/**
 * Round 258 (the owner's option 5): groups of names for one place, each way round. Production listed the site's Winchester against the box's Las Vegas and
 * Paradise, and New York City against "New York, New York".
 */
const SAME_PLACES: string[][] = [
  ["las vegas", "paradise", "winchester", "enterprise", "spring valley"],
  ["new york", "new york city", "manhattan", "brooklyn", "bronx", "the bronx", "queens", "staten island"],
  ["london", "west ham", "newham", "greenwich", "millwall", "docklands", "dockland", "wembley", "stratford", "kensington", "bethnal green", "york hall"],
  ["hempstead", "uniondale", "nassau coliseum"], ["ledyard", "mashantucket"], ["guadalajara", "tlajomulco de zuniga", "zapopan"], ["abu dhabi", "yas island"],
  ["nuremberg", "nurnberg"], ["cologne", "koln"], ["munich", "munchen"], ["macao", "macau", "cotai"], ["sochi", "adler"],
];
/** Round 258: whether the site's city, or its venue, is in the box's location. */
export function samePlace(city: string | null | undefined, venue: string | null | undefined, location: string): boolean {
  const where = ` ${plainPlace(location)} `, v = foldPlace(venue);
  const words = where.trim().split(" ");
  // round 260 (the owner's option 3): a spelling one letter off (Kreuzburg, Kreuzberg) in a name of six letters or more
  const inWhere = (x: string) => !!x && (where.includes(` ${x} `) || (x.length >= 6 && !x.includes(" ") && words.some((w) => w.length >= 6 && oneOff(w, x))));
  // a city kept with more after it ("Bronx, New York City, New York"; "Cubao, Quezon City"): the whole, and each part; "Richfield Township" is Richfield
  // (each part but the last, which names the state or region: "Hempstead, New York" is not any place in New York)
  const parts = (city ?? "").split(",");
  for (const c of new Set([plainPlace(city), ...(parts.length > 1 ? parts.slice(0, -1) : parts).map(plainPlace)])) if (c && (inWhere(c) || SAME_PLACES.some((g) => g.includes(c) && g.some(inWhere)))) return true;
  // a place name the site keeps as the venue ("Saint-Tropez", with the department as the city): counted where the box gives it as a place, after its own
  // venue; a venue the box names as its venue says nothing of the city (LG Arena stands in Solihull, the card says Birmingham)
  const places = location.split(",").slice(1).map((x) => foldPlace(x));
  return !!v && places.includes(v);
}
/**
 * Round 267 (the owner's option 2): what kind of place difference a row is. "town": the box names the same venue and only the town differs (the arena in
 * Arlington the card calls Dallas); "broken": the site's own place cannot be right (the city repeats the venue, or is itself a building).
 */
// (not "centre", "park" or "garden": Rockville Centre, Highland Park and Garden City are towns)
const BUILDING = /\b(?:hotel|casino|resort|arena|stadium|bubble|coliseum|colosseum|pavilion|auditorium)\b/;
export function placeKind(venue: string | null | undefined, city: string | null | undefined, boxVenue: string | null | undefined): "town" | "broken" | undefined {
  const v = foldPlace(venue), c = foldPlace(city), bv = foldPlace(boxVenue);
  if (c && (c === v || BUILDING.test(c))) return "broken";
  if (v && bv && v.replace(/ /g, "") === bv.replace(/ /g, "")) return "town";
  return undefined;
}
/**
 * Round 267 (the owner's option 6): a sentence telling a corner retirement: the corner, the trainer, the stool or the towel, and the round just finished
 * (Mayweather v Gatti: "Gatti's trainer and cornerman Buddy McGirt stopped the fight following the sixth round").
 */
export function cornerRetirement(sentence: string): number | null {
  if (!/\b(?:corner(?:man|men)?|trainer|seconds|stool|towel)\b/i.test(sentence)) return null;
  return finishedRound(sentence)?.round ?? null;
}
/** Round 260: a place without the words that only say what kind it is ("Richfield Township", "Village of Hempstead", "City of London"). */
const plainPlace = (s: string | null | undefined) => foldPlace(s).replace(/\b(?:township|town of|village of|city of|borough of|charter township)\b/g, " ").replace(/\s+/g, " ").trim();
/** Round 260: two words one letter apart (a letter changed, added or dropped). */
function oneOff(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, d = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++d > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return d + (a.length - i) + (b.length - j) <= 1;
}
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const foldPlace = (s: string | null | undefined) => (s ?? "").replace(/ł/g, "l").replace(/Ł/g, "L").replace(/ø/g, "o").replace(/ß/g, "ss").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim();
/**
 * Round 255 (the owner's option 4): what the summary box says the site has wrong besides the method: the winner, or the round a stoppage ended in.
 * `fix` is what a correction sends (the winner as red/blue, the round); held and says are shown as "Corrales, round 10".
 */
export interface BoxFinding extends StopFinding { fix: { result?: "red" | "blue"; endRound?: number } }

const surname = (name: string) => name.trim().split(/\s+/).filter((w) => !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(w)).pop() ?? name;
const NTH = `(SELECT COUNT(*) FROM bouts p JOIN events pe ON pe.id = p.event_id WHERE ((p.red_id = b.red_id AND p.blue_id = b.blue_id) OR (p.red_id = b.blue_id AND p.blue_id = b.red_id)) AND COALESCE(p.status, '') <> 'cancelled' AND (pe.date < e.date OR (pe.date = e.date AND p.id <= b.id)))`;
const empty = (): MethodPart => ({ checked: 0, withText: 0, agree: 0, differ: [], agreed: [], bySource: { fighter: 0, fight: 0, list: 0, box: 0 } });

export function checkStoppages(main: DatabaseSync, cacheDir: string): StopReport {
  const has = (table: string, col: string) => (main.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[]).some((c) => c.name === col);
  const bouts = main.prepare(`SELECT b.id, e.date, r.name red, u.name blue, b.method held, r.wikipedia_title rt, u.wikipedia_title ut, ${NTH} nth, ${SAMEYEAR} pairs,
      (SELECT COUNT(*) FROM bouts c WHERE c.event_id = b.event_id AND COALESCE(c.status, '') <> 'cancelled') card,
      CASE WHEN b.winner_id = b.red_id THEN 'red' WHEN b.winner_id = b.blue_id THEN 'blue' END side, b.end_round round,
      ${has("bouts", "title") ? "b.title" : "NULL"} title, ${has("bouts", "weight_class") ? "b.weight_class" : "NULL"} wc, ${has("events", "venue") ? "e.venue" : "NULL"} venue, ${has("events", "city") ? "e.city" : "NULL"} city, ${has("events", "country") ? "e.country" : "NULL"} country
    FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id
    WHERE b.method IS NOT NULL AND COALESCE(b.status, '') <> 'cancelled' AND (r.wikipedia_title IS NOT NULL OR u.wikipedia_title IS NOT NULL OR b.method IN ('KO', 'TKO', 'DQ'))
    ORDER BY e.date`).all() as { id: number; date: string; red: string; blue: string; held: string; rt: string | null; ut: string | null; nth: number; pairs: number; side: "red" | "blue" | null; round: number | null; title: string | null; wc: string | null; venue: string | null; city: string | null; country: string | null; card: number }[];
  const pages = new Map<string, { sentences: string[]; text: string } | null>();
  const read = (file: string) => {
    if (!pages.has(file)) { try { const w = (JSON.parse(fs.readFileSync(file, "utf8")) as { wikitext: string }).wikitext; pages.set(file, { sentences: sentencesOf(w), text: w }); } catch { pages.set(file, null); } }
    return pages.get(file)!;
  };
  const stop = empty(), dq = empty(), boxPart = empty(), titles = empty(), place = empty();
  const setAside: SetAside[] = [];
  const finding = (b: (typeof bouts)[number], says: string, sentence: string, article: string, origin: Origin): StopFinding =>
    ({ boutId: b.id, date: b.date, red: b.red, blue: b.blue, held: b.held, says, sentence: sentence.slice(0, 400), article, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(article)}`, origin });
  const add = (part: MethodPart, f: StopFinding) => { part.withText++; part.bySource[f.origin]++; if (f.says === f.held) { part.agree++; part.agreed.push(f); } else part.differ.push(f); };
  for (const b of bouts) {
    const year = b.date.slice(0, 4);
    const fightPages: { title: string; text: string; sentences: string[] }[] = [];
    for (const { file, article } of fightArticleFiles(cacheDir, b.red, b.blue, b.nth)) {
      const p = read(file);
      if (!p) continue;
      if (aboutThisFight(p.text, b.date, b.red, b.blue, ringNamesOf(main))) { fightPages.push({ title: article, ...p }); continue; } // round 255: by surnames too
      // round 261 (option 3): the box of this date names the two surnames, but a first name does not fit: listed, so a ring name can be seen
      const aside = aboutThisFight(p.text, b.date) ? firstNamesSetAsideWith(p.text, b.red, b.blue, ringNamesOf(main)) : null;
      if (aside && !setAside.some((x) => x.boutId === b.id)) setAside.push({ boutId: b.id, date: b.date, red: b.red, blue: b.blue, box: aside.box, article, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(article)}`, names: aside.names });
    }
    const sources: { title: string; sentences: string[]; names: string[]; origin: Origin; any: boolean }[] = [];
    for (const [t, opp] of [[b.rt, b.blue], [b.ut, b.red]] as const) { if (!t) continue; const p = read(cacheFile(cacheDir, t)); if (p) sources.push({ title: t, sentences: p.sentences, names: [surname(opp)], origin: "fighter", any: false }); }
    for (const p of fightPages) sources.push({ title: p.title, sentences: p.sentences, names: [surname(b.red), surname(b.blue)], origin: "fight", any: true });
    if (!sources.length) continue;
    const box = fightPages.map((p) => ({ p, r: boxResult(p.text, b.red, b.blue) })).find((x) => x.r?.method);
    // round 268 (option 2): the night's row in each fighter's English record table ("RTD | 6 (12)"): shown beside a corner retirement read in the words
    const recordsSay = (bb: typeof b, round: number) => {
      const out: { article: string; says: string; agrees: boolean }[] = [];
      for (const [t, opp] of [[bb.rt, bb.blue], [bb.ut, bb.red]] as const) {
        if (!t) continue;
        const p = read(cacheFile(cacheDir, t)); if (!p) continue;
        const row = parseRecordTable(p.text).find((r) => r.date === bb.date && fold(r.opponent).includes(fold(surname(opp))));
        if (row) out.push({ article: t.replace(/ /g, "_"), says: `${row.method}${row.round ? ` ${row.round}` : ""}`, agrees: row.method === "RTD" && row.round === round });
      }
      return out;
    };
    const loser = b.side === "red" ? b.blue : b.side === "blue" ? b.red : null, loserTitle = b.side === "red" ? b.ut : b.side === "blue" ? b.rt : null;
    const words = (near: typeof stoppageNear | typeof dqNear) => {
      for (const src of sources) for (const s of src.sentences) {
        // a fighter's article tells many fights: the sentence must give the year; the fight's own article is about this fight
        if (!src.any && !s.includes(year)) continue;
        if (!src.any && !dateFits(s, b.date, b.pairs)) continue; // round 255: another fight's date, or the pair's other fight that year
        // round 255 (option 2): in the fight's own article a disqualification must name both (Holyfield v Moorer II was read from Tyson's)
        if (src.any && near === dqNear && !src.names.every((n) => s.includes(n))) continue;
        // round 267 (option 6): a corner retirement told in the words is a retirement, not the stoppage the same sentence may also name ("an automatic TKO")
        // round 268: the fighter who lost (whose corner gave up) must be named, or the article be theirs; production read Klitschko v Charr from a sentence
        // in its article about Klitschko's loss to Byrd ("Klitschko notified his corner … awarding Byrd the win by RTD"). With no winner held, both names.
        if (near === stoppageNear && (loser ? s.includes(surname(loser)) || (!src.any && src.title === loserTitle) : src.names.every((n) => s.includes(n)))) { const round = cornerRetirement(s); if (round) return { says: "RTD", round, sentence: s, article: src.title.replace(/ /g, "_"), origin: src.origin }; }
        const r = src.names.map((n) => near(s, n)).find(Boolean);
        if (r) return { says: r.method as string, round: undefined as number | undefined, sentence: s, article: src.title.replace(/ /g, "_"), origin: src.origin };
      }
      return null;
    };
    // round 262 (the owner's option 2): the different articles giving the same method, the box's article counted once with its own sentences
    const agreeing = (near: typeof stoppageNear | typeof dqNear, says: string, boxArticle: string | null) => {
      const titles = new Set<string>(boxArticle ? [boxArticle] : []);
      for (const src of sources) {
        if (titles.has(src.title.replace(/ /g, "_"))) continue;
        for (const s of src.sentences) {
          if (!src.any && (!s.includes(year) || !dateFits(s, b.date, b.pairs))) continue;
          if (src.any && near === dqNear && !src.names.every((n) => s.includes(n))) continue;
          if (src.names.map((n) => near(s, n)).find(Boolean)?.method === says) { titles.add(src.title.replace(/ /g, "_")); break; }
        }
      }
      return titles.size;
    };
    // KO or TKO: the fights held as either
    if (b.held === "KO" || b.held === "TKO") {
      stop.checked++;
      const fromBox = box && (box.r!.method === "KO" || box.r!.method === "TKO") ? { says: box.r!.method as string, sentence: `result: ${box.r!.line}`, article: box.p.title.replace(/ /g, "_"), origin: "box" as Origin } : null;
      const f = fromBox ?? words(stoppageNear);
      if (f) add(stop, { ...finding(b, f.says, f.sentence, f.article, f.origin), ...("round" in f && typeof f.round === "number" ? { round: f.round, records: recordsSay(b, f.round) } : {}), articles: f.says === "RTD" ? 1 : agreeing(stoppageNear, f.says, fromBox ? fromBox.article : null) });
    }
    // disqualifications: a fight the words say ended in one, held as anything else, and a DQ the summary box gives another way
    dq.checked++;
    const fromBox = box ? { says: box.r!.method === "DQ" ? "DQ" : b.held === "DQ" ? box.r!.method! : null, sentence: `result: ${box.r!.line}`, article: box.p.title.replace(/ /g, "_"), origin: "box" as Origin } : null;
    const f = fromBox?.says ? fromBox : words(dqNear);
    if (f?.says) add(dq, { ...finding(b, f.says, f.sentence, f.article, f.origin), articles: agreeing(dqNear, f.says, fromBox?.says ? fromBox.article : null) });
    // round 255 (option 4): the box's winner, and the round a KO, TKO or DQ ended in (a corner retirement's round is the retirement check's)
    if (box) {
      const x = box.r!;
      const winnerDiffers = !!x.winner && !!b.side && x.winner !== b.side;
      const roundDiffers = STOPPED.has(b.held) && x.round !== null && b.round !== null && x.round !== b.round && (x.method === null || STOPPED.has(x.method));
      if (x.winner || (x.round !== null && STOPPED.has(b.held))) {
        boxPart.checked++;
        const name = (side: "red" | "blue" | null) => (side === "red" ? b.red : side === "blue" ? b.blue : "—");
        const show = (side: "red" | "blue" | null, round: number | null) => `${name(side)}${round !== null && STOPPED.has(b.held) ? `, round ${round}` : ""}`;
        const f: BoxFinding = {
          ...finding(b, "", `result: ${x.line}`, box.p.title.replace(/ /g, "_"), "box"),
          held: show(b.side, b.round), says: show(winnerDiffers ? x.winner : b.side, roundDiffers ? x.round : b.round),
          fix: { ...(winnerDiffers ? { result: x.winner! } : {}), ...(roundDiffers ? { endRound: x.round! } : {}) },
        };
        boxPart.withText++; boxPart.bySource.box++;
        if (winnerDiffers || roundDiffers) boxPart.differ.push(f); else { boxPart.agree++; boxPart.agreed.push(f); }
      }
    }
    // round 256 (options 2 and 4): the titles on the line and the place, from the summary box of an article about this fight; round 257 (options
    // 1-2): each listed row carries what a correction sends. Bodies are compared only where the box names one, a place only where the site has none
    // or its city is nowhere in the box's (a venue's spelling is not compared)
    const boxed = fightPages.find((p) => /\{\{\s*Infobox boxing match/i.test(p.text) && boxIsThisFight(p.text, b.red, b.blue, ringNamesOf(main)));
    if (boxed) {
      const art = boxed.title.replace(/ /g, "_");
      const said = boxField(boxed.text, "titles"), want = bodiesOf(said);
      if (want.length) {
        titles.checked++; titles.withText++; titles.bySource.box++;
        const have = bodiesOf(b.title);
        // round 268 (option 5): the division the box's titles line names, against the fight's: a belt of another division is not filled in by a tick
        const named = noteDivision({ quote: said.replace(/(\p{L})[-‐–](?=\p{L})/gu, "$1 ") } as Parameters<typeof noteDivision>[0]);
        const division = named && named !== "none" ? { box: named, fight: b.wc, match: !b.wc || b.wc === named } : undefined;
        const f = { ...finding(b, want.join(", "), `titles: ${said}`, art, "box"), held: have.length ? have.join(", ") : b.title || "—", set: { title: said }, ...(division ? { division } : {}) };
        // the site keeps one body per fight where the box lists every belt on the line: listed only when the site has none, or one the box does not name
        if (have.length && have.every((x) => want.includes(x))) { titles.agree++; titles.agreed.push(f); } else titles.differ.push(f);
      }
      const loc = boxField(boxed.text, "location");
      if (loc) {
        const p = placeOf(loc);
        place.checked++; place.withText++; place.bySource.box++;
        const show = (...xs: (string | null)[]) => xs.filter(Boolean).join(", ") || "—";
        // round 257: the city as the site keeps it, without the state or nation after it ("Paradise, Nevada" -> Paradise)
        const fix = { venue: p.venue ?? "", city: (p.city ?? "").split(",")[0].trim(), country: isCountry(p.country) ? p.country! : b.country ?? "" };
        const f = { ...finding(b, show(fix.venue, fix.city, fix.country), `location: ${loc}`, art, "box"), held: show(b.venue, b.city, b.country), set: fix, card: b.card };
        // a box often ends with a state, not a country ("Paradise, Nevada"): listed only when the site has no place, or its city is nowhere in the box's
        const known = samePlace(b.city, b.venue, loc);
        if ((!b.city && !b.venue) || (!!b.city && !known)) { const k = placeKind(b.venue, b.city, p.venue); place.differ.push(k ? { ...f, placeKind: k } : f); } else { place.agree++; place.agreed.push(f); }
      }
    }
  }
  return { ...stop, dq, box: boxPart, titles, place, setAside };
}

export const stoppagePath = (accounts: string) => path.join(path.dirname(accounts), "stoppage-check.json");
export function loadStopReport(file: string): StopReport | null {
  try { const r = JSON.parse(fs.readFileSync(file, "utf8")) as StopReport; return r && Array.isArray(r.differ) ? r : null; } catch { return null; }
}

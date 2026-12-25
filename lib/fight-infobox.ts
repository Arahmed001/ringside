const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth"];
const ordinal = (w: string) => ORDINALS.indexOf(w.toLowerCase()) + 1 || null;

/**
 * Round 254 (the owner's option 4): the result line of a fight article's summary box ("{{Infobox boxing match … | result = Corrales wins via 10th round
 * TKO"). Firmer than a sentence in the text: it is the article's own statement of how the fight ended. Read for the method, the round and which fighter
 * won (by surname); null when the box has no result line, or the line says nothing this can read.
 */
export type BoxMethod = "KO" | "TKO" | "RTD" | "DQ" | "UD" | "SD" | "MD" | "D" | "NC";
export interface BoxResult { method: BoxMethod | null; round: number | null; winner: "red" | "blue" | null; line: string }

const METHODS: [RegExp, BoxMethod][] = [
  [/\b(?:TKO|technical knock-?out|stoppage|referee stop\w*)\b/i, "TKO"],
  [/\b(?:RTD|corner retirement|retire[sd]?|retirement)\b/i, "RTD"],
  [/\b(?:DQ|disqualifi\w+)\b/i, "DQ"],
  [/\b(?:KO|knock-?out)\b/i, "KO"],
  [/\b(?:UD|unanimous decision|unanimous)\b/i, "UD"],
  [/\b(?:SD|split decision|split)\b/i, "SD"],
  [/\b(?:MD|majority decision|majority)\b/i, "MD"],
  [/\b(?:no contest|NC)\b/i, "NC"],
  [/\bdraw\b/i, "D"],
];

/** The result line's text, without links, templates or references. */
export function resultLine(wikitext: string): string | null {
  const start = wikitext.search(/\{\{\s*Infobox boxing match/i);
  if (start < 0) return null;
  const m = /\n\s*\|\s*result\s*=\s*([^\n]*)/i.exec(wikitext.slice(start, start + 8000));
  if (!m) return null;
  const line = m[1].replace(/<ref[^>]*\/>|<ref[^>]*>.*?<\/ref>/gi, "").replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1").replace(/\{\{[^}]*\}\}/g, "").replace(/'''?|<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  return line.length >= 4 ? line : null;
}

const surname = (name: string) => name.trim().split(/\s+/).filter((w) => !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(w)).pop() ?? name;

export function boxResult(wikitext: string, red: string, blue: string): BoxResult | null {
  const line = resultLine(wikitext);
  if (!line) return null;
  // the first method named: "wins via 10th round TKO" ("TKO" is checked before "KO", so a technical knockout is not read as a knockout)
  let method: BoxMethod | null = null, at = Infinity;
  for (const [re, m] of METHODS) { const x = re.exec(line); if (x && x.index < at) { at = x.index; method = m; } }
  const r = /\b(\d{1,2})(?:st|nd|rd|th)?[- ]round\b|\bround (\d{1,2})\b|\bR(\d{1,2})\b|\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth)[- ]round\b/i.exec(line);
  const round = r ? (r[1] ?? r[2] ?? r[3] ? Number(r[1] ?? r[2] ?? r[3]) : ordinal(r[4])) : null;
  const rs = surname(red), bs = surname(blue);
  const wins = /\b(?:wins?|won|defeats?|defeated|beats?|retains?|retained)\b/i.exec(line);
  let winner: BoxResult["winner"] = null;
  if (wins && method !== "D" && method !== "NC") {
    const before = line.slice(0, wins.index);
    const named = (s: string) => (s.includes(rs) && !s.includes(bs) ? "red" : s.includes(bs) && !s.includes(rs) ? "blue" : null);
    winner = named(before);
    // round 258 (option 1): "Tyson wins via 1st-round disqualification" in the box read for Jackson v Taylor: a winner named who is neither fighter means
    // the line is another fight's, so nothing is read from it (compared without accents: "Alvarez wins" for Álvarez)
    const f = (x: string) => foldName(x);
    if (!winner && /\p{Lu}/u.test(before) && !f(before).includes(f(rs)) && !f(before).includes(f(bs))) return null;
  }
  if (!method && round === null) return null;
  return { method, round: method === "UD" || method === "SD" || method === "MD" ? null : round, winner, line };
}

/** Round 255: the box's own date ("| fight date = May 7, 2005"), without links or templates; null when it has none. */
export function boxDate(wikitext: string): string | null {
  const start = wikitext.search(/\{\{\s*Infobox boxing match/i);
  if (start < 0) return null;
  const m = /\n\s*\|\s*(?:fight[ _]date|date)\s*=\s*([^\n]*)/i.exec(wikitext.slice(start, start + 8000));
  const v = m?.[1].replace(/<ref[^>]*\/>|<ref[^>]*>.*?<\/ref>/gi, "").replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1").replace(/\{\{[^|}]*\|([^}]*)\}\}/g, (_, x: string) => x.split("|").filter((p) => !/=/.test(p)).join(" ")).trim();
  return v ? v : null;
}

/** Round 258: names compared without accents or case ("Álvarez" = "alvarez", "Łukasz" = "lukasz"). */
const foldName = (s: string | null | undefined) => (s ?? "").replace(/ł/g, "l").replace(/Ł/g, "L").replace(/ø/g, "o").replace(/ß/g, "ss").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim();

/** Round 256: a field of the article's summary box, as plain text. */
export function boxField(w: string, k: string): string {
  const start = w.search(/\{\{\s*Infobox boxing match/i);
  if (start < 0) return "";
  const m = new RegExp(`\\n\\s*\\|\\s*${k}\\s*=\\s*([^\\n]*)`, "i").exec(w.slice(start, start + 8000));
  if (!m) return "";
  // round 257: a box written on one line runs on into the next field ("… lightweight titles|location=Madison Square Garden"): cut there
  // round 260: a line break is a separator ("Mechanics' Pavilion<br>San Francisco" ran together)
  return m[1].replace(/<ref[^>]*\/>/gi, "").replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, "").replace(/\s*<br\s*\/?>\s*|\s*\{\{\s*(?:break|nbsp)\s*\}\}\s*/gi, ", ").replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1").replace(/\{\{[^}]*\}\}|<[^>]+>|'{2,}/g, "").replace(/\s*\|\s*[a-z_][\w ]*=[\s\S]*$/i, "").replace(/\s+/g, " ").trim();
}
/** Round 257: the box is about this fight: its two fighters are the two held (a redirect from an undercard fight to the main event's article is not). */
export function boxIsThisFight(w: string, red: string, blue: string, ringNames?: Set<string>): boolean {
  const one = foldName(boxField(w, "fighter1")), two = foldName(boxField(w, "fighter2"));
  if (!one || !two) return false;
  const r = foldName(surname(red)), b = foldName(surname(blue));
  const has = (x: string, n: string) => ` ${x} `.includes(` ${n} `);
  // round 259 (the owner's option 1): the surname, and the first names where both give some ("KSI vs Jake Paul" is not KSI v Logan Paul)
  const is = (box: string, name: string, sur: string) => has(box, sur) && givenFits(box, foldName(name), sur, ringNames);
  return (is(one, red, r) && is(two, blue, b)) || (is(one, blue, b) && is(two, red, r));
}
const SUFFIX = new Set(["jr", "sr", "ii", "iii", "iv"]);
/**
 * Round 261 (the owner's option 3): the short forms of English first names, which share no three letters with the full one (Bob and Robert
 * Fitzsimmons): each group is one name.
 */
const SHORT_FORMS: string[][] = [["robert", "bob", "bobby", "rob", "robbie"], ["william", "bill", "billy", "will", "willie"], ["james", "jim", "jimmy", "jamie"], ["richard", "dick", "rick", "ricky", "rich"],
  ["edward", "ted", "teddy", "ed", "eddie", "ned"], ["charles", "chuck", "charlie"], ["john", "jack", "johnny", "jackie"], ["henry", "harry", "hank"], ["anthony", "tony"], ["thomas", "tom", "tommy"],
  ["michael", "mike", "mickey", "mick"], ["joseph", "joe", "joey"], ["patrick", "pat", "paddy"], ["francis", "frank", "frankie"], ["lawrence", "larry"], ["alexander", "alex", "sasha"],
  ["daniel", "danny", "dan"], ["samuel", "sam", "sammy"], ["benjamin", "ben", "benny"], ["kenneth", "ken", "kenny"], ["ronald", "ron", "ronnie"], ["donald", "don", "donnie"], ["gerald", "gerry", "jerry"],
  ["timothy", "tim"], ["stephen", "steve", "steven"], ["peter", "pete"], ["leonard", "leon", "len", "lenny"], ["vincent", "vinny", "vince"], ["nicholas", "nick", "nicky"], ["frederick", "fred", "freddie"]];
/**
 * Round 269 (the owner's option 4): ring names that are a fighter's known first name, by surname: "surname|one|other", folded, either way round. Only these
 * listed fighters (the boxes production set aside on 2026-12-25: Pipino Cuevas, James "Buster" Douglas, James "Buddy" McGirt, Juan "John John" Molina, Luis
 * Ramón "Yori Boy" Campas, Ronald "Winky" Wright), never a guess from the letters.
 */
const KNOWN_RING_NAMES = new Set(([["cuevas", "jose", "pipino"], ["douglas", "buster", "james"], ["mcgirt", "buddy", "james"], ["molina", "john", "juan"], ["campas", "yori", "luis"], ["wright", "winky", "ronald"]] as const)
  .flatMap(([s, a, b]) => [`${s}|${a}|${b}`, `${s}|${b}|${a}`]));
export const knownRingName = (sur: string, a: string, b: string) => KNOWN_RING_NAMES.has(`${sur}|${a}|${b}`);
const SHORT = new Map<string, number>(SHORT_FORMS.flatMap((g, i) => g.map((n) => [n, i] as [string, number])));
/** Round 262 (the owner's option 1): first names taught from "Boxes set aside" ("surname|held|box", folded), read from the accounts database by the check. */
let taught = new Set<string>();
export function setFirstNames(rows: { surname: string; held: string; box: string }[]): void { taught = new Set(rows.map((r) => `${r.surname}|${r.held}|${r.box}`)); }
/** The first word of a name other than the surname and a suffix, folded ("Saúl Álvarez" -> saul); "" when there is none. */
export const firstWord = (name: string, sur: string) => foldName(name).split(" ").filter((w) => w && w !== sur && !SUFFIX.has(w) && !sur.split(" ").includes(w))[0] ?? "";
/**
 * Round 259: whether the first names of a box's fighter and the site's fit: either gives none, or one word of each is the same, an initial of the other,
 * or begins the same three letters (Vasiliy and Vasyl Lomachenko, "Sugar Ray Leonard" and Ray Leonard); Jake and Logan Paul do not.
 */
export function givenFits(box: string, name: string, sur: string, ringNames?: Set<string>): boolean {
  const given = (x: string) => x.split(" ").filter((w) => w && w !== sur && !SUFFIX.has(w) && !sur.split(" ").includes(w));
  // a ring name the site keeps as the first name (Canelo Álvarez, whom the boxes call Saúl) says nothing of the box's
  const a = given(box), c = given(name).filter((w) => !ringNames?.has(w));
  if (!a.length || !c.length) return true;
  return a.some((x) => c.some((y) => x === y || (SHORT.has(x) && SHORT.get(x) === SHORT.get(y)) || taught.has(`${sur}|${y}|${x}`) || KNOWN_RING_NAMES.has(`${sur}|${y}|${x}`) || (x.length === 1 && y.startsWith(x)) || (y.length === 1 && x.startsWith(y)) || (x.length >= 3 && y.length >= 3 && x.slice(0, 3) === y.slice(0, 3))));
}
/**
 * Round 258 (the owner's option 1): the box names two fighters and they are not this fight's. An undercard fight with no article of its own has its title
 * redirected to the main event's (Tucker v Douglas read "Tyson wins via 6th-round TKO"), so every reader of a fight article leaves such a page alone. A box
 * without both fighters' names is not judged here.
 */
export function boxNamesOthers(w: string, red: string, blue: string, ringNames?: Set<string>): boolean {
  if (!/\{\{\s*Infobox boxing match/i.test(w)) return false;
  const one = foldName(boxField(w, "fighter1")), two = foldName(boxField(w, "fighter2"));
  if (!one || !two) return false;
  return !boxIsThisFight(w, red, blue, ringNames);
}

/** Round 259: the nicknames the site keeps as a fighter's first name ("Canelo" of Canelo Álvarez), folded; read once per database. */
const ringCache = new WeakMap<object, Set<string>>();
export function ringNamesOf(main: { prepare(sql: string): { all(): unknown[] } }): Set<string> {
  let s = ringCache.get(main);
  if (s) return s;
  s = new Set<string>();
  try {
    for (const r of main.prepare("SELECT name, nickname FROM boxers WHERE nickname IS NOT NULL AND nickname <> ''").all() as { name: string; nickname: string }[]) {
      const n = foldName(r.nickname);
      if (n && !n.includes(" ") && foldName(r.name).startsWith(n + " ")) s.add(n);
    }
  } catch { /* a database without nicknames */ }
  ringCache.set(main, s);
  return s;
}
/**
 * Round 261 (the owner's option 3): the box names this fight's two surnames, but a first name does not fit, so its fight is set aside (KSI v Jake Paul for
 * KSI v Logan Paul; or a ring name the site does not keep). The box's two fighters ("Jake Paul v KSI"), or null when the box is read or names others.
 */
export function firstNamesSetAside(w: string, red: string, blue: string, ringNames?: Set<string>): string | null {
  return firstNamesSetAsideWith(w, red, blue, ringNames)?.box ?? null;
}
/** Round 262: the same, with the fighters whose first name does not fit: the name held, the surname and both first words (folded), for teaching. */
export interface MisfitName { fighter: string; surname: string; held: string; box: string }
export function firstNamesSetAsideWith(w: string, red: string, blue: string, ringNames?: Set<string>): { box: string; names: MisfitName[] } | null {
  if (!/\{\{\s*Infobox boxing match/i.test(w)) return null;
  const rawOne = boxField(w, "fighter1"), rawTwo = boxField(w, "fighter2");
  const one = foldName(rawOne), two = foldName(rawTwo);
  if (!one || !two || boxIsThisFight(w, red, blue, ringNames)) return null;
  const r = foldName(surname(red)), b = foldName(surname(blue));
  const has = (x: string, n: string) => ` ${x} `.includes(` ${n} `);
  const straight = has(one, r) && has(two, b);
  if (!straight && !(has(one, b) && has(two, r))) return null;
  const pairs: [string, string, string][] = straight ? [[red, one, r], [blue, two, b]] : [[red, two, r], [blue, one, b]];
  const names = pairs.filter(([name, box, sur]) => !givenFits(box, foldName(name), sur, ringNames)).map(([name, box, sur]) => ({ fighter: name, surname: sur, held: firstWord(name, sur), box: firstWord(box, sur) }))
    .filter((n) => n.held && n.box);
  return { box: `${rawOne} v ${rawTwo}`, names };
}

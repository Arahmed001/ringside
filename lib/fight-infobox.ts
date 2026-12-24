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

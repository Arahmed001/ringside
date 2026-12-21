import { cleanName } from "./weighins";

/**
 * Fight results as boxing sites print them for a whole card:
 *
 *   Filip Hrgovic def. Moses Itauma by TKO (R9, 2:27)
 *   Sam Noakes def. Denys Berinchyk by unanimous decision (100-90, 99-91, 98-92)
 *   Arbnor Jashari def. Numan Hussain by points (59-55)
 *   Josh Taylor and Jack Catterall fought to a split draw
 *
 * A line is read only when its method can be told exactly: "by decision" with no scores could be unanimous or split, so it is not read.
 */
export interface ResultLine { winner: string | null; loser: string | null; draw: [string, string] | null; method: string; round: number | null; line: string }

const ORD: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12 };

const stripRecord = (s: string) => s.replace(/\s*\(\s*\d+-\d+[^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();

/** The method a phrase states, or null when it cannot be told exactly. */
export function methodOf(phrase: string): string | null {
  const p = phrase.toLowerCase();
  // round 234: "by Technical Unanimous Decision" (Powar v Miller) was read as a full-distance UD; a technical decision ends early whichever way the cards split
  if (/technical (?:(?:unanimous|split|majority) )?decision/.test(p)) return "TD";
  if (/\b(dq|disqualification|disqualified)\b/.test(p)) return "DQ";
  if (/\b(rtd|corner retirement|retirement|retired)\b/.test(p)) return "RTD";
  if (/\b(tko|technical knockout|stoppage|stopped|referee stoppage)\b/.test(p)) return "TKO";
  if (/\b(ko|knockout|knocked out)\b/.test(p)) return "KO";
  if (/\bunanimous\b/.test(p)) return "UD";
  if (/\bsplit\b/.test(p)) return "SD";
  if (/\bmajority\b/.test(p)) return "MD";
  const cards = [...p.matchAll(/\b(\d{2,3})\s*[-–]\s*(\d{2,3})\b/g)].map((m) => [Number(m[1]), Number(m[2])]);
  if (/\b(points|decision|pts)\b/.test(p) && cards.length) {
    const lost = cards.filter(([a, b]) => a < b).length, even = cards.filter(([a, b]) => a === b).length;
    if (cards.length === 3) return lost === 1 ? "SD" : even === 1 && lost === 0 ? "MD" : lost === 0 && even === 0 ? "UD" : null;
    return lost === 0 && even === 0 ? "UD" : null; // a single card (a referee's decision, as in Britain) is how the vendor records PTS: UD
  }
  if (/\bpoints\b/.test(p)) return "UD";
  return null;
}

export function roundOf(phrase: string): number | null {
  const m = phrase.match(/\bR(?:d|ound)?\.?\s*(\d{1,2})\b/i) ?? phrase.match(/\bround\s+(\d{1,2})\b/i);
  if (m) return Number(m[1]);
  const n = phrase.match(/\b(\d{1,2})(?:st|nd|rd|th)[\s-]round\b/i);
  if (n) return Number(n[1]);
  const o = phrase.toLowerCase().match(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)[\s-]round\b/);
  return o ? ORD[o[1]] : null;
}

const WIN = /^(.{3,80}?)\s+(?:def\.?|defeats|defeated|beat|beats)\s+(.{3,80}?)\s+(?:by|via)\s+(.{2,140})$/i;
const DRAW = /^(.{3,80}?)\s+(?:and|vs\.?|v\.?)\s+(.{3,80}?)\s+(?:fought to|battled to|boxed to|ended in|ends in|end in|settled for|drew)\s*(?:an?\s+)?((?:split|majority|unanimous|technical)?\s*draw)\b/i;

export function parseResultLines(text: string): ResultLine[] {
  const out: ResultLine[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s*\|\s*Watch video\s*$/i, "").trim();
    if (line.length > 250 || line.length < 12) continue;
    const w = line.match(WIN);
    if (w) {
      const a = cleanName(stripRecord(w[1])), b = cleanName(stripRecord(w[2]));
      const method = methodOf(w[3]);
      if (!a || !b || !method) continue;
      const stoppage = !["UD", "SD", "MD"].includes(method);
      out.push({ winner: a, loser: b, draw: null, method, round: stoppage ? roundOf(w[3]) : null, line });
      continue;
    }
    const d = line.match(DRAW);
    if (d) {
      const a = cleanName(stripRecord(d[1])), b = cleanName(stripRecord(d[2]));
      if (a && b && !/technical/i.test(d[3])) out.push({ winner: null, loser: null, draw: [a, b], method: "DRAW", round: null, line });
    }
  }
  return out;
}

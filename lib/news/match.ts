import type { World } from "../world";
import { normalize } from "../fighter-search";
import { wordsOf } from "../fuzzy";
import { memo } from "../memo";
import type { NewsItem } from "./store";

/**
 * Which fighters a headline is about: a fighter is named when their whole name (two words or more) appears in the title or excerpt, as whole words. Only a name that is
 * one fighter's in the whole league counts (two "Jose Hernandez" are nobody's), and the fighter must have fought at least three times, so a stranger who shares a famous
 * man's name is not credited with his headlines. Some headlines name the wrong man this way and fewer miss the right one: it errs towards saying nothing.
 * Two near forms count too (round 204), under the same rules: a nickname in quotes between the names ("Floyd “Kid Austin” Schofield" is Floyd Schofield),
 * and a name written without the suffix the league gives it ("Vergil Ortiz" for Vergil Ortiz Jr.) when no other fighter has the shorter name, whole or suffixed,
 * and the same text names, by the rules above, a man he has fought or is booked to fight: the shorter name is often a famous father's (Julio César Chávez,
 * whose son is in the league and who is not) or a common one (Joe Smith), so it is taken only with an opponent beside it.
 */
export const MIN_FIGHTS = 3;

const SUFFIX = new Set(["jr", "sr", "ii", "iii", "iv"]);

type Index = { whole: Map<string, number>; short: Map<string, number> };
const nameIndex = (w: World): Index => memo(w, "newsNameIndex", () => {
  const count = new Map<string, number>(), who = new Map<string, number>(), short = new Map<string, { id: number; full: string }[]>();
  for (const b of w.boxers) {
    const parts = wordsOf(normalize(b.name)), k = parts.join(" ");
    if (parts.length < 2) continue;
    count.set(k, (count.get(k) ?? 0) + 1);
    if (b.bouts >= MIN_FIGHTS) who.set(k, b.id);
    if (parts.length >= 3 && SUFFIX.has(parts[parts.length - 1])) { const s = parts.slice(0, -1).join(" "); (short.get(s) ?? short.set(s, []).get(s)!).push({ id: b.id, full: k }); }
  }
  const m = new Map<string, number>();
  for (const [k, id] of who) if (count.get(k) === 1) m.set(k, id);
  // the name without its suffix: one suffixed fighter's only (not a Jr. and a Sr.), nobody's whole name (the father "Julio Cesar Chavez" keeps his own),
  // and only for a fighter whose whole name counts
  const s2 = new Map<string, number>();
  for (const [s, list] of short) if (list.length === 1 && !count.has(s) && m.get(list[0].full) === list[0].id) s2.set(s, list[0].id);
  return { whole: m, short: s2 };
});

/** Fighter id -> everyone he has fought or is booked to fight. */
const opponents = (w: World): Map<number, Set<number>> => memo(w, "newsOpponents", () => {
  const o = new Map<number, Set<number>>();
  const add = (a: number, b: number) => (o.get(a) ?? o.set(a, new Set()).get(a)!).add(b);
  for (const b of w.bouts ?? []) { add(b.redId, b.blueId); add(b.blueId, b.redId); }
  return o;
});

/** A nickname in quotes between two words, taken out: "Jesse 'Bam' Rodriguez" reads "Jesse Rodriguez". In straight single quotes only capitalised words (not an apostrophe). */
const QUOTED_NICKNAME = /(?<=\p{L}\.?)\s+(?:"[^"\n]{1,40}"|“[^”\n]{1,40}”|‘[^’\n]{1,40}’|'\p{Lu}[\p{L}.-]*(?: \p{Lu}[\p{L}.-]*){0,3}')\s+(?=\p{L})/gu;
export const withoutNicknames = (text: string): string => text.replace(QUOTED_NICKNAME, " ");

const namesIn = (idx: Map<string, number>, text: string, seen: number[]): void => {
  const words = wordsOf(normalize(text));
  for (let i = 0; i < words.length; i++) {
    for (let n = Math.min(5, words.length - i); n >= 2; n--) {
      const id = idx.get(words.slice(i, i + n).join(" "));
      if (id !== undefined) { if (!seen.includes(id)) seen.push(id); i += n - 1; break; }
    }
  }
};

/** The fighters named in a piece of text (ids, in order of appearance; one named only with a quoted nickname inside, or without his suffix, comes after). */
export function fightersIn(w: World, text: string): number[] {
  const idx = nameIndex(w), seen: number[] = [];
  namesIn(idx.whole, text, seen);
  const bare = withoutNicknames(text);
  if (bare !== text) namesIn(idx.whole, bare, seen);
  if (idx.short.size && seen.length) {
    const maybe: number[] = [];
    namesIn(idx.short, bare, maybe);
    const opp = opponents(w);
    for (const id of maybe) if (!seen.includes(id) && seen.some((x) => opp.get(id)?.has(x))) seen.push(id);
  }
  return seen;
}

/** boxer id -> the headlines that name them, newest first (items arrive newest first). */
export function newsByFighter(w: World, items: NewsItem[]): Map<number, NewsItem[]> {
  const out = new Map<number, NewsItem[]>();
  for (const it of items) for (const id of fightersIn(w, `${it.title}. ${it.snippet}`)) (out.get(id) ?? out.set(id, []).get(id)!).push(it);
  return out;
}

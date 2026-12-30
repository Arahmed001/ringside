/**
 * The main event of a card, by its name (round 217). The vendor's feed has no card order: a bout's `position` is the order the fights came back in, and the
 * highest is shown as the main event. On 1,311 of the 3,916 cards named "X vs. Y" that was another fight ("De La Hoya vs. Gonzalez" headed by a Mayweather
 * undercard bout; "Cacace vs. Ball" by Turner vs McKenna). When exactly one live fight on the card is between the two boxers the name gives, it goes first;
 * otherwise the order is left as it was (two fights between Hernandezes: not guessed).
 */
const SUFFIX = /^(jr\.?|sr\.?|ii|iii|iv)$/i;
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
function surname(name: string): string {
  const w = name.trim().split(/\s+/);
  while (w.length > 1 && SUFFIX.test(w[w.length - 1])) w.pop();
  return fold(w[w.length - 1] ?? "");
}
/** Any of a boxer's names on the card: his name, an alias, or the last word of his nickname ("Fury vs Hammer": Christian Ciocan, "The Hammer"; round 218). */
export const anyInName = (words: Set<string>, eventName: string, names: string | string[] | undefined) =>
  (Array.isArray(names) ? names : [names ?? ""]).some((n) => n && inName(words, eventName, n));
const inName = (words: Set<string>, eventName: string, boxer: string) => {
  const s = surname(boxer);
  if (s.length > 1 && (/^[\p{L}]+$/u.test(s) ? words.has(s) : fold(eventName).includes(s))) return true;
  // a surname of two words written as one on the card ("Ahmed El Biali" on "Elbiali vs. Pascal")
  const w = fold(boxer).replace(/\b(jr|sr|ii|iii|iv)\.?$/i, "").trim().split(/\s+/);
  if (w.length >= 3 && words.has(w[w.length - 2] + w[w.length - 1])) return true;
  // a full Spanish name, the father's surname before the mother's (Jeison Manuel Rosario Bastardo on "Williams vs. Rosario"; round 316)
  return w.length >= 4 && w[w.length - 2].length > 3 && words.has(w[w.length - 2]);
};

/** A card name of the form "X vs. Y" (with anything after it: "Cacace vs. Ball: Weight for It"). */
export const namesAFight = (eventName: string) => /\bvs?\b\.?/i.test(eventName);
/** The live fights on a card between the two boxers its name gives (none when the name gives no fight, or that fight is not held). */
export function namedBouts<B extends { status?: string | null; redId: number; blueId: number }>(eventName: string, bouts: B[], nameOf: (id: number) => string | string[] | undefined): B[] {
  if (!namesAFight(eventName)) return [];
  const words = new Set(fold(eventName).match(/\p{L}+/gu) ?? []);
  return bouts.filter((b) => b.status !== "cancelled" && anyInName(words, eventName, nameOf(b.redId)) && anyInName(words, eventName, nameOf(b.blueId)));
}

export function headlineFirst<B extends { status?: string | null; redId: number; blueId: number }>(eventName: string, bouts: B[], nameOf: (id: number) => string | string[] | undefined): B[] {
  if (bouts.length < 2 || !namesAFight(eventName)) return bouts;
  const hits = namedBouts(eventName, bouts, nameOf);
  if (hits.length !== 1 || hits[0] === bouts.find((b) => b.status !== "cancelled")) return bouts;
  return [hits[0], ...bouts.filter((b) => b !== hits[0])];
}

/** A boxer's names for matching a card's name: name, aliases, and a nickname (a name, not "The Hammer" whole: its last word). */
export function namesOf(b: { name: string; aliases?: string[]; nickname?: string | null } | undefined): string[] {
  if (!b) return [];
  const nick = b.nickname?.trim().split(/\s+/).pop();
  return [b.name, ...(b.aliases ?? []), ...(nick && nick.length > 2 ? [nick] : [])];
}

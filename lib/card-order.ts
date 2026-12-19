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
const inName = (words: Set<string>, eventName: string, boxer: string) => {
  const s = surname(boxer);
  return s.length > 1 && (/^[\p{L}]+$/u.test(s) ? words.has(s) : fold(eventName).includes(s));
};

export function headlineFirst<B extends { status?: string | null; redId: number; blueId: number }>(eventName: string, bouts: B[], nameOf: (id: number) => string | undefined): B[] {
  if (bouts.length < 2 || !/\bvs?\b\.?/i.test(eventName)) return bouts;
  const words = new Set(fold(eventName).match(/\p{L}+/gu) ?? []);
  const hits = bouts.filter((b) => b.status !== "cancelled" && inName(words, eventName, nameOf(b.redId) ?? "") && inName(words, eventName, nameOf(b.blueId) ?? ""));
  if (hits.length !== 1 || hits[0] === bouts.find((b) => b.status !== "cancelled")) return bouts;
  return [hits[0], ...bouts.filter((b) => b !== hits[0])];
}

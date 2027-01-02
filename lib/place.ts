import { canonicalCountry, countryCode } from "./format";
import { countryOfText, isRegion } from "./providers/boxing-data-api";

/** Round 256: moved from lib/watch/history.ts (round 234), so the method check reads a place without loading the watcher. */
const COUNTRY: Record<string, string> = { US: "United States", "U.S.": "United States", USA: "United States", "United States of America": "United States", UK: "United Kingdom", "U.K.": "United Kingdom" };
/** Words that make a part a building, not a town: with two parts only ("York Hall, London") they tell a venue and its town from a town and its country. */
const VENUE = /(?:halle|hallen)\b|\b(arena|hall|hala|salle|sala|stade|palais|amphitheatre|amfiteatr|colosseum|dwór|school|university|college|ground|mgm|gym|gymnasium|casino|cent(?:er|re)|complex|stadium|hotel|resort|coliseum|coliseo|palace|palacio|garden|gardens|theat(?:er|re)|auditorium|auditorio|ballroom|club|dome|armory|forum|park|pavilion|plaza|gimnasio|estadio|horizon)\b/i;
/** Countries that are no more, which the country list has no code for; a card held there keeps the name the article gives. */
const PAST = new Set(["soviet union", "ussr", "west germany", "east germany", "yugoslavia", "czechoslovakia", "rhodesia", "zaire", "serbia and montenegro"]);

/** Round 354: whether a card's country is a country (and not a state, a province or a town read as one). */
export const isCountry = (c: string): boolean => !isRegion(c) && (!!countryCode(c) || PAST.has(c.trim().toLowerCase()) || countryOfText(c) !== null || /^georgia$/i.test(c.trim()));

/**
 * A location cell read into venue, city and country: "Las Vegas Hilton, Winchester, Nevada, US" -> Las Vegas Hilton / Winchester, Nevada / United States.
 * Round 354: the last part is not always a country. "Mandalay Bay, Las Vegas, Nevada" ends with a state: the country is the United States and the state stays
 * with the town. "Government Complex, Lusaka" ends with a town: the country is not told (null), and lib/card-places.ts may take it from the town's other cards.
 */
export function placeOf(location: string | undefined): { venue: string | null; city: string | null; country: string | null } {
  const parts = (location ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (!parts.length) return { venue: null, city: null, country: null };
  if (parts.length === 1) return { venue: null, city: parts[0], country: null };
  const last = parts.at(-1)!;
  const told = COUNTRY[last] ?? (isCountry(last) ? canonicalCountry(last) : null);
  const country = told ?? countryOfText(last), rest = told ? parts.slice(0, -1) : parts;
  if (rest.length === 1) return { venue: null, city: rest[0], country };
  if (!told && rest.length === 2 && !VENUE.test(rest[0])) return { venue: null, city: rest.join(", "), country };
  return { venue: rest[0], city: rest.slice(1).join(", "), country };
}

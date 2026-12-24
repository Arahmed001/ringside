/** Round 256: moved from lib/watch/history.ts (round 234), so the method check reads a place without loading the watcher. */
const COUNTRY: Record<string, string> = { US: "United States", "U.S.": "United States", USA: "United States", "United States of America": "United States", UK: "United Kingdom", "U.K.": "United Kingdom" };
/** A location cell read into venue, city and country: "Las Vegas Hilton, Winchester, Nevada, US" -> Las Vegas Hilton / Winchester, Nevada / United States. */
export function placeOf(location: string | undefined): { venue: string | null; city: string | null; country: string | null } {
  const parts = (location ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (!parts.length) return { venue: null, city: null, country: null };
  const country = parts.length > 1 ? COUNTRY[parts.at(-1)!] ?? parts.at(-1)! : null;
  const rest = parts.length > 1 ? parts.slice(0, -1) : parts;
  if (rest.length === 1) return { venue: null, city: rest[0], country };
  return { venue: rest[0], city: rest.slice(1).join(", "), country };
}


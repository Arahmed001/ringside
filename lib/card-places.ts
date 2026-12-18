import type { DatabaseSync } from "node:sqlite";
import { placeOnly } from "./providers/boxing-data-api";

export interface CardPlaced { id: number; name: string; from: string; city: string; country: string; how: "text" | "city" }

/** A city lends its country to a card only when it has at least this many other cards with a country, and this share of them agree. */
const MIN_CARDS = 5, MIN_SHARE = 0.95;

/**
 * Cards stored with the country "Unknown" (the supplier wrote their place in one piece, "Mexico" or "Las Vegas", with no comma). Each is placed from what its own
 * text names (see `placeOnly`), else from its city when other cards in that city all but agree on a country (Las Vegas: 306 in the United States).
 * Anything else stays "Unknown". Runs after every load and in `npm run fight-corrections`, so a card the supplier sends again is placed again.
 */
export function placeStoredCards(db: DatabaseSync): CardPlaced[] {
  const unknown = db.prepare("SELECT id, name, city FROM events WHERE country = 'Unknown' AND city IS NOT NULL AND trim(city) <> ''").all() as { id: number; name: string; city: string }[];
  if (!unknown.length) return [];
  const byCity = new Map<string, Map<string, number>>();
  for (const r of db.prepare("SELECT lower(trim(city)) city, country, count(*) n FROM events WHERE country IS NOT NULL AND country <> 'Unknown' GROUP BY 1, 2").all() as { city: string; country: string; n: number }[]) {
    const m = byCity.get(r.city) ?? new Map<string, number>(); m.set(r.country, r.n); byCity.set(r.city, m);
  }
  const lent = (city: string): string | null => {
    const m = byCity.get(city.trim().toLowerCase());
    if (!m) return null;
    const total = [...m.values()].reduce((a, b) => a + b, 0), [top, n] = [...m].sort((a, b) => b[1] - a[1])[0];
    return total >= MIN_CARDS && n / total >= MIN_SHARE ? top : null;
  };
  const out: CardPlaced[] = [];
  const set = db.prepare("UPDATE events SET city = ?, country = ? WHERE id = ?");
  for (const e of unknown) {
    const p = placeOnly(e.city);
    const placed = p ? { ...p, how: "text" as const } : (() => { const c = lent(e.city); return c ? { city: e.city, country: c, how: "city" as const } : null; })();
    if (!placed) continue;
    set.run(placed.city, placed.country, e.id);
    out.push({ id: e.id, name: e.name, from: e.city, ...placed });
  }
  return out;
}

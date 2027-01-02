import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isCountry, placeOf } from "./place";
import { placeOnly } from "./providers/boxing-data-api";

export interface CardPlaced { id: number; name: string; from: string; city: string; country: string; how: "text" | "city" }

/** A city lends its country to a card only when it has at least this many other cards with a country, and this share of them agree. */
const MIN_CARDS = 5, MIN_SHARE = 0.95;

/**
 * Cards stored with the country "Unknown" (the supplier wrote their place in one piece, "Mexico" or "Las Vegas", with no comma). Each is placed from what its own
 * text names (see `placeOnly`), else from its city when other cards in that city all but agree on a country (Las Vegas: 306 in the United States).
 * Anything else stays "Unknown". Round 354: a card from Wikipedia whose article names only the town ("Government Complex, Lusaka") is placed the same way. Runs after every load and in `npm run fight-corrections`, so a card the supplier sends again is placed again.
 */
export function placeStoredCards(db: DatabaseSync): CardPlaced[] {
  const unknown = db.prepare("SELECT id, name, city FROM events WHERE (country = 'Unknown' OR (country IS NULL AND external_id LIKE 'wikipedia:event:%')) AND city IS NOT NULL AND trim(city) <> ''").all() as { id: number; name: string; city: string }[];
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

export interface PlaceReread { id: number; name: string; from: string; to: string }

/**
 * Round 354: cards written from Wikipedia before `placeOf` knew a state or a town from a country ("Las Vegas" in the country "Nevada", "Government Complex" in
 * the country "Lusaka") are read again from what is stored. Only a card whose country is not one; the town's country, when still not told, comes from
 * `placeStoredCards`, which runs next. Runs after every load, in `npm run fight-corrections` and after approved fights are put back.
 */
export function rereadWikiPlaces(db: DatabaseSync): PlaceReread[] {
  const rows = db.prepare("SELECT id, name, venue, city, country FROM events WHERE external_id LIKE 'wikipedia:event:%' AND country IS NOT NULL AND country <> 'Unknown'")
    .all() as { id: number; name: string; venue: string | null; city: string | null; country: string }[];
  const set = db.prepare("UPDATE events SET venue = ?, city = ?, country = ? WHERE id = ?");
  const out: PlaceReread[] = [];
  for (const e of rows) {
    if (isCountry(e.country)) continue;
    const was = [e.venue, e.city, e.country].filter(Boolean).join(", "), p = placeOf(was);
    set.run(p.venue, p.city, p.country, e.id);
    out.push({ id: e.id, name: e.name, from: was, to: `${p.venue ?? "no venue"} / ${p.city} / ${p.country ?? "country not told"}` });
  }
  return out;
}

/**
 * Round 307 (the owner's option 1, 2026-12-29): cards the supplier gives a wrong country of a kind a rule can settle. Runs after every load and in
 * `npm run fight-corrections`, so a card the supplier sends again is put right again.
 * - "Georgia" for a city of the US state (State Farm Arena, Atlanta): the United States, only for the cities named below (never Tbilisi or Batumi).
 * - A two-letter code for the country ("MX", "CA", "SC"): the country the code names, or the United States when it is a US state's code too ("CA"
 *   California or Canada, "SC" South Carolina or Seychelles); when it could be either, the one the city's other cards name, and only when they name
 *   one of them and not the other. Anything else is left as it is.
 */
const US_GEORGIA_CITIES = new Set(["atlanta", "augusta", "athens", "savannah", "columbus", "macon", "albany", "valdosta", "warner robins", "rome", "gainesville",
  "dalton", "marietta", "smyrna", "kennesaw", "alpharetta", "roswell", "sandy springs", "duluth", "lawrenceville", "norcross", "decatur", "east point",
  "college park", "jonesboro", "morrow", "riverdale", "douglasville", "woodbury", "stone mountain", "lithonia", "conyers", "mcdonough", "fayetteville",
  "peachtree city", "newnan", "carrollton", "canton", "cumming", "buford", "snellville", "tucker", "brookhaven", "dunwoody", "chamblee", "union city",
  "fairburn", "stockbridge", "hampton", "griffin", "lagrange", "brunswick", "statesboro", "milledgeville", "thomasville", "tifton", "hinesville",
  "kingsland", "evans", "martinez", "grovetown", "pooler"]);
const US_STATE_CODES = new Set(("AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD " +
  "TN TX UT VT VA WA WV WI WY DC PR").split(" "));
const regionName = (code: string): string | null => {
  try { const n = new Intl.DisplayNames(["en"], { type: "region" }).of(code); return n && n !== code ? n : null; } catch { return null; }
};

export interface CountryFixed { id: number; name: string; city: string; from: string; country: string }

export function fixCardCountries(db: DatabaseSync): CountryFixed[] {
  const rows = db.prepare(`SELECT id, name, city, country FROM events WHERE city IS NOT NULL AND (country = 'Georgia' OR (length(country) = 2 AND country = upper(country)) OR country IN ('US', 'USA'))`)
    .all() as { id: number; name: string; city: string; country: string }[];
  if (!rows.length) return [];
  const others = db.prepare("SELECT country, count(*) n FROM events WHERE lower(trim(city)) = ? AND id <> ? AND country = ? GROUP BY country");
  const named = (city: string, id: number, country: string) => ((others.get(city.trim().toLowerCase(), id, country) as { n: number } | undefined)?.n ?? 0) > 0;
  const out: CountryFixed[] = [];
  const set = db.prepare("UPDATE events SET country = ? WHERE id = ? AND country = ?");
  for (const e of rows) {
    let to: string | null = null;
    if (e.country === "Georgia") to = US_GEORGIA_CITIES.has(e.city.trim().toLowerCase()) ? "United States" : null;
    else if (e.country === "US" || e.country === "USA") to = "United States";
    else {
      const iso = regionName(e.country), state = US_STATE_CODES.has(e.country) ? "United States" : null;
      const candidates = [...new Set([iso, state].filter((x): x is string => !!x))];
      if (candidates.length === 1) to = candidates[0];
      else if (candidates.length > 1) { const said = candidates.filter((c) => named(e.city, e.id, c)); to = said.length === 1 ? said[0] : null; }
    }
    if (!to || to === e.country) continue;
    set.run(to, e.id, e.country);
    out.push({ id: e.id, name: e.name, city: e.city, from: e.country, country: to });
  }
  return out;
}

/**
 * Round 308 (the owner's option 1, 2026-12-29): the supplier's older cards say "United Kingdom" where its newer ones name the nation (Bethnal Green:
 * 115 cards "United Kingdom", 75 "England"). A "United Kingdom" card goes to England, Scotland, Wales or Northern Ireland when its city's other cards
 * name that nation at least twice and no other nation; anything else stays "United Kingdom" (lib/format.ts `inCountry` keeps it on the United
 * Kingdom's page either way). Fighters are never moved: a fighter's country is not read from where they box. Runs after every load and in
 * `npm run fight-corrections`.
 */
const NATIONS = ["England", "Scotland", "Wales", "Northern Ireland"] as const;
const MIN_NATION_CARDS = 2;
export interface NationPlaced { id: number; name: string; city: string; nation: string }

export function placeUkNations(db: DatabaseSync): NationPlaced[] {
  const rows = db.prepare("SELECT id, name, city FROM events WHERE country = 'United Kingdom' AND city IS NOT NULL AND trim(city) <> ''").all() as { id: number; name: string; city: string }[];
  if (!rows.length) return [];
  const byCity = new Map<string, Map<string, number>>();
  for (const r of db.prepare(`SELECT lower(trim(city)) city, country, count(*) n FROM events WHERE country IN (${NATIONS.map(() => "?").join(", ")}) GROUP BY 1, 2`).all(...NATIONS) as { city: string; country: string; n: number }[]) {
    const m = byCity.get(r.city) ?? new Map<string, number>(); m.set(r.country, r.n); byCity.set(r.city, m);
  }
  const out: NationPlaced[] = [];
  const set = db.prepare("UPDATE events SET country = ? WHERE id = ? AND country = 'United Kingdom'");
  for (const e of rows) {
    const m = byCity.get(e.city.trim().toLowerCase());
    if (!m || m.size !== 1) continue;
    const [nation, n] = [...m][0];
    if (n < MIN_NATION_CARDS) continue;
    set.run(nation, e.id);
    out.push({ id: e.id, name: e.name, city: e.city, nation });
  }
  return out;
}

/**
 * Round 309 (the owner's option 1, 2026-12-29): British places the city rule above cannot settle, from a committed list
 * (data/corrections/uk-places.json): a venue given as the city ("The O2 Arena": Greenwich, England) or a town with too few other cards (Wakefield:
 * England), and two cards the supplier put in the United Kingdom that are not there (Detroit; the Prudential Center, Newark). Only a card held in the
 * "United Kingdom" is touched, so the list never moves a card the supplier placed itself. Runs before `placeUkNations`, after every load and in
 * `npm run fight-corrections`.
 */
export interface UkPlace { held: string; city?: string; country: string; source: string }
export const ukPlacesFile = () => path.join(/* turbopackIgnore: true */ process.cwd(), "data", "corrections", "uk-places.json");
export function loadUkPlaces(file = ukPlacesFile()): UkPlace[] {
  if (!fs.existsSync(file)) return [];
  const doc = JSON.parse(fs.readFileSync(file, "utf8")) as { places?: UkPlace[] };
  const list = doc.places ?? [];
  list.forEach((p, i) => {
    if (typeof p.held !== "string" || !p.held.trim() || typeof p.country !== "string" || !p.country.trim() || (p.city !== undefined && (typeof p.city !== "string" || !p.city.trim())) || !/^https:\/\//.test(p.source ?? ""))
      throw new Error(`${file}: place ${i + 1} needs held, country and an https source (city when given)`);
  });
  return list;
}
export interface ListedPlaced { id: number; name: string; from: string; city: string; country: string }

export function placeListedUkCards(db: DatabaseSync, list: UkPlace[] = loadUkPlaces()): ListedPlaced[] {
  if (!list.length) return [];
  const byName = new Map(list.map((p) => [p.held.trim().toLowerCase(), p]));
  const rows = db.prepare("SELECT id, name, city FROM events WHERE country = 'United Kingdom' AND city IS NOT NULL").all() as { id: number; name: string; city: string }[];
  const set = db.prepare("UPDATE events SET city = ?, country = ? WHERE id = ? AND country = 'United Kingdom'");
  const out: ListedPlaced[] = [];
  for (const e of rows) {
    const p = byName.get(e.city.trim().toLowerCase());
    if (!p) continue;
    const city = p.city ?? e.city;
    set.run(city, p.country, e.id);
    out.push({ id: e.id, name: e.name, from: e.city, city, country: p.country });
  }
  return out;
}

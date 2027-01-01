import type { DatabaseSync } from "node:sqlite";
import { slugify } from "./slug";

/** Where a person the site did not know comes from: the people of the trainers' reader use the same form ("wikipedia:<slug>"). */
const PERSON_PREFIX = "wikipedia:";
/** A name as names are compared: no accents, points or capitals. */
export const foldName = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim();

/** The person of that name the site knows (one only), else a new one from Wikipedia; their id. */
export function personFor(main: DatabaseSync, name: string): number {
  const same = main.prepare("SELECT id, name FROM people").all() as { id: number; name: string }[];
  const hits = same.filter((p) => foldName(p.name) === foldName(name));
  if (hits.length === 1) return hits[0].id;
  const base = slugify(name) || "referee";
  let slug = base;
  for (let i = 2; main.prepare("SELECT 1 x FROM people WHERE slug = ? OR external_id = ?").get(slug, PERSON_PREFIX + slug); i++) slug = `${base}-${i}`;
  return Number((main.prepare("INSERT INTO people (external_id, slug, name) VALUES (?, ?, ?) RETURNING id").get(PERSON_PREFIX + slug, slug, name) as { id: number }).id);
}

import fs from "node:fs";
import { slugify } from "./slug";
import path from "node:path";
import { isPlaceholder } from "./placeholder";
import type { DatabaseSync } from "node:sqlite";
import { accountsDbIfAny } from "./accounts/store";
import { normaliseName } from "./post-load";
import { hasCountry } from "./format";
import { isExhibition } from "./exhibitions";
import { outOfRecords } from "./bare-knuckle";
import { notInProRecord } from "./unconfirmed-fights";
import { placeable } from "./fighter-places";
import { takeBackWikidataLink, WIKIDATA_LINK_COLUMNS, type WikidataLinkRow } from "./importers/wikidata";

/**
 * One person under two fighter profiles (the supplier keeps two records for some fighters). The owner decides each case in
 * data/corrections/fighters.json (committed); it is applied after every load and update (lib/ingest.ts, before the fight corrections and the ratings),
 * so the supplier sending the second profile again does not bring it back, and once by hand with `npm run fight-corrections`.
 *
 *   { "merge": "<fighter id>", "into": "<fighter id>", ... }   the profile `merge` goes; its fights and everything that hangs on it move to `into`,
 *                                                               blanks on `into` are filled from it, and its page address leads to `into`
 *   { "different": ["<fighter id>", "<fighter id>"], ... }     two people who only look alike: `npm run duplicate-fighters` stops listing them
 *   { "unlink": "<fighter id>", "wikidata": "Q..." , ... }     a Wikidata entity that is someone else's: the link and everything it brought in are taken back
 *   { "clear": "<fighter id>", "fields": ["boxrec_id"], ... }  details that belong to someone else are emptied (again after every load, so the supplier sending
 *                                                               them does not bring them back)
 *   { "country": "<fighter id>", "to": "Mexico", "source": "https://...", ... }  a country for a fighter who has none ("Unknown"), from the page
 *                                                               named; a fighter with a country is never changed (`npm run countries:wikipedia` drafts these),
 *                                                               except the one wrong country named in "instead" (what the supplier sends: it is replaced after
 *                                                               every load)
 *   { "rename": "<fighter id>", "to": "Alejandro García", "source": "https://...", ... }  round 285: the name a profile shows; the slug (its address) stays,
 *                                                               and the old name is kept among its aliases so a search still finds it
 *
 *   { "debut": "<fighter id>", "to": "2023-07-15", "source": "https://...", ... }  round 327: the first professional fight, or only its year
 *   { "born": "<fighter id>", "to": "1998-11-17", "source": "https://...", ... }  round 318: the birth date, or only the year ("1988"), from the page named: both
 *                                                               birth fields are set, again after every load (the supplier sends its own year each time)
 *
 * Nothing is merged when the two met in the ring (then they are two people) or the profile to keep is missing.
 */
export interface FighterCorrection {
  merge?: string;
  into?: string;
  different?: [string, string];
  unlink?: string;
  wikidata?: string;
  clear?: string;
  fields?: string[];
  country?: string;
  /** round 285: the profile's name becomes `to` (the slug stays; the old name goes to its aliases) */
  rename?: string;
  /** round 318: the birth date (yyyy-mm-dd) or year (yyyy) in `to` replaces what the profile holds */
  born?: string;
  /** round 327: the fighter whose first professional fight was on `to` (a date, or only the year): the supplier's year turned professional is another */
  debut?: string;
  to?: string;
  source?: string;
  instead?: string;
  /** round 279: two people on one profile: the fights named in `bouts` (bout ids, or since round 328 "on:yyyy-mm-dd" for the profile's fights of that day) move from `split` to a profile of their own, `newId`, named `name` */
  split?: string;
  bouts?: string[];
  name?: string;
  newId?: string;
  /** round 283: for a new profile, `wikidata` (above) plus these: the identity of the one Wikidata boxer of the name whose birth year fits (set when made) */
  birthYear?: number;
  wikipediaTitle?: string;
  /** round 282: or an existing profile (the right person's) to move them to, instead of name/newId */
  splitInto?: string;
  /** round 288: the Wikipedia-added fights on this profile from `from` to `until` (years) are this person's, checked by the owner: wiki:wrong-era stops listing them */
  checked?: string;
  /** round 322: fighters who are women, each as "<fighter id> <name>" (the name is for the reader): the supplier left their sex out, which was read as male */
  female?: string[];
  /** round 323: fighters the supplier marks as women who may be men, each as "<fighter id> <name>": the rule for women (womenByOpponents) neither moves them nor counts them as women */
  sexUnclear?: string[];
  from?: string;
  until?: string;
  reason: string;
  decided: string;
}

/** Profile details a `clear` entry may empty. */
export const CLEARABLE = ["birth_date", "birth_year", "birth_place", "residence", "boxrec_id", "wikipedia_title", "nickname", "height_cm", "reach_cm", "stance", "ibhof_id", "olympedia_id", "country", "turned_pro", "vendor_wins", "vendor_losses", "vendor_draws", "vendor_ko_wins"] as const;

export const fighterCorrectionsFile = () => process.env.FIGHTER_CORRECTIONS ?? path.join(process.cwd(), "data", "corrections", "fighters.json");

/** Round 318: a year from 1800, or a real calendar date in it. */
const bornText = (s: string) => /^(18|19|20)\d\d$/.test(s) || (/^(18|19|20)\d\d-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s);

/** Round 322: the fighter id of a line of a `female` entry. */
export const femaleId = (line: string) => line.split(" ", 1)[0];

export function fighterCorrectionProblems(c: FighterCorrection): string[] {
  const p: string[] = [];
  // round 282: a split may name a profile made from Wikidata ("wikidata:Q3"), whose id has a colon; round 284: so may unlink, clear and country; round 317: so may a merge
  const okId = (s: unknown) => typeof s === "string" && /^[\w:-]{1,80}$/.test(s);
  if (!!c.merge !== !!c.into) p.push("merge and into go together");
  if (c.merge && c.into && (!okId(c.merge) || !okId(c.into))) p.push("merge and into must be fighter ids");
  if (c.merge && c.merge === c.into) p.push("merge and into are the same fighter");
  if (c.different !== undefined && (!Array.isArray(c.different) || c.different.length !== 2 || !c.different.every(okId) || c.different[0] === c.different[1])) p.push("different needs two fighter ids");
  if (c.unlink !== undefined && (!okId(c.unlink) || typeof c.wikidata !== "string" || !/^Q\d+$/.test(c.wikidata))) p.push("unlink needs a fighter id and a wikidata Q-id");
  if (c.clear !== undefined && (!okId(c.clear) || !Array.isArray(c.fields) || !c.fields.length || !c.fields.every((f) => (CLEARABLE as readonly string[]).includes(f)))) p.push(`clear needs a fighter id and fields from: ${CLEARABLE.join(", ")}`);
  if (c.country !== undefined && (!okId(c.country) || typeof c.to !== "string" || !placeable(c.to) || placeable(c.to) !== c.to)) p.push("country needs a fighter id and, in to, a country as the site spells it");
  if (c.rename !== undefined && (!okId(c.rename) || typeof c.to !== "string" || c.to.trim().length < 3 || c.to.trim() !== c.to || c.to.length > 80)) p.push("rename needs a fighter id and, in to, the new name");
  if (c.rename !== undefined && (typeof c.source !== "string" || !/^https:\/\/\S+$/.test(c.source))) p.push("rename needs the source page (https)");
  if (c.born !== undefined && (!okId(c.born) || typeof c.to !== "string" || !bornText(c.to))) p.push("born needs a fighter id and, in to, a real date (yyyy-mm-dd) or a year (yyyy)");
  if (c.born !== undefined && (typeof c.source !== "string" || !/^https:\/\/\S+$/.test(c.source))) p.push("born needs the source page (https)");
  if (c.debut !== undefined && (!okId(c.debut) || typeof c.to !== "string" || !bornText(c.to))) p.push("debut needs a fighter id and, in to, a real date (yyyy-mm-dd) or a year (yyyy)");
  if (c.debut !== undefined && (typeof c.source !== "string" || !/^https:\/\/\S+$/.test(c.source))) p.push("debut needs the source page (https)");
  if (c.country !== undefined && (typeof c.source !== "string" || !/^https:\/\/\S+$/.test(c.source))) p.push("country needs the source page (https)");
  if (c.checked !== undefined && (!okId(c.checked) || typeof c.from !== "string" || typeof c.until !== "string" || !/^\d{4}$/.test(c.from) || !/^\d{4}$/.test(c.until) || c.from > c.until)) p.push("checked needs a fighter id and the years from and until (yyyy, from <= until)");
  if (c.checked !== undefined && (typeof c.source !== "string" || !/^https:\/\/\S+$/.test(c.source))) p.push("checked needs the source page (https)");
  if (c.instead !== undefined && (c.country === undefined || typeof c.instead !== "string" || !c.instead.trim() || c.instead === c.to)) p.push("instead goes with country and names the other, wrong country");
  if (c.split !== undefined && (c.wikidata !== undefined || c.birthYear !== undefined || c.wikipediaTitle !== undefined)
    && (c.splitInto !== undefined || (c.wikidata !== undefined && !/^Q\d{1,12}$/.test(c.wikidata)) || (c.birthYear !== undefined && !(Number.isInteger(c.birthYear) && c.birthYear >= 1800 && c.birthYear <= 2020))
      || (c.wikipediaTitle !== undefined && (typeof c.wikipediaTitle !== "string" || !c.wikipediaTitle.trim() || c.wikipediaTitle.length > 200)))) p.push("a split's wikidata (Q...), birthYear (1800-2020) and wikipediaTitle go only with a new profile (name and newId)");
  if (c.split !== undefined && (!okId(c.split) || !Array.isArray(c.bouts) || !c.bouts.length || !c.bouts.every((b) => typeof b === "string" && b.length > 3 && (!b.startsWith("on:") || (b.length === 13 && bornText(b.slice(3)))))
    || (c.splitInto !== undefined ? !okId(c.splitInto) || c.splitInto === c.split || c.name !== undefined || c.newId !== undefined
      : typeof c.name !== "string" || c.name.trim().length < 3 || typeof c.newId !== "string" || !/^split:[a-z0-9-]{3,}$/.test(c.newId)))) p.push("split needs a fighter id, bouts (bout ids), and either name and newId (split:...) or splitInto (an existing fighter id)");
  if (c.female !== undefined && (!Array.isArray(c.female) || !c.female.length || !c.female.every((x) => typeof x === "string" && /^\S+ \S/.test(x) && okId(femaleId(x))) || new Set(c.female.map(femaleId)).size !== c.female.length)) p.push("female needs a list of \"<fighter id> <name>\", each once");
  if (c.sexUnclear !== undefined && (!Array.isArray(c.sexUnclear) || !c.sexUnclear.length || !c.sexUnclear.every((x) => typeof x === "string" && /^\S+ \S/.test(x) && okId(femaleId(x))) || new Set(c.sexUnclear.map(femaleId)).size !== c.sexUnclear.length)) p.push("sexUnclear needs a list of \"<fighter id> <name>\", each once");
  const kinds = [c.merge, c.different, c.unlink, c.clear, c.country, c.split, c.rename, c.checked, c.born, c.debut, c.female, c.sexUnclear].filter((x) => x !== undefined).length;
  if (!kinds) p.push("an entry needs merge/into, different, unlink, clear, country, rename, born, debut, female, sexUnclear, split or checked");
  if (kinds > 1) p.push("one change per entry");
  if (typeof c.reason !== "string" || c.reason.trim().length < 10) p.push("reason is required");
  if (typeof c.decided !== "string" || !/\d{4}-\d{2}-\d{2}/.test(c.decided)) p.push("decided needs who and the date (yyyy-mm-dd)");
  return p;
}

export function loadFighterCorrections(file = fighterCorrectionsFile()): FighterCorrection[] {
  if (!fs.existsSync(file)) return [];
  const list = JSON.parse(fs.readFileSync(file, "utf8")) as FighterCorrection[];
  if (!Array.isArray(list)) throw new Error(`${file}: a list of corrections is expected`);
  list.forEach((c, i) => { const p = fighterCorrectionProblems(c); if (p.length) throw new Error(`${file}: entry ${i + 1}: ${p.join("; ")}`); });
  return list;
}

const tableExists = (db: DatabaseSync, t: string) => !!db.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);

/** Rows that belong to one fighter: moved to the profile kept, a row the kept profile already has winning (OR IGNORE), the rest removed. */
const FIGHTER_TABLES = ["weigh_ins", "corners", "punch_stats", "purses", "team_stints", "honours", "earnings", "official_rankings", "title_reigns"] as const;
/** Profile fields: blanks on the kept profile are filled from the other; the first fight and the year turned pro are the earlier of the two. */
const FILL = ["nickname", "country", "birth_year", "stance", "height_cm", "reach_cm", "photo_url", "photo_credit", "birth_date", "birth_place", "residence", "wikidata_id",
  "boxrec_id", "retired_date", "ibhof_id", "olympedia_id", "wikipedia_title", "death_date", "roles"] as const;

export interface FighterMergeResult { /** round 329: death dates taken from the linked Wikidata item now */ deaths?: string[]; /** round 327: first professional fights set now */ debut?: string[]; /** round 322: profiles set to female now */ women?: number; /** round 323: set to female by the rule, not by an entry */ womenByRule?: string[]; merged: { name: string; from: string; into: string; fights: number }[]; unlinked: string[]; cleared: string[]; placed: string[]; waiting: string[]; refused: string[]; /** round 279 */ split?: string[]; /** round 285 */ renamed?: string[]; /** round 318 */ born?: string[] }

type Bx = { id: number; slug: string; name: string; external_id: string };

/** Round 317: the names of the profile that goes (its own and its other names) join the kept one's other names, so a search for "Ken Shiro" finds Kenshiro Teraji. */
function keepNames(db: DatabaseSync, from: number, into: number): void {
  const read = (id: number) => {
    const r = db.prepare("SELECT name, aliases FROM boxers WHERE id = ?").get(id) as { name: string; aliases: string | null };
    let a: unknown = [];
    try { a = JSON.parse(r.aliases ?? "[]"); } catch { /* not a list */ }
    return { name: r.name, aliases: Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : [] };
  };
  const kept = read(into), gone = read(from), names = [...kept.aliases];
  for (const n of [gone.name, ...gone.aliases]) if (n !== kept.name && !names.includes(n)) names.push(n);
  if (names.length > kept.aliases.length) db.prepare("UPDATE boxers SET aliases = ? WHERE id = ?").run(JSON.stringify(names), into);
}

/** Every kind of entry, then the rule for women, which needs the fights on the right profiles (after the splits and merges). */
export function applyFighterCorrections(db: DatabaseSync, list: FighterCorrection[] = loadFighterCorrections(), acc?: DatabaseSync | null): FighterMergeResult {
  const out = applyEntries(db, list, acc);
  womenByOpponents(db, list, out);
  const deaths = wikidataDeaths(db);
  if (deaths.length) out.deaths = deaths;
  return out;
}

/**
 * The death date Wikidata gives, for every fighter linked to it that has none; never one before a fight held for them (that would be a wrong link, not a
 * death). Round 329: it ran only when new fighters were put back, so a profile made by a split, or linked later, stayed alive. Returns what was written.
 */
export function wikidataDeaths(db: DatabaseSync): string[] {
  if (!tableExists(db, "wikidata_boxers")) return [];
  const has = (t: string, c: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).some((x) => x.name === c);
  if (!has("boxers", "death_date") || !has("boxers", "wikidata_id") || !has("wikidata_boxers", "death_date")) return [];
  const rows = db.prepare(`SELECT b.id, b.name, substr(w.death_date, 1, 10) d FROM boxers b JOIN wikidata_boxers w ON w.qid = b.wikidata_id
    WHERE b.death_date IS NULL AND w.death_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
      AND NOT EXISTS (SELECT 1 FROM bouts x JOIN events e ON e.id = x.event_id WHERE (x.red_id = b.id OR x.blue_id = b.id) AND e.date > substr(w.death_date, 1, 10))`).all() as { id: number; name: string; d: string }[];
  const set = db.prepare("UPDATE boxers SET death_date = ? WHERE id = ?");
  for (const r of rows) set.run(r.d, r.id);
  return rows.map((r) => `${r.name} (${r.d})`);
}

/** Applies the merges in order. Main-database changes are one transaction; the accounts database (follows, picks, reports, threads...) is moved after it. Ratings are the caller's to recompute. */
function applyEntries(db: DatabaseSync, list: FighterCorrection[], acc?: DatabaseSync | null): FighterMergeResult {
  const out: FighterMergeResult = { merged: [], unlinked: [], cleared: [], placed: [], waiting: [], refused: [] };
  const merges = list.filter((c) => c.merge && c.into);
  unknownYears(db, out);
  fixDetails(db, list, out);
  childProfessionals(db, out);
  setWomen(db, list, out);
  applySplits(db, list, out);
  if (!merges.length) return out;
  const get = (ext: string) => db.prepare("SELECT id, slug, name, external_id FROM boxers WHERE external_id = ?").get(ext) as Bx | undefined;
  const tables = FIGHTER_TABLES.filter((t) => tableExists(db, t));
  const cols = new Set((db.prepare("PRAGMA table_info(boxers)").all() as { name: string }[]).map((x) => x.name));
  // round 317: a full birth date of another year than the kept profile's own is not taken: the page would show an age the year beside it denies
  const fill = FILL.filter((f) => cols.has(f)).map((f) => (f === "birth_date"
    ? `birth_date = COALESCE(birth_date, (SELECT o.birth_date FROM boxers o WHERE o.id = :from AND (boxers.birth_year IS NULL OR substr(o.birth_date, 1, 4) = CAST(boxers.birth_year AS TEXT))))`
    : `${f} = COALESCE(${f}, (SELECT ${f} FROM boxers WHERE id = :from))`)).join(", ");
  const moved: { from: Bx; into: Bx }[] = [];
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const c of merges) {
      const from = get(c.merge!), into = get(c.into!);
      if (!from) continue; // already merged (or never loaded here)
      if (!into) { out.waiting.push(`${c.merge} (the profile to keep, ${c.into}, is not in this database)`); continue; }
      const met = db.prepare("SELECT count(*) n FROM bouts WHERE (red_id = ? AND blue_id = ?) OR (red_id = ? AND blue_id = ?)").get(from.id, into.id, into.id, from.id) as { n: number };
      if (met.n) { out.refused.push(`${from.name} (${c.merge}) and ${into.name} (${c.into}) fought each other: two people, not merged`); continue; }
      const fights = Number(db.prepare("UPDATE bouts SET red_id = ? WHERE red_id = ?").run(into.id, from.id).changes) + Number(db.prepare("UPDATE bouts SET blue_id = ? WHERE blue_id = ?").run(into.id, from.id).changes);
      db.prepare("UPDATE bouts SET winner_id = ? WHERE winner_id = ?").run(into.id, from.id);
      for (const t of tables) {
        db.prepare(`UPDATE OR IGNORE ${t} SET boxer_id = ? WHERE boxer_id = ?`).run(into.id, from.id);
        db.prepare(`DELETE FROM ${t} WHERE boxer_id = ?`).run(from.id);
      }
      if (tableExists(db, "rating_history")) db.prepare("DELETE FROM rating_history WHERE boxer_id = ?").run(from.id); // recomputed
      if (tableExists(db, "wikidata_boxers")) db.prepare("UPDATE wikidata_boxers SET matched_boxer_id = ? WHERE matched_boxer_id = ?").run(into.id, from.id);
      // round 234: the accounts and their check go with the fighter, unless the one kept already has them
      for (const t of ["boxer_social", "social_checks"]) if (tableExists(db, t)) {
        db.prepare(`UPDATE OR IGNORE ${t} SET boxer_id = ? WHERE boxer_id = ?`).run(into.id, from.id);
        db.prepare(`DELETE FROM ${t} WHERE boxer_id = ?`).run(from.id);
      }
      if (tableExists(db, "boxer_media")) {
        db.prepare("UPDATE OR IGNORE boxer_media SET boxer_id = ? WHERE boxer_id = ?").run(into.id, from.id);
        db.prepare("DELETE FROM boxer_media WHERE boxer_id = ?").run(from.id);
      }
      db.prepare(`UPDATE boxers SET ${fill},
        debut_date = (SELECT min(d) FROM (SELECT debut_date d FROM boxers WHERE id IN (:from, :into) AND debut_date IS NOT NULL)),
        turned_pro = (SELECT min(t) FROM (SELECT turned_pro t FROM boxers WHERE id IN (:from, :into) AND turned_pro IS NOT NULL)) WHERE id = :into`).run({ from: from.id, into: into.id });
      keepNames(db, from.id, into.id);
      db.prepare("DELETE FROM boxers WHERE id = ?").run(from.id);
      // the address the profile had when it was merged is kept; the supplier sending it again gives it a passing address for the moment between the load
      // and this merge, which nobody has linked to (no new alias for it)
      if (!db.prepare("SELECT 1 x FROM boxer_aliases WHERE external_id = ?").get(from.external_id))
        db.prepare(`INSERT INTO boxer_aliases (slug, external_id, boxer_id, reason, merged_at) VALUES (?, ?, ?, ?, datetime('now'))
          ON CONFLICT(slug) DO UPDATE SET external_id = excluded.external_id, boxer_id = excluded.boxer_id, reason = excluded.reason`).run(from.slug, from.external_id, into.id, c.reason);
      // an address the kept profile once had (or an earlier copy's) must not lead to itself
      db.prepare("DELETE FROM boxer_aliases WHERE slug IN (SELECT slug FROM boxers)").run();
      out.merged.push({ name: into.name, from: from.external_id, into: into.external_id, fights });
      moved.push({ from, into });
    }
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  const a = moved.length ? (acc === undefined ? accountsDbIfAny() : acc) : null; // opened only when there is something to move
  if (a) for (const m of moved) moveAccounts(a, m.from, m.into);
  return out;
}

/**
 * Round 279 (the owner's option 2, 2026-12-27): the `split` entries. The named fights move from the profile to one of its own (made the first time,
 * with only the name: nothing else is known of the namesake), with their weigh-ins, corners, punch counts and purses. Applied after every load, so the
 * vendor writing the fight back onto the first profile is undone. A named fight not on the first profile is left (already moved, or someone else's);
 * a fight between the two profiles is refused. The ratings are recomputed after the corrections.
 */
/** The bout ids a split names: "on:yyyy-mm-dd" is every fight the profile holds of that day (a Wikipedia fight's own id depends on how both men were held when it was added). */
export function splitBouts(db: DatabaseSync, from: number, bouts: string[]): string[] {
  const day = db.prepare("SELECT v.external_id x FROM bouts v JOIN events e ON e.id = v.event_id WHERE e.date = ? AND ? IN (v.red_id, v.blue_id) ORDER BY v.id");
  return bouts.flatMap((b) => (b.startsWith("on:") ? (day.all(b.slice(3), from) as { x: string }[]).map((r) => r.x) : [b]));
}

function applySplits(db: DatabaseSync, list: FighterCorrection[], out: FighterMergeResult): void {
  const todo = list.filter((c) => c.split && c.bouts?.length && ((c.newId && c.name) || c.splitInto));
  if (!todo.length) return;
  const per = ["weigh_ins", "corners", "punch_stats", "purses", "rating_history"].filter((t) => tableExists(db, t));
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const c of todo) {
      const from = db.prepare("SELECT id, name, sex FROM boxers WHERE external_id = ?").get(c.split!) as { id: number; name: string; sex: string | null } | undefined;
      if (!from) { (out.waiting).push(`split ${c.split} (the profile is not in this database)`); continue; }
      // round 282: into an existing profile, which must be held (else the entry waits; it is never made)
      const target = c.splitInto ?? c.newId!;
      let to = db.prepare("SELECT id FROM boxers WHERE external_id = ?").get(target) as { id: number } | undefined;
      if (c.splitInto && !to) { out.waiting.push(`split ${c.split} (the profile to move to, ${c.splitInto}, is not in this database)`); continue; }
      let moved = 0;
      for (const ext of splitBouts(db, from.id, c.bouts!)) {
        const b = db.prepare("SELECT id, red_id r, blue_id u, winner_id w FROM bouts WHERE external_id = ?").get(ext) as { id: number; r: number; u: number; w: number | null } | undefined;
        if (!b || (b.r !== from.id && b.u !== from.id)) continue;
        if (to && (b.r === to.id || b.u === to.id)) { out.refused.push(`split ${c.split}: ${ext} is a fight between the two profiles`); continue; }
        if (!to) {
          const base = slugify(c.name!) || "fighter";
          let slug = base, n = 2;
          while (db.prepare("SELECT 1 FROM boxers WHERE slug = ?").get(slug)) slug = `${base}-${n++}`;
          const id = Number(db.prepare("INSERT INTO boxers (external_id, slug, name, sex) VALUES (?, ?, ?, ?)").run(c.newId!, slug, c.name!.trim(), from.sex).lastInsertRowid);
          to = { id };
          // round 283: the Wikidata identity the entry names, where those columns are held; the Wikidata row is matched to the new profile if free
          const cols = new Set((db.prepare("PRAGMA table_info(boxers)").all() as { name: string }[]).map((x) => x.name));
          if (c.wikidata && cols.has("wikidata_id")) db.prepare("UPDATE boxers SET wikidata_id = ? WHERE id = ?").run(c.wikidata, id);
          if (c.birthYear && cols.has("birth_year")) db.prepare("UPDATE boxers SET birth_year = ? WHERE id = ?").run(c.birthYear, id);
          if (c.wikipediaTitle && cols.has("wikipedia_title")) db.prepare("UPDATE boxers SET wikipedia_title = ? WHERE id = ?").run(c.wikipediaTitle, id);
          if (c.wikidata && db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'wikidata_boxers'").get()) {
            const wcols = new Set((db.prepare("PRAGMA table_info(wikidata_boxers)").all() as { name: string }[]).map((x) => x.name));
            if (wcols.has("matched_boxer_id")) db.prepare(`UPDATE wikidata_boxers SET matched_boxer_id = ?${wcols.has("match_method") ? ", match_method = 'split correction'" : ""} WHERE qid = ? AND matched_boxer_id IS NULL`).run(id, c.wikidata);
          }
        }
        db.prepare("UPDATE bouts SET red_id = CASE WHEN red_id = ? THEN ? ELSE red_id END, blue_id = CASE WHEN blue_id = ? THEN ? ELSE blue_id END, winner_id = CASE WHEN winner_id = ? THEN ? ELSE winner_id END WHERE id = ?")
          .run(from.id, to.id, from.id, to.id, from.id, to.id, b.id);
        for (const t of per) db.prepare(`UPDATE OR IGNORE ${t} SET boxer_id = ? WHERE boxer_id = ? AND bout_id = ?`).run(to.id, from.id, b.id);
        moved++;
      }
      if (moved) (out.split ??= []).push(`${from.name} (${c.split}): ${moved} fight(s) moved to ${c.splitInto ? `${(db.prepare("SELECT name FROM boxers WHERE id = ?").get(to!.id) as { name: string }).name} (${c.splitInto})` : `${c.name} (${c.newId})`}`);
    }
    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
    throw e;
  }
}

/**
 * Round 318: the supplier writes 1900 for a birth year it does not know (16 fighters, all boxing in 2025 or later). The importer reads it as unknown now;
 * what an earlier load stored goes here, as a load never empties a field. A year a full birth date bears out stays.
 */
function unknownYears(db: DatabaseSync, out: FighterMergeResult): void {
  const cols = new Set((db.prepare("PRAGMA table_info(boxers)").all() as { name: string }[]).map((x) => x.name));
  if (!cols.has("birth_year") || !cols.has("birth_date")) return;
  const rows = db.prepare("SELECT id, name, external_id ext FROM boxers WHERE birth_year = 1900 AND birth_date IS NULL AND external_id LIKE 'bda-f-%'").all() as { id: number; name: string; ext: string }[];
  for (const r of rows) {
    db.prepare("UPDATE boxers SET birth_year = NULL WHERE id = ?").run(r.id);
    out.cleared.push(`${r.name} (${r.ext}): birth_year (the supplier's 1900 means unknown)`);
  }
}

/** The youngest a year turned professional is believed: Canelo Alvarez was 15, and some Thai boxers start at 14. */
export const YOUNGEST_PROFESSIONAL = 14;
/**
 * Round 321: a year turned professional from before the fighter turned 14 cannot be theirs (Souleymane Cissokho: the year he was born). The supplier copies
 * the year from a namesake. It is emptied after the corrections of birth years, and again after each load, as the supplier sends it again.
 */
function childProfessionals(db: DatabaseSync, out: FighterMergeResult): void {
  const cols = new Set((db.prepare("PRAGMA table_info(boxers)").all() as { name: string }[]).map((x) => x.name));
  if (!cols.has("birth_year") || !cols.has("turned_pro")) return;
  const rows = db.prepare(`SELECT id, name, external_id ext, birth_year born, turned_pro pro FROM boxers WHERE turned_pro < birth_year + ${YOUNGEST_PROFESSIONAL} ORDER BY id`).all() as { id: number; name: string; ext: string; born: number; pro: number }[];
  for (const r of rows) {
    db.prepare("UPDATE boxers SET turned_pro = NULL WHERE id = ?").run(r.id);
    out.cleared.push(`${r.name} (${r.ext}): turned_pro (${r.pro}, but born ${r.born})`);
  }
}

/** Round 322: the `female` entries. Each load writes the sex anew, so this runs after each. */
function setWomen(db: DatabaseSync, list: FighterCorrection[], out: FighterMergeResult): void {
  const ids = list.flatMap((c) => c.female ?? []).map(femaleId);
  if (!ids.length) return;
  const set = db.prepare("UPDATE boxers SET sex = 'female' WHERE external_id = ? AND sex IS NOT 'female'");
  db.exec("BEGIN IMMEDIATE");
  try { out.women = ids.reduce((n, id) => n + Number(set.run(id).changes), 0); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; }
}

/**
 * Round 323: a fighter stored as a man whose every opponent is a woman is a woman the supplier did not mark. One pass is all there can be: whoever
 * boxed a fighter moved here was a woman already, so a guess never leads to another. A fighter with opponents of both sexes is left for a person (`npm run fighters:sex`), and so is anyone who boxed a `sexUnclear` fighter.
 */
function womenByOpponents(db: DatabaseSync, list: FighterCorrection[], out: FighterMergeResult): void {
  if (!tableExists(db, "bouts") || !(db.prepare("PRAGMA table_info(boxers)").all() as { name: string }[]).some((c) => c.name === "sex")) return;
  const unclear = new Set(list.flatMap((c) => c.sexUnclear ?? []).map(femaleId));
  const boxers = new Map((db.prepare("SELECT id, name, external_id ext, sex FROM boxers").all() as { id: number; name: string; ext: string; sex: string | null }[]).map((b) => [b.id, b]));
  const women = new Set([...boxers.values()].filter((b) => b.sex === "female" && !unclear.has(b.ext)).map((b) => b.id));
  const met = new Map<number, Set<number>>();
  const add = (a: number, b: number) => { const s = met.get(a); if (s) s.add(b); else met.set(a, new Set([b])); };
  for (const f of db.prepare("SELECT red_id r, blue_id b FROM bouts WHERE red_id IS NOT NULL AND blue_id IS NOT NULL").all() as { r: number; b: number }[]) { add(f.r, f.b); add(f.b, f.r); }
  const found = [...met].filter(([id, o]) => { const b = boxers.get(id); return !!b && b.sex !== "female" && !unclear.has(b.ext) && [...o].every((x) => women.has(x)); }).map(([id]) => id);
  if (!found.length) return;
  const set = db.prepare("UPDATE boxers SET sex = 'female' WHERE id = ?");
  db.exec("BEGIN IMMEDIATE");
  try { for (const id of found) set.run(id); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; }
  out.womenByRule = found.map((id) => `${boxers.get(id)!.name} (${boxers.get(id)!.ext}), who only boxed ${[...met.get(id)!].slice(0, 3).map((x) => boxers.get(x)!.name).join(", ")}${met.get(id)!.size > 3 ? ` and ${met.get(id)!.size - 3} more` : ""}`);
}

/** Round 322, read-only: fights held between a man and a woman. One of the two has the wrong sex, or the fight is a namesake's. */
export function mixedFights(db: DatabaseSync): { date: string; card: string; man: string; manExt: string; woman: string; womanExt: string }[] {
  return db.prepare(`SELECT e.date, e.name card, m.name man, m.external_id manExt, w.name woman, w.external_id womanExt FROM bouts v
    JOIN events e ON e.id = v.event_id JOIN boxers r ON r.id = v.red_id JOIN boxers b ON b.id = v.blue_id
    JOIN boxers w ON w.id = CASE WHEN r.sex = 'female' THEN r.id ELSE b.id END JOIN boxers m ON m.id = CASE WHEN r.sex = 'female' THEN b.id ELSE r.id END
    WHERE w.sex = 'female' AND m.sex IS NOT 'female' ORDER BY w.name, e.date`).all() as never;
}

/** The `unlink`, `clear`, `country`, `rename`, `born` and `debut` entries, in one transaction, in the file's order; each says what it changed, and nothing the second time. */
function fixDetails(db: DatabaseSync, list: FighterCorrection[], out: FighterMergeResult): void {
  const todo = list.filter((c) => c.unlink || c.clear || c.country || c.rename || c.born || c.debut);
  if (!todo.length) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const c of todo) {
      const ext = (c.unlink ?? c.clear ?? c.country ?? c.rename ?? c.born ?? c.debut)!;
      const b = db.prepare("SELECT id, name, wikidata_id, country FROM boxers WHERE external_id = ?").get(ext) as { id: number; name: string; wikidata_id: string | null; country: string | null } | undefined;
      if (!b) continue;
      if (c.born) {
        const h = db.prepare("SELECT birth_date d, birth_year y FROM boxers WHERE id = ?").get(b.id) as { d: string | null; y: number | null };
        const now = bornFields(c.to!, h.d);
        if (h.d === now.date && h.y === now.year) continue;
        db.prepare("UPDATE boxers SET birth_date = ?, birth_year = ? WHERE id = ?").run(now.date, now.year, b.id);
        (out.born ??= []).push(`${b.name} (${ext}): ${c.to} (was ${[h.d, h.y].filter((x) => x !== null).join(", year ") || "not known"})`);
      } else if (c.debut) {
        const h = db.prepare("SELECT debut_date d, turned_pro y FROM boxers WHERE id = ?").get(b.id) as { d: string | null; y: number | null };
        const now = bornFields(c.to!, h.d);
        if (h.d === now.date && h.y === now.year) continue;
        db.prepare("UPDATE boxers SET debut_date = ?, turned_pro = ? WHERE id = ?").run(now.date, now.year, b.id);
        (out.debut ??= []).push(`${b.name} (${ext}): ${c.to} (was ${h.y ?? "not known"})`);
      } else if (c.rename) {
        if (b.name === c.to) continue; // already renamed
        const row = db.prepare("SELECT aliases FROM boxers WHERE id = ?").get(b.id) as { aliases: string | null };
        let aliases: string[] = [];
        try { const a = JSON.parse(row.aliases ?? "[]"); if (Array.isArray(a)) aliases = a.filter((x) => typeof x === "string"); } catch { /* not a list: start one */ }
        if (!aliases.includes(b.name)) aliases.push(b.name);
        db.prepare("UPDATE boxers SET name = ?, aliases = ? WHERE id = ?").run(c.to!, JSON.stringify(aliases.filter((x) => x !== c.to)), b.id);
        (out.renamed ??= []).push(`${b.name} (${ext}): now ${c.to}`);
      } else if (c.country) {
        if (b.country === c.to || (hasCountry(b.country) && b.country !== c.instead)) continue; // a country given: never overwritten from here, but for the wrong one named
        db.prepare("UPDATE boxers SET country = ? WHERE id = ?").run(c.to!, b.id);
        out.placed.push(`${b.name} (${ext}): ${c.to}`);
      } else if (c.unlink) {
        if (b.wikidata_id !== c.wikidata) continue; // already taken back
        const entity = tableExists(db, "wikidata_boxers") ? db.prepare(`SELECT ${WIKIDATA_LINK_COLUMNS} FROM wikidata_boxers w WHERE w.qid = ?`).get(c.wikidata) as Omit<WikidataLinkRow, "id" | "name"> | undefined : undefined;
        if (entity) takeBackWikidataLink(db, { ...entity, id: b.id, name: b.name });
        else db.prepare("UPDATE boxers SET wikidata_id = NULL WHERE id = ?").run(b.id);
        out.unlinked.push(`${b.name} (${ext}): ${c.wikidata} taken back`);
      } else {
        // the site expects every fighter to have a country: "Unknown" is how one without stands, as the importer stores it
        const blank = (f: string) => (f === "country" ? "Unknown" : null);
        const set = c.fields!.filter((f) => (db.prepare(`SELECT ${f} v FROM boxers WHERE id = ?`).get(b.id) as { v: unknown }).v !== blank(f));
        if (!set.length) continue;
        db.prepare(`UPDATE boxers SET ${set.map((f) => `${f} = ?`).join(", ")} WHERE id = ?`).run(...set.map(blank), b.id);
        out.cleared.push(`${b.name} (${ext}): ${set.join(", ")}`);
      }
    }
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
}

/** What a `born` entry leaves (and a `debut` entry, for the first fight): a date gives both fields; a year alone keeps a held date of that year and drops one of another. */
export function bornFields(to: string, held: string | null): { date: string | null; year: number } {
  return { date: to.length > 4 ? to : held?.slice(0, 4) === to ? held : null, year: Number(to.slice(0, 4)) };
}

/** Round 318, read-only: profiles whose full birth date is of another year than their birth year. The page shows the date; ages in fights use the year. */
export function twoBirthYears(db: DatabaseSync): { ext: string; name: string; date: string; year: number; wikidata: string | null }[] {
  return db.prepare(`SELECT external_id ext, name, birth_date date, birth_year year, wikidata_id wikidata FROM boxers
    WHERE birth_date IS NOT NULL AND birth_year IS NOT NULL AND substr(birth_date, 1, 4) <> CAST(birth_year AS TEXT) ORDER BY name`).all() as never;
}

/**
 * Round 319, read-only: fighters holding a fight from before the year they turn 15, or (since round 327) before the year the supplier says they
 * turned professional. The fight is a namesake's (`split`), or the year is (`clear`): the supplier copies details between namesakes. Exhibitions and fights at
 * amateur tournaments, in other sports or out of records (round 320) say nothing about either. A `checked` entry that covers the fight's year stops the listing.
 */
export function tooEarlyFights(db: DatabaseSync, list: FighterCorrection[] = loadFighterCorrections()): { ext: string; name: string; born: number | null; pro: number | null; first: string; opponent: string; early: number }[] {
  const done = list.filter((c) => c.checked);
  const rows = db.prepare(`WITH s AS (SELECT v.red_id b, v.blue_id o, e.date d, e.name ev FROM bouts v JOIN events e ON e.id = v.event_id WHERE COALESCE(v.status, '') <> 'cancelled'
      UNION ALL SELECT v.blue_id, v.red_id, e.date, e.name FROM bouts v JOIN events e ON e.id = v.event_id WHERE COALESCE(v.status, '') <> 'cancelled')
    SELECT b.external_id ext, b.name, b.birth_year born, b.turned_pro pro, s.d first, s.ev event, o.name opponent FROM s JOIN boxers b ON b.id = s.b JOIN boxers o ON o.id = s.o
    WHERE CAST(substr(s.d, 1, 4) AS INTEGER) < b.birth_year + 15 OR CAST(substr(s.d, 1, 4) AS INTEGER) < b.turned_pro ORDER BY s.d, b.external_id`).all() as { ext: string; name: string; born: number | null; pro: number | null; first: string; event: string | null; opponent: string }[];
  const by = new Map<string, Omit<(typeof rows)[number], "event"> & { early: number }>();
  for (const { event, ...r } of rows) {
    if (outOfRecords(event ?? "") || notInProRecord(event ?? "") || isExhibition(r.first, r.name, r.opponent)) continue;
    if (done.some((c) => c.checked === r.ext && c.from! <= r.first.slice(0, 4) && r.first.slice(0, 4) <= c.until!)) continue;
    const had = by.get(r.ext);
    if (had) had.early++; else by.set(r.ext, { ...r, early: 1 });
  }
  return [...by.values()];
}

/**
 * Round 328, read-only: fighters whose fights stop for 25 years or more and start again (Pedro Ortega: 1928, 1945 and 1998 on one profile). Nothing else shows
 * them when neither a birth year nor a year turned professional is held. The same fights are left out as in `tooEarlyFights`, and a `checked` entry that covers
 * the fight before the gap stops the listing.
 */
export function longGaps(db: DatabaseSync, list: FighterCorrection[] = loadFighterCorrections(), years = 25): { ext: string; name: string; before: string; after: string; opponent: string }[] {
  const done = list.filter((c) => c.checked);
  const rows = db.prepare(`WITH s AS (SELECT v.red_id b, v.blue_id o, e.date d, e.name ev FROM bouts v JOIN events e ON e.id = v.event_id WHERE COALESCE(v.status, '') <> 'cancelled'
      UNION ALL SELECT v.blue_id, v.red_id, e.date, e.name FROM bouts v JOIN events e ON e.id = v.event_id WHERE COALESCE(v.status, '') <> 'cancelled')
    SELECT b.external_id ext, b.name, s.d date, s.ev event, o.name opponent FROM s JOIN boxers b ON b.id = s.b JOIN boxers o ON o.id = s.o
    WHERE s.d IS NOT NULL ORDER BY b.external_id, s.d`).all() as { ext: string; name: string; date: string; event: string | null; opponent: string }[];
  const out: ReturnType<typeof longGaps> = [];
  let last: (typeof rows)[number] | undefined;
  for (const r of rows) {
    if (outOfRecords(r.event ?? "") || notInProRecord(r.event ?? "") || isExhibition(r.date, r.name, r.opponent)) continue;
    const p = last?.ext === r.ext ? last : undefined;
    last = r;
    if (!p || Date.parse(r.date) - Date.parse(p.date) < years * 365.25 * 86_400_000) continue;
    if (done.some((c) => c.checked === r.ext && c.from! <= p.date.slice(0, 4) && p.date.slice(0, 4) <= c.until!)) continue;
    out.push({ ext: r.ext, name: r.name, before: p.date, after: r.date, opponent: p.opponent });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.before.localeCompare(b.before));
}

/** What people attached to the removed profile in the accounts database: follows, picks, suggested team history, reports, owner links, its forum thread, posts and pictures. */
export function moveAccounts(acc: DatabaseSync, from: { external_id: string; slug: string }, into: { external_id: string; slug: string }): void {
  const has = (t: string) => tableExists(acc, t);
  const f = from.external_id, i = into.external_id;
  acc.exec("BEGIN IMMEDIATE");
  try {
    if (has("picks")) acc.prepare("UPDATE picks SET boxer_ext = ? WHERE boxer_ext = ?").run(i, f);
    if (has("contributions")) acc.prepare("UPDATE contributions SET boxer_ext = ? WHERE boxer_ext = ?").run(i, f);
    if (has("reports")) acc.prepare("UPDATE reports SET target_ext = ? WHERE target_type = 'boxer' AND target_ext = ?").run(i, f);
    for (const t of ["watchlist", "boxer_owners"]) if (has(t)) {
      acc.prepare(`UPDATE OR IGNORE ${t} SET boxer_ext = ? WHERE boxer_ext = ?`).run(i, f);
      acc.prepare(`DELETE FROM ${t} WHERE boxer_ext = ?`).run(f);
    }
    if (has("social_posts")) {
      acc.prepare("UPDATE OR IGNORE social_posts SET subject_ext = ? WHERE subject_kind = 'boxer' AND subject_ext = ?").run(i, f);
      acc.prepare("DELETE FROM social_posts WHERE subject_kind = 'boxer' AND subject_ext = ?").run(f);
    }
    if (has("forum_threads")) {
      const th = (ext: string) => acc.prepare("SELECT id FROM forum_threads WHERE kind = 'boxer' AND subject_ext = ?").get(ext) as { id: number } | undefined;
      const a = th(f), b = th(i);
      if (a && !b) acc.prepare("UPDATE forum_threads SET subject_ext = ? WHERE id = ?").run(i, a.id);
      else if (a && b) { // one thread: the posts join the kept profile's, in their own order
        acc.prepare("UPDATE forum_posts SET thread_id = ? WHERE thread_id = ?").run(b.id, a.id);
        acc.prepare(`UPDATE forum_threads SET post_count = (SELECT count(*) FROM forum_posts WHERE thread_id = :t AND status = 'visible'),
          last_post_at = max(last_post_at, (SELECT last_post_at FROM forum_threads WHERE id = :a)) WHERE id = :t`).run({ t: b.id, a: a.id });
        acc.prepare("DELETE FROM forum_threads WHERE id = ?").run(a.id);
      }
    }
    if (has("photo_submissions")) acc.prepare("UPDATE photo_submissions SET boxer_slug = ? WHERE boxer_slug = ?").run(into.slug, from.slug);
    if (has("licensed_images")) acc.prepare("UPDATE OR IGNORE licensed_images SET boxer_slug = ? WHERE boxer_slug = ?").run(into.slug, from.slug); // the kept profile's own picture wins
    acc.exec("COMMIT");
  } catch (e) { acc.exec("ROLLBACK"); throw e; }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// the report: profiles that may be one person, strongest evidence first

export interface FighterCandidate {
  level: "same birth date" | "same year, country and height" | "same country and nickname";
  name: string;
  profiles: { ext: string; slug: string; name: string; country: string | null; birthDate: string | null; birthPlace: string | null; heightCm: number | null; record: string; fights: number; first: string | null; last: string | null; weightClass: string | null }[];
  /** what speaks against: they met, their careers overlap on the same night, records far apart */
  against: string[];
  decided?: "different";
}

/**
 * Round 317, read-only: one boxer with two opponents on one date, on two cards, with the same outcome both times. That is one fight held twice, so the two
 * opponents are one person under two profiles, whatever their names say (Jesus Rojas and Jesus M. Rojas, both beaten by Can Xu on 26 January 2019).
 */
export function sameNightOpponents(db: DatabaseSync, list: FighterCorrection[] = loadFighterCorrections()): { date: string; boxer: string; profiles: { ext: string; name: string; born: number | null }[] }[] {
  const different = new Set(list.filter((c) => c.different).map((c) => [...c.different!].sort().join("|")));
  const rows = db.prepare(`WITH s AS (
      SELECT v.id, v.event_id ev, e.date d, v.red_id x, v.blue_id o, CASE WHEN v.winner_id IS NULL THEN 0 WHEN v.winner_id = v.red_id THEN 1 ELSE 2 END r FROM bouts v JOIN events e ON e.id = v.event_id
        WHERE COALESCE(v.status, '') <> 'cancelled' AND v.method IS NOT NULL AND v.method <> 'NC'
      UNION ALL
      SELECT v.id, v.event_id, e.date, v.blue_id, v.red_id, CASE WHEN v.winner_id IS NULL THEN 0 WHEN v.winner_id = v.blue_id THEN 1 ELSE 2 END FROM bouts v JOIN events e ON e.id = v.event_id
        WHERE COALESCE(v.status, '') <> 'cancelled' AND v.method IS NOT NULL AND v.method <> 'NC')
    SELECT a.d date, x.name boxer, p.external_id pe, p.name pn, p.birth_year py, q.external_id qe, q.name qn, q.birth_year qy
    FROM s a JOIN s b ON b.x = a.x AND b.d = a.d AND b.id > a.id AND b.o <> a.o AND b.ev <> a.ev AND b.r = a.r
    JOIN boxers x ON x.id = a.x JOIN boxers p ON p.id = a.o JOIN boxers q ON q.id = b.o ORDER BY a.d, x.name`).all() as { date: string; boxer: string; pe: string; pn: string; py: number | null; qe: string; qn: string; qy: number | null }[];
  return rows.filter((r) => !different.has([r.pe, r.qe].sort().join("|")))
    .map((r) => ({ date: r.date, boxer: r.boxer, profiles: [{ ext: r.pe, name: r.pn, born: r.py }, { ext: r.qe, name: r.qn, born: r.qy }] }));
}

/** Read-only. Pairs that share a name and a full birth date; then a name, birth year, country and height (no full date on one side, or the same one); then a name,
 * country and nickname with birth years at most one apart, both with fights here, never on one night (Robson Conceição's two profiles, 1988 and 1989). */
export function findDuplicateFighters(db: DatabaseSync, list: FighterCorrection[] = loadFighterCorrections()): FighterCandidate[] {
  type R = { id: number; ext: string; slug: string; name: string; country: string | null; bd: string | null; by: number | null; bp: string | null; h: number | null; wc: string | null; w: number | null; l: number | null; d: number | null; nick: string | null };
  const rows = db.prepare(`SELECT id, external_id ext, slug, name, country, birth_date bd, birth_year "by", birth_place bp, height_cm h, weight_class wc, vendor_wins w, vendor_losses l, vendor_draws d, nickname nick FROM boxers`).all() as R[];
  const realNick = (n: string | null) => !!n && !/^(n\/?a|none|-|\?|'.*')$/i.test(n.trim());
  const different = new Set(list.filter((c) => c.different).map((c) => [...c.different!].sort().join("|")));
  const groups = new Map<string, { level: FighterCandidate["level"]; rows: R[] }>();
  const add = (k: string, level: FighterCandidate["level"], r: R) => { const g = groups.get(k) ?? { level, rows: [] }; g.rows.push(r); groups.set(k, g); };
  for (const r of rows) {
    const nm = normaliseName(r.name);
    if (!nm) continue;
    if (r.bd) add(`d|${nm}|${r.bd}`, "same birth date", r);
    if (r.by && r.country && r.h) add(`y|${nm}|${r.by}|${r.country}|${r.h}`, "same year, country and height", r);
    // the supplier copies nicknames between namesakes, so this is the weakest: birth years at most one apart, never on one night, never opponents
    if (r.country && realNick(r.nick)) add(`n|${nm}|${r.country}|${r.nick!.trim().toLowerCase()}`, "same country and nickname", r);
  }
  const fightsOf = db.prepare(`SELECT count(*) n, min(e.date) f, max(e.date) t FROM bouts b JOIN events e ON e.id = b.event_id WHERE ? IN (b.red_id, b.blue_id) AND COALESCE(b.status, '') <> 'cancelled'`);
  const nights = db.prepare(`SELECT e.date FROM bouts b JOIN events e ON e.id = b.event_id WHERE ? IN (b.red_id, b.blue_id) AND COALESCE(b.status, '') <> 'cancelled'`);
  const met = db.prepare("SELECT count(*) n FROM bouts WHERE (red_id = ? AND blue_id = ?) OR (red_id = ? AND blue_id = ?)");
  const seen = new Set<string>(), out: FighterCandidate[] = [];
  const LEVELS: FighterCandidate["level"][] = ["same birth date", "same year, country and height", "same country and nickname"];
  for (const g of [...groups.values()].sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level))) {
    if (g.rows.length < 2) continue;
    if (g.level === "same country and nickname") {
      const ys = g.rows.map((r) => r.by).filter((y): y is number => y !== null);
      if (ys.length > 1 && Math.max(...ys) - Math.min(...ys) > 1) continue;
      if (g.rows.some((r) => !(fightsOf.get(r.id) as { n: number }).n)) continue; // a profile with no fights here has nothing to compare
    }
    // a pair whose full birth dates differ is not one person by the weaker test
    const rs = g.level === "same birth date" ? g.rows : g.rows.filter((r, _, all) => !r.bd || all.every((o) => !o.bd || o.bd === r.bd));
    if (rs.length < 2) continue;
    const key = rs.map((r) => r.ext).sort().join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    const against: string[] = [];
    for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
      if ((met.get(rs[i].id, rs[j].id, rs[j].id, rs[i].id) as { n: number }).n) against.push(`${rs[i].ext} and ${rs[j].ext} fought each other`);
      const a = new Set((nights.all(rs[i].id) as { date: string }[]).map((x) => x.date));
      const both = (nights.all(rs[j].id) as { date: string }[]).filter((x) => a.has(x.date)).length;
      if (both) against.push(`both fought on the same night ${both} time(s)`);
    }
    const profiles = rs.map((r) => {
      const f = fightsOf.get(r.id) as { n: number; f: string | null; t: string | null };
      return { ext: r.ext, slug: r.slug, name: r.name, country: r.country, birthDate: r.bd, birthPlace: r.bp, heightCm: r.h, record: r.w === null ? "no record" : `${r.w}-${r.l}-${r.d}`, fights: f.n, first: f.f, last: f.t, weightClass: r.wc };
    });
    if (g.level === "same country and nickname" && against.length) continue; // one night, or opponents: two people, and the weakest test says no more
    const pk = rs.length === 2 ? [rs[0].ext, rs[1].ext].sort().join("|") : "";
    const done = new Set(list.filter((c) => c.merge).map((c) => c.merge));
    if (rs.some((r) => done.has(r.ext))) continue; // already decided: merged on the next apply
    out.push({ level: g.level, name: rs[0].name, profiles, against, ...(different.has(pk) ? { decided: "different" as const } : {}) });
  }
  return out;
}

export interface SharedIdentifier { field: "wikidata_id" | "boxrec_id" | "ibhof_id" | "olympedia_id"; value: string; profiles: { ext: string; name: string; birthDate: string | null; record: string; first: string | null; last: string | null }[] }
/** Read-only. An outside identifier (Wikidata, BoxRec, Hall of Fame, Olympedia) on two profiles: one of them carries someone else's (twins have their own), or the two are one person. */
export function sharedIdentifiers(db: DatabaseSync): SharedIdentifier[] {
  const out: SharedIdentifier[] = [];
  const career = db.prepare(`SELECT min(e.date) f, max(e.date) t FROM bouts b JOIN events e ON e.id = b.event_id WHERE ? IN (b.red_id, b.blue_id) AND COALESCE(b.status, '') <> 'cancelled'`);
  for (const field of ["wikidata_id", "boxrec_id", "ibhof_id", "olympedia_id"] as const) {
    const groups = db.prepare(`SELECT ${field} v FROM boxers WHERE ${field} IS NOT NULL AND ${field} <> '' GROUP BY 1 HAVING count(*) > 1 ORDER BY 1`).all() as { v: string }[];
    for (const g of groups) {
      const rows = db.prepare(`SELECT id, external_id ext, name, birth_date bd, vendor_wins w, vendor_losses l, vendor_draws d FROM boxers WHERE ${field} = ? ORDER BY id`).all(g.v) as { id: number; ext: string; name: string; bd: string | null; w: number | null; l: number | null; d: number | null }[];
      out.push({ field, value: g.v, profiles: rows.map((r) => { const c = career.get(r.id) as { f: string | null; t: string | null }; return { ext: r.ext, name: r.name, birthDate: r.bd, record: r.w === null ? "no record" : `${r.w}-${r.l}-${r.d}`, first: c.f, last: c.t }; }) });
    }
  }
  return out;
}

export interface DoubtfulLink { qid: string; method: string; name: string; ext: string; why: string[] }
/**
 * Read-only. Wikidata links made on a name alone (name and country, name and year and country, curated) that Wikidata's own facts argue against: a height
 * 10 cm or more apart, and no BoxRec number on the entity (an entity with one is a professional's record; heights on Wikidata are often typed wrong).
 * Links made by BoxRec number, or by a name and year unique on both sides, are not listed.
 */
export function doubtfulWikidataLinks(db: DatabaseSync): DoubtfulLink[] {
  if (!tableExists(db, "wikidata_boxers")) return [];
  const rows = db.prepare(`SELECT w.qid, w.match_method m, b.name, b.external_id ext, b.height_cm h, w.height_cm wh, w.birth_year wy, b.birth_year y FROM wikidata_boxers w JOIN boxers b ON b.id = w.matched_boxer_id
    WHERE w.match_method IN ('name+country', 'name+year+country', 'curated') AND (w.boxrec_id IS NULL OR w.boxrec_id = '')`).all() as { qid: string; m: string; name: string; ext: string; h: number | null; wh: number | null; wy: number | null; y: number | null }[];
  const out: DoubtfulLink[] = [];
  for (const r of rows) {
    const why: string[] = [];
    if (r.h && r.wh && Math.abs(r.h - r.wh) >= 10) why.push(`height ${r.h} cm here, ${r.wh} cm on Wikidata`);
    if (!why.length) continue;
    if (r.y && r.wy && r.y !== r.wy) why.push(`born ${r.y} by the supplier, ${r.wy} on Wikidata`);
    out.push({ qid: r.qid, method: r.m, name: r.name, ext: r.ext, why });
  }
  return out;
}

export interface CopiedHeight { name: string; ext: string; heightCm: number; fought: string[]; range: string; from: { ext: string; weightClass: string } }
/**
 * Read-only. The supplier copies height (and often reach and nickname) between fighters who share a name. A height is listed when it is the same as a
 * namesake's, fits the namesake's division, and is outside the range (1st to 99th percentile of fighters with no namesake) of every division this
 * fighter fought at: a 152 cm light heavyweight, a 188 cm lightweight.
 */
export function copiedHeights(db: DatabaseSync, minPerDivision = 50): CopiedHeight[] {
  type R = { id: number; ext: string; name: string; wc: string | null; h: number | null; fought: string | null };
  const rows = db.prepare(`SELECT id, external_id ext, name, weight_class wc, height_cm h,
    (SELECT group_concat(DISTINCT b.weight_class) FROM bouts b WHERE x.id IN (b.red_id, b.blue_id) AND b.weight_class IS NOT NULL) fought FROM boxers x`).all() as R[];
  const byName = new Map<string, R[]>();
  for (const r of rows) { const k = normaliseName(r.name); if (k) byName.set(k, [...(byName.get(k) ?? []), r]); }
  const hs = new Map<string, number[]>();
  for (const g of byName.values()) if (g.length === 1 && g[0].h && g[0].wc) hs.set(g[0].wc, [...(hs.get(g[0].wc) ?? []), g[0].h]);
  const range = new Map<string, [number, number]>();
  for (const [wc, v] of hs) { if (v.length < minPerDivision) continue; v.sort((a, b) => a - b); range.set(wc, [v[Math.floor(0.01 * (v.length - 1))], v[Math.floor(0.99 * (v.length - 1))]]); }
  const fits = (h: number, wc: string) => { const r = range.get(wc); return !r || (h >= r[0] && h <= r[1]); };
  const out: CopiedHeight[] = [];
  for (const g of byName.values()) {
    if (g.length < 2) continue;
    for (const a of g) {
      if (!a.h) continue;
      const fought = a.fought ? a.fought.split(",") : a.wc ? [a.wc] : [];
      if (!fought.length || fought.some((wc) => fits(a.h!, wc) || !range.has(wc))) continue;
      const src = g.find((b) => b !== a && b.h === a.h && b.wc && range.has(b.wc) && fits(b.h!, b.wc));
      if (!src) continue;
      const r = range.get(fought[0])!;
      out.push({ name: a.name, ext: a.ext, heightCm: a.h, fought, range: `${fought[0]} ${r[0]}-${r[1]} cm`, from: { ext: src.ext, weightClass: src.wc! } });
    }
  }
  return out;
}

export interface CopiedReach { name: string; ext: string; heightCm: number; reachCm: number; from: { ext: string; heightCm: number | null } }
/**
 * Read-only. A reach the supplier copied from a namesake: the same reach as the namesake's, which suits the namesake's height, while this fighter's
 * reach minus height is outside the 1st to 99th percentile of fighters with no namesake (a 157 cm light flyweight with a 183 cm reach).
 */
export function copiedReaches(db: DatabaseSync): CopiedReach[] {
  type R = { ext: string; name: string; h: number | null; r: number | null };
  const rows = db.prepare("SELECT external_id ext, name, height_cm h, reach_cm r FROM boxers").all() as R[];
  const byName = new Map<string, R[]>();
  for (const r of rows) { const k = normaliseName(r.name); if (k) byName.set(k, [...(byName.get(k) ?? []), r]); }
  const d: number[] = [];
  for (const g of byName.values()) if (g.length === 1 && g[0].h && g[0].r) d.push(g[0].r - g[0].h);
  if (d.length < 50) return [];
  d.sort((a, b) => a - b);
  const lo = d[Math.floor(0.01 * (d.length - 1))], hi = d[Math.floor(0.99 * (d.length - 1))];
  const suits = (h: number | null, r: number) => !h || (r - h >= lo && r - h <= hi);
  const out: CopiedReach[] = [];
  for (const g of byName.values()) {
    if (g.length < 2) continue;
    for (const a of g) {
      if (!a.h || !a.r || suits(a.h, a.r)) continue;
      const src = g.find((b) => b !== a && b.r === a.r && suits(b.h, a.r!));
      if (src) out.push({ name: a.name, ext: a.ext, heightCm: a.h, reachCm: a.r, from: { ext: src.ext, heightCm: src.h } });
    }
  }
  return out;
}

export interface BorrowedNickname { name: string; nickname: string; owner: { ext: string; wikidata: string }; others: string[] }
/**
 * Read-only. A nickname shared by namesakes where one of them is linked to Wikidata and the others are not: the supplier copies nicknames between
 * fighters who share a name, and the famous one is where it came from (Juan Diaz "Baby Bull", Miguel Flores "Predicador"). Without such a link the
 * owner cannot be told from our data, and nothing is listed.
 */
export function borrowedNicknames(db: DatabaseSync): BorrowedNickname[] {
  type R = { ext: string; name: string; n: string | null; wd: string | null };
  const rows = db.prepare("SELECT external_id ext, name, nickname n, wikidata_id wd FROM boxers WHERE nickname IS NOT NULL AND trim(nickname) <> ''").all() as R[];
  const g = new Map<string, R[]>();
  for (const r of rows) {
    if (isPlaceholder(r.n)) continue;
    const k = `${normaliseName(r.name)}|${r.n!.trim().toLowerCase()}`;
    g.set(k, [...(g.get(k) ?? []), r]);
  }
  const out: BorrowedNickname[] = [];
  for (const v of g.values()) {
    const linked = v.filter((r) => r.wd);
    if (v.length < 2 || linked.length !== 1) continue;
    out.push({ name: v[0].name, nickname: v[0].n!.trim(), owner: { ext: linked[0].ext, wikidata: linked[0].wd! }, others: v.filter((r) => !r.wd).map((r) => r.ext) });
  }
  return out;
}

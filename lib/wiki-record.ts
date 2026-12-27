import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parseRecordTable, type RecordRow } from "./watch/results";
import { titlesFor, sameName, spelledClose } from "./watch/fights";
import { namesShareWord } from "./name-words";
import { editDistance } from "./fuzzy";

/**
 * Round 279 (the owner's options 3 and 4, 2026-12-27): what a fighter's Wikipedia record says about one held fight, read from the page cache only
 * (data/wikipedia-cache, kept on the volume in production): nothing is fetched. A page not in the cache, or one without a record table, says nothing
 * (null): never "not there".
 */
// round 281: hidden from the bundler, which would otherwise try to pack the whole cache folder (a symlink to the volume) into /api/review/twice
export const wikiCacheDir = () => path.join(/* turbopackIgnore: true */ process.cwd(), "data", "wikipedia-cache");

export interface CachedRecord { page: string; rows: RecordRow[] }

export function cachedRecord(main: DatabaseSync, fighterId: number, dir = wikiCacheDir()): CachedRecord | null {
  const hasTitle = (main.prepare("PRAGMA table_info(boxers)").all() as { name: string }[]).some((c) => c.name === "wikipedia_title");
  const b = main.prepare(`SELECT id, external_id ext, name, ${hasTitle ? "wikipedia_title" : "NULL"} title FROM boxers WHERE id = ?`).get(fighterId) as { id: number; ext: string; name: string; title: string | null } | undefined;
  if (!b) return null;
  for (const t of titlesFor({ ...b, aliases: [], nickname: null })) {
    let text: string;
    try { text = (JSON.parse(fs.readFileSync(path.join(dir, `${t.replace(/[^A-Za-z0-9_-]/g, "_")}.json`), "utf8")) as { wikitext?: string }).wikitext ?? ""; } catch { continue; }
    const rows = parseRecordTable(text);
    if (rows.length) return { page: t, rows };
  }
  return null;
}

const DAY = 86400000;
const fold = (x: string) => x.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
/** Round 280 (the owner's option 1): only the same name (or the article the cell links to) is a strong match; a surname alone was strong before
 *  ("Alexis Salazar" matched "Luis David Salazar"), it is weak now. */
const strongFit = (row: RecordRow, name: string) => sameName(row.opponent, name) || (!!row.opponentLink && sameName(row.opponentLink, name));
const weakFit = (row: RecordRow, name: string) => spelledClose(row.opponent, name) || namesShareWord(row.opponent, name) || (!!row.opponentLink && namesShareWord(row.opponentLink, name));
/** How far the record's spelling is from the held name (edit distance of the whole names, the closer of the cell and the linked article). */
const distanceOf = (row: RecordRow, name: string) => Math.min(...[row.opponent, row.opponentLink].filter((x): x is string => !!x).map((x) => editDistance(fold(x), fold(name), 99)));

/** The record row for a fight on this date (within a day) against this opponent: `strong` when the name is the same, weak when the names only share
 *  the surname or a word ("Jorge Garcia" against "Jorge Garcia Perez"); `distance` tells two weak ones apart ("Yuliahn Luna" is nearer "Yulihan
 *  Luna" than "Rhonda Luna" is); null when there is none. */
export function matchFor(rec: CachedRecord, date: string, opponent: string): { row: RecordRow; strong: boolean; distance: number } | null {
  const t = Date.parse(date);
  const near = rec.rows.filter((r) => Math.abs(Date.parse(r.date) - t) <= DAY);
  const strong = near.find((r) => strongFit(r, opponent));
  if (strong) return { row: strong, strong: true, distance: distanceOf(strong, opponent) };
  const weak = near.filter((r) => weakFit(r, opponent)).map((r) => ({ row: r, strong: false, distance: distanceOf(r, opponent) })).sort((a, b) => a.distance - b.distance);
  return weak[0] ?? null;
}

/** Round 280 (option 4): the first and last dates the record table holds, so "not in the record" can be told from "the record does not reach that far". */
export function recordSpan(rec: CachedRecord): { first: string; last: string } | null {
  const ds = rec.rows.map((r) => r.date).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  return ds.length ? { first: ds[0], last: ds[ds.length - 1] } : null;
}
/** Whether the record's table reaches this date (with a month's slack either side). */
export function recordReaches(rec: CachedRecord, date: string): boolean {
  const sp = recordSpan(rec);
  if (!sp) return false;
  const t = Date.parse(date);
  return t >= Date.parse(sp.first) - 31 * DAY && t <= Date.parse(sp.last) + 31 * DAY;
}
export const rowFor = (rec: CachedRecord, date: string, opponent: string): RecordRow | null => matchFor(rec, date, opponent)?.row ?? null;

/** "Wikipedia (Charles_Conwell): loss v Jorge Garcia Perez, SD, 2025-04-19" or "Wikipedia (Charles_Conwell) has no such fight", or null without a page. */
export function wikiSays(rec: CachedRecord | null, date: string, opponent: string): string | null {
  if (!rec) return null;
  const r = rowFor(rec, date, opponent);
  return r ? `Wikipedia (${rec.page}): ${r.result} v ${r.opponent}${r.method ? `, ${r.method}` : ""}, ${r.date}` : `Wikipedia (${rec.page}) has no such fight`;
}

/**
 * Round 281 (the owner's option 3): the record of a fighter with no cached page, fetched (only with --fetch) through the watch's own polite reader:
 * one request at a time, a pause between them, the contact header, and the page kept in the cache so it is never asked for twice. Each title the watch
 * would try ("Name", "Name (boxer)") is tried in turn; a page without a record table (someone else of the name) is passed over. Never throws: a refusal
 * is logged and gives null.
 */
export async function fetchRecord(main: DatabaseSync, fighterId: number, o: { dir?: string; gapMs?: number; log?: (m: string) => void; fetchImpl?: typeof fetch } = {}): Promise<CachedRecord | null> {
  const dir = o.dir ?? wikiCacheDir();
  const cached = cachedRecord(main, fighterId, dir);
  if (cached) return cached;
  const hasTitle = (main.prepare("PRAGMA table_info(boxers)").all() as { name: string }[]).some((c) => c.name === "wikipedia_title");
  const b = main.prepare(`SELECT id, external_id ext, name, ${hasTitle ? "wikipedia_title" : "NULL"} title FROM boxers WHERE id = ?`).get(fighterId) as { id: number; ext: string; name: string; title: string | null } | undefined;
  if (!b) return null;
  const { fetchPage } = await import("./importers/wikipedia-champions");
  for (const t of titlesFor({ ...b, aliases: [], nickname: null })) {
    try {
      const page = await fetchPage(t, { cacheDir: dir, gapMs: o.gapMs ?? 1500, log: o.log, fetchImpl: o.fetchImpl });
      const rows = parseRecordTable(page.wikitext);
      if (rows.length) return { page: t, rows };
    } catch (e) {
      if (/has no page/.test((e as Error).message)) continue;
      o.log?.(`${b.name}: Wikipedia not read (${(e as Error).message})`);
      return null;
    }
  }
  return null;
}

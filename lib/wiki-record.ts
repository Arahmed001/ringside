import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parseRecordTable, type RecordRow } from "./watch/results";
import { titlesFor, sameName, spelledClose } from "./watch/fights";
import { namesShareWord } from "./name-words";

/**
 * Round 279 (the owner's options 3 and 4, 2026-12-27): what a fighter's Wikipedia record says about one held fight, read from the page cache only
 * (data/wikipedia-cache, kept on the volume in production): nothing is fetched. A page not in the cache, or one without a record table, says nothing
 * (null): never "not there".
 */
export const wikiCacheDir = () => path.join(process.cwd(), "data", "wikipedia-cache");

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
const strongFit = (row: RecordRow, name: string) => sameName(row.opponent, name) || spelledClose(row.opponent, name) || (!!row.opponentLink && sameName(row.opponentLink, name));

/** The record row for a fight on this date (within a day) against this opponent: `strong` when the name is the same (or spelled close), weak when the
 *  two names only share a word ("Jorge Garcia" against "Jorge Garcia Perez"); null when there is none. */
export function matchFor(rec: CachedRecord, date: string, opponent: string): { row: RecordRow; strong: boolean } | null {
  const t = Date.parse(date);
  const near = rec.rows.filter((r) => Math.abs(Date.parse(r.date) - t) <= DAY);
  const strong = near.find((r) => strongFit(r, opponent));
  if (strong) return { row: strong, strong: true };
  const weak = near.find((r) => namesShareWord(r.opponent, opponent) || (!!r.opponentLink && namesShareWord(r.opponentLink, opponent)));
  return weak ? { row: weak, strong: false } : null;
}
export const rowFor = (rec: CachedRecord, date: string, opponent: string): RecordRow | null => matchFor(rec, date, opponent)?.row ?? null;

/** "Wikipedia (Charles_Conwell): loss v Jorge Garcia Perez, SD, 2025-04-19" or "Wikipedia (Charles_Conwell) has no such fight", or null without a page. */
export function wikiSays(rec: CachedRecord | null, date: string, opponent: string): string | null {
  if (!rec) return null;
  const r = rowFor(rec, date, opponent);
  return r ? `Wikipedia (${rec.page}): ${r.result} v ${r.opponent}${r.method ? `, ${r.method}` : ""}, ${r.date}` : `Wikipedia (${rec.page}) has no such fight`;
}

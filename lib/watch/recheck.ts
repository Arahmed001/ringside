import type { DatabaseSync } from "node:sqlite";
import { audit, nowIso } from "../accounts/store";
import { api } from "../media/wikimedia";
import { plain } from "../importers/wikipedia-champions";
import { fightTitles } from "../rtd-check";
import { otherVersion } from "./other-version";

/**
 * Round 251 (the owner's option 3): once a week, look again at the rows an administrator checked and found no trustworthy source for (round 250's "Checked:
 * no source", 16 disputed fights on 24 December). For each, the fight's own English article (its infobox's result) and the two fighters' articles in other
 * languages (their record tables: Spanish, French, Italian, German, Portuguese) are read. When one of them tells the fight as exactly one of the two versions
 * (the same method and round), the row moves back among the ones to decide, with that source attached; nothing is approved. A source that agrees with
 * neither, or with both, changes nothing. A fighter's English article edited so that the two now agree is the history watch's to find (it proposes the fight
 * afresh, and the disputed rows are no longer true).
 */

export const LANGS = ["es", "fr", "it", "de", "pt"] as const;
export type Lang = (typeof LANGS)[number] | "en";
export type Call = (lang: Lang, params: Record<string, string>) => Promise<unknown>;
const defaultCall: Call = (lang, params) => api(`https://${lang}.wikipedia.org/w/api.php`, { redirects: "1", ...params });

export interface Version { method: string; endRound: number | null; rounds: number | null }
export interface Found { at: string; origin: string; url: string; quote: string; says: Version; supports: "this" | "other" }

/** A record table's method cell, in the languages read, as the site's method; null when it is not one. */
export function methodOf(cell: string): string | null {
  const c = cell.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[.\s]+/g, " ").trim();
  if (/^(TKO|KOT|KO TECNICO|NOCAUTE? TECNICO|TECHNISCHER K ?O|T K ?O|KO TECNICO)\b/.test(c)) return "TKO";
  if (/^(RTD|RET|ABANDONO|ABANDON|ABBANDONO|AUFGABE|RENUNCIA|DESISTENCIA)\b/.test(c)) return "RTD";
  if (/^(KO|K ?O|NOCAUT|NOCAUTE|KNOCKOUT|NOCK OUT|K O)\b/.test(c)) return "KO";
  if (/^(UD|DU|DEC UNANIME|DECISION UNANIME|DECISAO UNANIME|DECISIONE UNANIME|EINSTIMMIG|PTS UNANIME)/.test(c)) return "UD";
  if (/^(SD|DD|DS|DEC DIVIDIDA|DECISION DIVIDIDA|DECISION PARTAGEE|DECISAO DIVIDIDA|DECISIONE NON UNANIME|SPLIT|GETEILT)/.test(c)) return "SD";
  if (/^(MD|DM|DEC MAYORITARIA|DECISION MAYORITARIA|DECISION MAJORITAIRE|DECISAO MAJORITARIA|DECISIONE A MAGGIORANZA|MEHRHEIT)/.test(c)) return "MD";
  if (/^(DQ|DESCALIFICACION|DISQUALIFICATION|SQUALIFICA|DISQUALIFIKATION|DESQUALIFICACAO)\b/.test(c)) return "DQ";
  return null;
}

/** "10 (12)", "10/12", "10", "R10" → round and scheduled rounds. */
export function roundOf(cell: string): { round: number; of: number | null } | null {
  const m = /^\s*R?\s*(\d{1,2})\s*(?:[(/]\s*(\d{1,2})\s*\)?)?/i.exec(cell);
  return m ? { round: Number(m[1]), of: m[2] ? Number(m[2]) : null } : null;
}

/**
 * The row of a record table for a fight with `opponent` in `year`: its method and round. A row is the text between two "|-"; cells split on "||" or new
 * lines that begin with "|". The method is the first cell that reads as one; the round the first cell after it that starts with a number.
 */
export function recordRow(wikitext: string, opponent: string, year: string): { version: Version; quote: string } | null {
  const surname = opponent.trim().split(/\s+/).pop() ?? opponent;
  const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  for (const row of wikitext.split(/\n\|-/)) {
    if (!row.includes(year) || !fold(row).includes(fold(surname))) continue;
    const cells = row.split(/\|\||\n\s*[|!]/).map((c) => plain(c.replace(/^[^|[\]{}]*?(?:align|style|class|rowspan|colspan|bgcolor)\s*=[^|]*\|/i, "")).trim()).filter((c) => c && !/^(?:align|style|class|rowspan|colspan|bgcolor|width)\s*=/i.test(c));
    const i = cells.findIndex((c) => methodOf(c));
    if (i < 0) continue;
    const r = cells.slice(i + 1).map(roundOf).find(Boolean) ?? null;
    if (!r) continue;
    return { version: { method: methodOf(cells[i])!, endRound: r.round, rounds: r.of }, quote: cells.join(" | ").slice(0, 300) };
  }
  return null;
}

/** A fight article's infobox result ("Leonard wins via 8th-round RTD"): the method and round, or null. */
export function infoboxResult(wikitext: string): { version: Version; quote: string } | null {
  const line = /\|\s*result\s*=([^\n]*)/i.exec(wikitext)?.[1];
  if (!line) return null;
  const text = plain(line).trim();
  const tok = /\b(TKO|RTD|KO|UD|SD|MD|DQ)\b/.exec(text) ?? (/unanimous decision/i.test(text) ? ["UD", "UD"] : /split decision/i.test(text) ? ["SD", "SD"] : /majority decision/i.test(text) ? ["MD", "MD"] : null);
  if (!tok) return null;
  const n = /(\d{1,2})(?:st|nd|rd|th)?[- ]round/i.exec(text) ?? /round (\d{1,2})/i.exec(text);
  return n ? { version: { method: tok[1], endRound: Number(n[1]), rounds: null }, quote: text.slice(0, 300) } : null;
}

/** Which of the two versions a source's version is: "this", "other", or null (neither, or both). */
export function supports(found: Version, mine: Version, theirs: Version): "this" | "other" | null {
  const fits = (v: Version) => v.method === found.method && v.endRound === found.endRound && (found.rounds === null || v.rounds === found.rounds);
  const a = fits(mine), b = fits(theirs);
  return a && !b ? "this" : b && !a ? "other" : null;
}

const versionOfText = (s: string | undefined): Version | null => {
  const m = /by ([A-Z]+), round (\d+) of (\d+)/.exec(s ?? "");
  return m ? { method: m[1], endRound: Number(m[2]), rounds: Number(m[3]) } : null;
};

interface Row { id: number; source: string; target_key: string; new_json: string | null; evidence_json: string | null }
type Ev = { page?: string; quote?: string; disputed?: { otherVersion?: string; otherPage?: string }; apply?: { redExternalId?: string; blueExternalId?: string; newCard?: { date?: string } }; recheck?: Found };

/** One checked row: the sources to read, in order, and what the first that settles it says. */
export async function recheckOne(acc: DatabaseSync, main: DatabaseSync, row: Row, call: Call = defaultCall): Promise<Found | null> {
  const ev = (row.evidence_json ? JSON.parse(row.evidence_json) : {}) as Ev;
  const now = (row.new_json ? JSON.parse(row.new_json) : {}) as Partial<Version>;
  if (!ev.disputed || !ev.apply?.redExternalId || !ev.apply.blueExternalId || !now.method) return null;
  const mine: Version = { method: now.method, endRound: now.endRound ?? null, rounds: now.rounds ?? null };
  const twin = otherVersion(acc, { id: row.id, source: row.source, target_key: row.target_key, evidence: ev });
  const tw = (twin?.new ?? null) as Partial<Version> | null;
  const theirs: Version | null = tw?.method ? { method: tw.method, endRound: tw.endRound ?? null, rounds: tw.rounds ?? null } : versionOfText(ev.disputed.otherVersion);
  if (!theirs) return null;
  const who = (ext: string) => main.prepare("SELECT id, name, wikipedia_title title FROM boxers WHERE external_id = ?").get(ext) as { id: number; name: string; title: string | null } | undefined;
  const red = who(ev.apply.redExternalId), blue = who(ev.apply.blueExternalId);
  const date = ev.apply.newCard?.date ?? "";
  if (!red || !blue || !/^\d{4}/.test(date)) return null;
  const year = date.slice(0, 4);
  const nth = 1 + (main.prepare(`SELECT COUNT(*) n FROM bouts b JOIN events e ON e.id = b.event_id WHERE ((b.red_id = ? AND b.blue_id = ?) OR (b.red_id = ? AND b.blue_id = ?)) AND e.date < ? AND COALESCE(b.status, '') <> 'cancelled'`).get(red.id, blue.id, blue.id, red.id, date) as { n: number }).n;
  const at = nowIso();
  const settle = (v: Version, origin: string, url: string, quote: string): Found | null => { const s = supports(v, mine, theirs); return s ? { at, origin, url, quote, says: v, supports: s } : null; };
  const parse = async (lang: Lang, page: string) => {
    try { const j = await call(lang, { action: "parse", page, prop: "wikitext" }) as { parse?: { title: string; wikitext: string } }; return j.parse?.wikitext ? j.parse : null; } catch { return null; }
  };
  // 1. the fight's own English article, by its usual titles
  for (const title of fightTitles(red.name, blue.name, nth)) {
    const p = await parse("en", title);
    if (!p || !p.wikitext.includes(year)) continue;
    const r = infoboxResult(p.wikitext);
    const f = r && settle(r.version, "the fight's own article", `https://en.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, "_"))}`, r.quote);
    if (f) return f;
    break;
  }
  // 2. the fighters' articles in other languages: in each, the row naming the other fighter
  const norm = (t: string | null | undefined) => (t ?? "").replace(/ /g, "_");
  for (const page of [ev.page, ev.disputed.otherPage]) {
    if (!page) continue;
    const opp = norm(page) === norm(red.title) || page.replace(/_/g, " ") === red.name ? blue.name : norm(page) === norm(blue.title) || page.replace(/_/g, " ") === blue.name ? red.name : null;
    if (!opp) continue;
    let links: { lang: string; title: string }[] = [];
    try { const j = await call("en", { action: "query", prop: "langlinks", titles: page.replace(/_/g, " "), lllimit: "max" }) as { query?: { pages?: { langlinks?: { lang: string; title: string }[] }[] } }; links = j.query?.pages?.[0]?.langlinks ?? []; } catch { continue; }
    for (const lang of LANGS) {
      const l = links.find((x) => x.lang === lang);
      if (!l) continue;
      const p = await parse(lang, l.title);
      const r = p && recordRow(p.wikitext, opp, year);
      const f = r && settle(r.version, `${lang}.wikipedia (${l.title})`, `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(l.title.replace(/ /g, "_"))}`, r.quote);
      if (f) return f;
    }
  }
  return null;
}

export interface RecheckReport { looked: number; found: number; ids: number[] }

/**
 * Every checked row, looked at again; a row a source now settles is put back among the ones to decide, with what was found (evidence `recheck`), and an
 * audit row says so. Nothing is approved or rejected, and the live data is not touched.
 */
export async function recheckChecked(acc: DatabaseSync, main: DatabaseSync, call: Call = defaultCall, log: (m: string) => void = () => {}): Promise<RecheckReport> {
  const rows = acc.prepare("SELECT id, source, target_key, new_json, evidence_json FROM proposals WHERE status = 'pending' AND checked_note IS NOT NULL AND kind = 'fight_added' ORDER BY id").all() as unknown as Row[];
  const out: RecheckReport = { looked: rows.length, found: 0, ids: [] };
  for (const row of rows) {
    const f = await recheckOne(acc, main, row, call);
    if (!f) continue;
    const ev = (row.evidence_json ? JSON.parse(row.evidence_json) : {}) as Ev;
    acc.prepare("UPDATE proposals SET evidence_json = ?, checked_note = NULL, checked_at = NULL, checked_by = NULL WHERE id = ? AND status = 'pending'").run(JSON.stringify({ ...ev, recheck: f }), row.id);
    audit(acc, null, "update.recheck_found", `proposal:${row.id}`, JSON.stringify({ origin: f.origin, url: f.url, supports: f.supports }));
    out.found++; out.ids.push(row.id);
    log(`#${row.id}: ${f.origin} says ${f.says.method} ${f.says.endRound}${f.says.rounds ? `/${f.says.rounds}` : ""}: ${f.supports === "this" ? "this row's version" : "the other article's version"}`);
  }
  return out;
}

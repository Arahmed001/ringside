import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { METHODS } from "./methods";
import { bodyCode } from "./bodies";
import { normalizeDivision } from "./divisions";
import { parseTitles } from "./more-titles";
import { foldName, personFor } from "./people";

/**
 * Fixes to the supplier's fights that the owner approved (data/corrections/fights.json, committed). The supplier sometimes lists one fight twice, days
 * apart (two generations of its records); the import merges copies up to a week apart when they agree (mergeDuplicateFights), but copies already in a
 * database, or ones the import cannot settle, are fixed here. Applied after every load and update (lib/ingest.ts, before the ratings are recomputed), so
 * the supplier sending a copy again does not bring it back, and once by hand with `npm run fight-corrections`.
 *
 *   { "drop": "<bout id>", "keep": "<bout id>", ... }        the copy `drop` goes; what hangs on it (weights, officials, cards...) moves to `keep` where `keep` has none
 *   { "moveCard": { "from": "<event id>", "to": "<event id>" }, ... }   every fight of card `from` moves to card `to`, its money and broadcasts too, and `from` goes
 *   { "result": "<bout id>", "winner": "<fighter id>" | "draw", "method": "DQ", "endRound": 9, "roundTime": "1:26", "source": "https://...", ... }
 *        the fight's result as the source gives it (round 297): winner, method and, when given, the round and time it ended; the scheduled rounds stay,
 *        unless `rounds` gives them (round 330: the supplier often has no distance, and ten is held in its place)
 *   { "notHeld": "<bout id>", "source": "https://...", ... }
 *        round 330: a fight that never took place (the opponent changed, a walkover): shown as cancelled, in no record. Only while it has no result, so
 *        one the supplier later gives a result is left alone (and reported)
 *   { "titles": "<bout id>", "held": ["WBO World Welterweight Champion"], "is": [], "source": "https://...", ... }
 *        round 332: the titles at stake as the source gives them, the one the fight is listed under first; [] when it was for no world title (the supplier
 *        writes some regional belts as world ones). `division` (optional) when the fight is filed in the wrong one. Changed only while it holds the titles in `held` (or, round 351, in `wasTitles`)
 *   { "scores": "<bout id>", "held": ["91-99", "92-98", "92-98"], "is": ["114-112", "114-113", "111-115"], "source": "https://...", ... }
 *        round 344: the judges' scores as the source gives them, the red corner's number first; [] when the supplier's cannot be right and the real ones
 *        are not known. `held` is what the supplier gave ([] for none). Kept beside the supplier's (bouts.report_scores), which are never changed
 *   { "referee": "<bout id>", "held": ["Mills Lane"], "is": ["Richard Steele"], "source": "https://...", ... }
 *        round 347: the referee as the source gives them; `is` [] when the held one is another fight's and the right one is not known. Changed only while
 *        the fight holds the one in `held`, or none
 *   { "cardDate": "<event id>", "from": "2011-03-10", "to": "2011-03-12", "source": "https://...", ... }
 *        the card's date as the source gives it (round 299): changed only while the card is dated `from`, so a card the supplier has since redated is
 *        left alone (and reported) rather than overwritten
 *   { "dateChecked": "<event id>", "date": "2017-02-04", "source": "https://...", ... }
 *        round 302: the card's held date checked against a source and found right; nothing changes. fights:unconfirmed leaves out the fights
 *        a fighter's record puts on another date while the card holds this date (a card the supplier redates is checked again)
 *   { "cardPlace": "<event id>", "was": { "city": "Siem Reap", "country": "Cambodia" }, "place": { "city": "General Santos City", "country": "Philippines" }, "source": "https://...", ... }
 *        round 303: the card's place as the source gives it (city and country, and the venue when given): changed only while the card is held at `was`,
 *        so a card the supplier has since moved is left alone (and reported)
 *
 * Nothing is done when the copy to keep is missing (the only copy is never removed), and an entry whose rows are already gone is a no-op.
 */
export interface FightCorrection {
  drop?: string;
  keep?: string;
  moveCard?: { from: string; to: string };
  /** round 297: the result of this fight (a bout id), as `source` gives it */
  result?: string;
  /** the winner's fighter id, or "draw" */
  winner?: string;
  method?: string;
  endRound?: number;
  roundTime?: string;
  /** round 330: the scheduled rounds, with `result` */
  rounds?: number;
  /** round 330: a fight (a bout id) that never took place, as `source` shows */
  notHeld?: string;
  /** round 337: a fight from Wikipedia (a `wikipedia:` id) that was never between these two (the article linked the wrong fighter), as `source` shows: taken away */
  remove?: string;
  /** round 332: a fight (a bout id) whose titles are wrong: from the `held` ones to those it `is` for */
  titles?: string;
  /** round 344: a fight (a bout id) whose judges' scores are wrong or missing: the supplier's are `held`, the right ones `is` */
  scores?: string;
  /** round 347: a fight (a bout id) whose referee is wrong: from the one in `held` to the one in `is` (a name each) */
  referee?: string;
  held?: string[];
  is?: string[];
  /** round 351: for `titles`, what an earlier version of the entry had put there, so that a database it was applied to is set right too */
  wasTitles?: string[];
  /** round 332: the division the fight was made at, when the held one is wrong too (the supplier files some super flyweight fights under super lightweight) */
  division?: string;
  /** round 299: a card (an event id) whose date is wrong: from the held date to the right one */
  cardDate?: string;
  from?: string;
  to?: string;
  /** round 302: a card (an event id) whose held date a source confirms: `date` is that date */
  dateChecked?: string;
  date?: string;
  /** round 303: a card (an event id) held at the wrong place: `was` is the held city and country, `place` the right one (venue too, when given) */
  cardPlace?: string;
  was?: { city: string; country: string };
  place?: { venue?: string; city: string; country: string };
  /** the page the result or date is read from (https) */
  source?: string;
  /** why, for people: what the two copies were and which is right */
  reason: string;
  /** who decided, and when (yyyy-mm-dd) */
  decided: string;
}

/** The committed file; FIGHT_CORRECTIONS points elsewhere (the tests). */
export const correctionsFile = () => process.env.FIGHT_CORRECTIONS ?? path.join(/* turbopackIgnore: true */ process.cwd(), "data", "corrections", "fights.json");

/** Tables whose rows belong to one fight. */
const BOUT_TABLES = ["weigh_ins", "officials", "scorecards", "corners", "punch_stats", "purses", "prediction_snapshots", "rating_history"] as const;
const EVENT_TABLES = ["event_financials", "event_broadcasts"] as const;

export function correctionProblems(c: FightCorrection): string[] {
  const p: string[] = [];
  const id = (s: unknown, kind: string) => typeof s === "string" && /^[\w-]{3,80}$/.test(s) ? null : `${kind} must be an id`;
  if (!!c.drop !== !!c.keep) p.push("drop and keep go together");
  if (c.drop && c.keep) { const copy = (s: string, kind: string) => (/^wikipedia:[\w:.-]{3,240}$/.test(s) ? null : id(s, kind)); const a = copy(c.drop, "drop") ?? copy(c.keep, "keep"); if (a) p.push(a); /* round 336: a fight from Wikipedia too */ if (c.drop === c.keep) p.push("drop and keep are the same fight"); }
  if (c.moveCard) { const a = (/^wikipedia:event:[\w:.-]{1,180}$/.test(String(c.moveCard.from)) ? null : id(c.moveCard.from, "moveCard.from")) ?? id(c.moveCard.to, "moveCard.to"); if (a) p.push(a); if (c.moveCard.from === c.moveCard.to) p.push("moveCard from and to are the same card"); }
  if (c.result !== undefined) {
    // a Wikipedia fight's id (wikipedia:...) and a Wikidata profile's (wikidata:Q...) have colons and can be long
    const wide = (s: unknown, kind: string) => typeof s === "string" && /^[\w:.-]{1,200}$/.test(s) ? null : `${kind} must be an id`;
    const a = wide(c.result, "result") ?? (c.winner === "draw" ? null : wide(c.winner, "winner")); if (a) p.push(a);
    if (!(METHODS as readonly string[]).includes(String(c.method))) p.push(`result needs a method (${METHODS.join(", ")})`);
    else if ((c.winner === "draw") !== ["DRAW", "TDRAW", "NC"].includes(String(c.method))) p.push("a draw or no contest has winner \"draw\", any other method a winner");
    const most = /^wikipedia:/.test(String(c.result)) ? 45 : 15; // round 348: the old fights, set for twenty rounds and more, come from Wikipedia
    if (c.endRound !== undefined && !(Number.isInteger(c.endRound) && c.endRound >= 1 && c.endRound <= most)) p.push(`endRound must be a round (1-${most})`);
    if (c.rounds !== undefined && !(Number.isInteger(c.rounds) && c.rounds >= 1 && c.rounds <= most && (c.endRound ?? 1) <= c.rounds)) p.push(`rounds must be the scheduled rounds (1-${most}), not fewer than endRound`);
    if (c.roundTime !== undefined && !/^\d{1,2}:\d{2}$/.test(String(c.roundTime))) p.push("roundTime must be m:ss");
    if (typeof c.source !== "string" || !/^https:\/\//.test(c.source)) p.push("result needs the source page (https)");
  }
  if (c.notHeld !== undefined) {
    const a = id(c.notHeld, "notHeld"); if (a) p.push(a);
    if (typeof c.source !== "string" || !/^https:\/\//.test(c.source)) p.push("notHeld needs the source page (https)");
  }
  if (c.remove !== undefined) {
    if (!/^wikipedia:[\w:.-]{3,240}$/.test(String(c.remove))) p.push("remove must be the id of a fight from Wikipedia"); // the supplier's own fights are never simply removed
    if (typeof c.source !== "string" || !/^https:\/\//.test(c.source)) p.push("remove needs the source page (https)");
  }
  if (c.titles !== undefined) {
    const a = /^wikipedia:[\w:.-]{3,240}$/.test(String(c.titles)) ? null : id(c.titles, "titles"); if (a) p.push(a); // round 334: a fight from Wikipedia too
    const list = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 8 && new Set(v).size === v.length && v.every((x) => typeof x === "string" && /^(?:WBA|WBC|IBF|WBO|The Ring) .{4,80}$/.test(x));
    if (!list(c.held) || !list(c.is)) p.push("titles needs held and is: lists of titles, each starting with its body");
    else if (c.division === undefined && JSON.stringify(c.held) === JSON.stringify(c.is)) p.push("titles held and is are the same");
    if (c.wasTitles !== undefined && (!list(c.wasTitles) || JSON.stringify(c.wasTitles) === JSON.stringify(c.is))) p.push("wasTitles must be a list of titles other than is");
    if (c.division !== undefined && normalizeDivision(String(c.division)) !== c.division) p.push("titles division must be a division as the site writes it");
    if (typeof c.source !== "string" || !/^https:\/\//.test(c.source)) p.push("titles needs the source page (https)");
  }
  if (c.scores !== undefined) {
    const a = /^wikipedia:[\w:.-]{3,240}$/.test(String(c.scores)) ? null : id(c.scores, "scores"); if (a) p.push(a);
    const cards = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 5 && v.every((x) => typeof x === "string" && /^\d{1,3}-\d{1,3}$/.test(x));
    if (!cards(c.held) || !cards(c.is)) p.push("scores needs held and is: lists of up to five cards, each like 116-112 (red's number first)");
    // round 345: the same cards in both are allowed: a report confirms whose number is whose, which the supplier does not say
    if (typeof c.source !== "string" || !/^https:\/\//.test(c.source)) p.push("scores needs the source page (https)");
  }
  if (c.referee !== undefined) {
    const a = /^wikipedia:[\w:.-]{3,240}$/.test(String(c.referee)) ? null : id(c.referee, "referee"); if (a) p.push(a);
    const name = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 1 && v.every((x) => typeof x === "string" && x.trim() === x && x.length >= 4 && x.length <= 80);
    if (!name(c.held) || !name(c.is)) p.push("referee needs held and is: a list with one name, or none");
    else if (JSON.stringify(c.held) === JSON.stringify(c.is)) p.push("referee held and is are the same");
    if (typeof c.source !== "string" || !/^https:\/\//.test(c.source)) p.push("referee needs the source page (https)");
  }
  if (c.cardDate !== undefined) {
    const a = /^wikipedia:event:[\w:.-]{1,180}$/.test(String(c.cardDate)) ? null : id(c.cardDate, "cardDate"); /* round 337: a card written for a Wikipedia fight too */ if (a) p.push(a);
    const day = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
    if (!day(c.from) || !day(c.to)) p.push("cardDate needs from and to dates (yyyy-mm-dd)");
    else if (c.from === c.to) p.push("cardDate from and to are the same date");
    if (typeof c.source !== "string" || !/^https:\/\//.test(c.source)) p.push("cardDate needs the source page (https)");
  }
  if (c.dateChecked !== undefined) {
    const a = id(c.dateChecked, "dateChecked"); if (a) p.push(a);
    if (!(typeof c.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(c.date) && !Number.isNaN(Date.parse(c.date)))) p.push("dateChecked needs the date (yyyy-mm-dd)");
    if (typeof c.source !== "string" || !/^https:\/\//.test(c.source)) p.push("dateChecked needs the source page (https)");
  }
  if (c.cardPlace !== undefined) {
    const a = /^wikipedia:event:[\w:.-]{1,180}$/.test(String(c.cardPlace)) ? null : id(c.cardPlace, "cardPlace"); /* round 338: as cardDate */ if (a) p.push(a);
    const text = (v: unknown) => typeof v === "string" && v.trim().length > 0 && v.length <= 120;
    if (!c.was || !text(c.was.city) || !text(c.was.country)) p.push("cardPlace needs was: the held city and country");
    if (!c.place || !text(c.place.city) || !text(c.place.country) || (c.place.venue !== undefined && !text(c.place.venue))) p.push("cardPlace needs place: the right city and country (and venue, if given)");
    else if (c.was && c.was.city === c.place.city && c.was.country === c.place.country && c.place.venue === undefined) p.push("cardPlace was and place are the same");
    if (typeof c.source !== "string" || !/^https:\/\//.test(c.source)) p.push("cardPlace needs the source page (https)");
  }
  if (!c.drop && !c.moveCard && c.result === undefined && c.cardDate === undefined && c.dateChecked === undefined && c.cardPlace === undefined && c.notHeld === undefined && c.titles === undefined && c.scores === undefined && c.referee === undefined && c.remove === undefined) p.push("an entry needs drop/keep, moveCard, result, cardDate, dateChecked, cardPlace, notHeld, titles, scores, referee or remove");
  if ([!!c.drop, !!c.moveCard, c.result !== undefined, c.cardDate !== undefined, c.dateChecked !== undefined, c.cardPlace !== undefined, c.notHeld !== undefined, c.titles !== undefined, c.scores !== undefined, c.referee !== undefined, c.remove !== undefined].filter(Boolean).length > 1) p.push("one change per entry");
  if (typeof c.reason !== "string" || c.reason.trim().length < 10) p.push("reason is required");
  if (typeof c.decided !== "string" || !/\d{4}-\d{2}-\d{2}/.test(c.decided)) p.push("decided needs who and the date (yyyy-mm-dd)");
  return p;
}

export function loadFightCorrections(file = correctionsFile()): FightCorrection[] {
  if (!fs.existsSync(file)) return [];
  const list = JSON.parse(fs.readFileSync(file, "utf8")) as FightCorrection[];
  if (!Array.isArray(list)) throw new Error(`${file}: a list of corrections is expected`);
  list.forEach((c, i) => { const p = correctionProblems(c); if (p.length) throw new Error(`${file}: entry ${i + 1}: ${p.join("; ")}`); });
  return list;
}

/**
 * Round 348: a correction entered by hand on the site (the accounts database) and an entry of this file may speak about the same field of one fight. The later
 * decision stands. Which fields of which fight this file decides, and the day each was decided; read again only when the file changes, as pages ask.
 */
type Decided = { fields: Map<string, string>; off: Map<string, { reason: string; source: string }> };
let decidedCache: ({ key: string } & Decided) | null = null;
function decidedByFile(): Decided {
  const file = correctionsFile();
  let key = `${file}|none`;
  try { const st = fs.statSync(/* turbopackIgnore: true */ file); key = `${file}|${st.mtimeMs}|${st.size}`; } catch { /* no file: nothing decided */ }
  if (decidedCache?.key === key) return decidedCache;
  const fields: Decided["fields"] = new Map(), off: Decided["off"] = new Map();
  const put = (ext: string, field: string, day: string) => { const k = `${field}|${ext}`; if (day > (fields.get(k) ?? "")) fields.set(k, day); };
  try {
    for (const c of loadFightCorrections(file)) {
      const day = /\d{4}-\d{2}-\d{2}/.exec(c.decided)![0];
      if (c.result) {
        put(c.result, "result", day); put(c.result, "method", day);
        if (c.endRound !== undefined) put(c.result, "end_round", day);
        if (c.rounds !== undefined) put(c.result, "rounds", day);
      }
      if (c.titles) put(c.titles, "title", day);
      if (c.scores) put(c.scores, "scores", day);
      if (c.notHeld) off.set(c.notHeld, { reason: c.reason, source: c.source! });
    }
  } catch (e) { console.error("fight corrections not read:", (e as Error).message); }
  decidedCache = { key, fields, off };
  return decidedCache;
}
/** Round 350: why a fight the file gives as never held did not take place, and the page that says so, for the fight's own page. Null for a fight the supplier cancelled. */
const notHeldNote = (boutExt: string) => decidedByFile().off.get(boutExt) ?? null;
/** The same by the fight's database id. */
export function whyCancelled(db: DatabaseSync, boutId: number): { reason: string; source: string } | null {
  const ext = (db.prepare("SELECT external_id e FROM bouts WHERE id = ?").get(boutId) as { e: string } | undefined)?.e;
  return ext ? notHeldNote(ext) : null;
}
/** Whether an entry of the file, decided the same day or later, replaces a hand correction to this field of this fight made at `at`. */
export function replacedByEntry(boutExt: string, field: string, at: string | null): boolean {
  const day = decidedByFile().fields.get(`${field}|${boutExt}`);
  return !!day && (at ?? "").slice(0, 10) <= day;
}

/** Round 316: what only the card that goes holds (its poster, promoter, venue, attendance, broadcaster) is kept on the card the fights move to; nothing held there is changed. */
function fillCard(db: DatabaseSync, from: number, to: number) {
  const cols = new Set((db.prepare("PRAGMA table_info(events)").all() as { name: string }[]).map((c) => c.name));
  for (const f of ["venue", "poster_url", "promoter_org_id", "attendance"]) if (cols.has(f))
    db.prepare(`UPDATE events SET ${f} = (SELECT ${f} FROM events WHERE id = ?) WHERE id = ? AND COALESCE(${f}, '') = ''`).run(from, to);
  // the broadcaster's name and its page go together: never one card's name with the other's page
  if (cols.has("broadcaster") && cols.has("broadcaster_org_id"))
    db.prepare("UPDATE events SET (broadcaster, broadcaster_org_id) = (SELECT broadcaster, broadcaster_org_id FROM events WHERE id = ?) WHERE id = ? AND COALESCE(broadcaster, '') = '' AND broadcaster_org_id IS NULL").run(from, to);
}

export interface FightCorrectionResult { /** round 332: fights whose titles were changed */ titlesSet?: number; /** round 344: fights given the judges' scores a report gives */ scoresSet?: number; /** round 347: fights given the right referee, or none in place of a wrong one */ refereesSet?: number; dropped: number; cardsMoved: number; fightsMoved: number; resultsSet: number; cardsRedated: number; cardsPlaced: number; /** round 330: fights marked as never held */ notHeld: number; /** round 337: fights from Wikipedia taken away (the wrong fighter was linked) */ removed?: number; /** round 330: the fighters (row ids) whose results were set, for the disputed mark */ touched: number[]; waiting: string[] }

const tableExists = (db: DatabaseSync, t: string) => !!db.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);

/** Applies the corrections in order, in one transaction. `waiting` names the entries that found nothing to keep (left alone). Ratings are the caller's to recompute. */
export function applyFightCorrections(db: DatabaseSync, list: FightCorrection[] = loadFightCorrections()): FightCorrectionResult {
  const out: FightCorrectionResult = { dropped: 0, cardsMoved: 0, fightsMoved: 0, resultsSet: 0, cardsRedated: 0, cardsPlaced: 0, notHeld: 0, touched: [], waiting: [] };
  if (!list.length) return out;
  const boutId = (ext: string) => (db.prepare("SELECT id FROM bouts WHERE external_id = ?").get(ext) as { id: number } | undefined)?.id;
  const eventId = (ext: string) => (db.prepare("SELECT id FROM events WHERE external_id = ?").get(ext) as { id: number } | undefined)?.id;
  const boutTables = BOUT_TABLES.filter((t) => tableExists(db, t)), eventTables = EVENT_TABLES.filter((t) => tableExists(db, t));
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const c of list) {
      if (c.drop && c.keep) {
        const drop = boutId(c.drop), keep = boutId(c.keep);
        if (drop === undefined) continue; // already gone
        if (keep === undefined) { out.waiting.push(`${c.drop} (the copy to keep, ${c.keep}, is not in this database)`); continue; }
        dropCopy(db, drop, keep, boutTables);
        out.dropped++;
      } else if (c.moveCard) {
        const from = eventId(c.moveCard.from), to = eventId(c.moveCard.to);
        if (from === undefined) continue;
        if (to === undefined) { out.waiting.push(`card ${c.moveCard.from} (the card to move to, ${c.moveCard.to}, is not in this database)`); continue; }
        out.fightsMoved += Number(db.prepare("UPDATE bouts SET event_id = ? WHERE event_id = ?").run(to, from).changes);
        fillCard(db, from, to);
        for (const t of eventTables) {
          db.prepare(`UPDATE OR IGNORE ${t} SET event_id = ? WHERE event_id = ?`).run(to, from);
          db.prepare(`DELETE FROM ${t} WHERE event_id = ?`).run(from);
        }
        db.prepare("DELETE FROM events WHERE id = ?").run(from);
        out.cardsMoved++;
      } else if (c.result !== undefined) {
        const r = resultChange(db, c);
        if (r === "missing") continue;
        if (r === "no fighter") { out.waiting.push(`${c.result} (the winner, ${c.winner}, is not in this fight)`); continue; }
        if (r === "changed") { out.resultsSet++; const x = resultRow(db, c.result)!; out.touched.push(x.redId, x.blueId); }
      } else if (c.remove !== undefined) {
        const bout = db.prepare("SELECT id, event_id ev, red_id r, blue_id u FROM bouts WHERE external_id = ?").get(c.remove) as { id: number; ev: number; r: number; u: number } | undefined;
        if (!bout) continue; // already gone
        for (const t of boutTables) db.prepare(`DELETE FROM ${t} WHERE bout_id = ?`).run(bout.id);
        db.prepare("DELETE FROM bouts WHERE id = ?").run(bout.id);
        emptyWikiCard(db, bout.ev);
        out.touched.push(bout.r, bout.u);
        out.removed = (out.removed ?? 0) + 1;
      } else if (c.notHeld !== undefined) {
        const st = notHeldState(db, c);
        if (st === "has result") { out.waiting.push(`${c.notHeld} (given as never held, but it has a result now)`); continue; }
        if (st === "differs") { db.prepare("UPDATE bouts SET status = 'cancelled' WHERE external_id = ?").run(c.notHeld); out.notHeld++; }
      } else if (c.titles !== undefined) {
        const st = titlesState(db, c);
        if (st === "other") { out.waiting.push(`${c.titles} (its titles are not the ones the entry corrects: ${heldTitles(db, c.titles)!.join(", ") || "none"})`); continue; }
        if (st !== "differs") continue;
        const org = (db.prepare("SELECT id, name FROM orgs").all() as { id: number; name: string }[]).find((o) => c.is!.length && (bodyCode(o.name) ?? o.name) === (/^The Ring/.test(c.is![0]) ? "The Ring" : c.is![0].slice(0, 3)));
        db.prepare("UPDATE bouts SET title = ?, title_org_id = ?, more_titles = ?, weight_class = COALESCE(?, weight_class) WHERE external_id = ?").run(c.is![0] ?? null, org?.id ?? null, c.is!.length > 1 ? JSON.stringify(c.is!.slice(1)) : null, c.division ?? null, c.titles);
        out.titlesSet = (out.titlesSet ?? 0) + 1;
      } else if (c.scores !== undefined) {
        const st = scoresState(db, c);
        if (st === "other") { out.waiting.push(`${c.scores} (the supplier's scores are not the ones the entry corrects)`); continue; }
        if (st !== "differs") continue;
        if (!hasReportScores(db)) db.exec("ALTER TABLE bouts ADD COLUMN report_scores TEXT"); // a database not yet opened by this version
        db.prepare("UPDATE bouts SET report_scores = ? WHERE external_id = ?").run(JSON.stringify(c.is), c.scores);
        out.scoresSet = (out.scoresSet ?? 0) + 1;
      } else if (c.referee !== undefined) {
        const st = refereeState(db, c);
        if (st === "other") { out.waiting.push(`${c.referee} (its referee is ${heldReferees(db, c.referee)!.join(", ")}, not the one the entry corrects)`); continue; }
        if (st !== "differs") continue;
        const bout = boutId(c.referee)!;
        db.prepare("DELETE FROM officials WHERE bout_id = ? AND role = 'referee'").run(bout);
        if (c.is!.length) db.prepare("INSERT INTO officials (bout_id, role, person_id, seat) VALUES (?, 'referee', ?, NULL)").run(bout, personFor(db, c.is![0]));
        out.refereesSet = (out.refereesSet ?? 0) + 1;
      } else if (c.cardDate !== undefined) {
        const st = cardDateState(db, c);
        if (st === "other") { out.waiting.push(`card ${c.cardDate} (dated ${(db.prepare("SELECT date FROM events WHERE external_id = ?").get(c.cardDate) as { date: string }).date}, not ${c.from})`); continue; }
        if (st !== "differs") continue;
        db.prepare("UPDATE events SET date = ? WHERE external_id = ? AND date = ?").run(c.to!, c.cardDate, c.from!);
        out.cardsRedated++;
      } else if (c.cardPlace !== undefined) {
        const st = cardPlaceState(db, c);
        if (st === "other") { const ev = db.prepare("SELECT city, country FROM events WHERE external_id = ?").get(c.cardPlace) as { city: string | null; country: string | null }; out.waiting.push(`card ${c.cardPlace} (held at ${ev.city}, ${ev.country}, not ${c.was!.city}, ${c.was!.country})`); continue; }
        if (st !== "differs") continue;
        db.prepare("UPDATE events SET venue = COALESCE(?, venue), city = ?, country = ? WHERE external_id = ? AND city = ? AND country = ?")
          .run(c.place!.venue ?? null, c.place!.city, c.place!.country, c.cardPlace, c.was!.city, c.was!.country);
        out.cardsPlaced++;
      }
    }
    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
    throw e;
  }
  return out;
}

/** The cards merged into another (moveCard entries): from -> to. */
export const movedCards = (list: FightCorrection[]) => new Map(list.filter((c) => c.moveCard).map((c) => [c.moveCard!.from, c.moveCard!.to]));

type ResultRow = { id: number; red: string; blue: string; redId: number; blueId: number; winner: number | null; method: string | null; endRound: number | null; roundTime: string | null; rounds: number | null; status: string | null };
const resultRow = (db: DatabaseSync, ext: string) => db.prepare(`SELECT b.id, r.external_id red, u.external_id blue, b.red_id redId, b.blue_id blueId, b.winner_id winner,
  b.method, b.end_round endRound, b.round_time roundTime, b.rounds, b.status FROM bouts b JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id WHERE b.external_id = ?`).get(ext) as ResultRow | undefined;

/** What a result entry asks of the held fight: the winner's row id (null for a draw), or why it cannot be set. */
function wantedWinner(row: ResultRow, c: FightCorrection): number | null | "no fighter" {
  if (c.winner === "draw") return null;
  return c.winner === row.red ? row.redId : c.winner === row.blue ? row.blueId : "no fighter";
}

/** Round 332: the titles a fight holds, the one it is listed under first; undefined when it is not held. */
function heldTitles(db: DatabaseSync, ext: string): string[] | undefined {
  const row = db.prepare("SELECT title, more_titles more FROM bouts WHERE external_id = ?").get(ext) as { title: string | null; more: string | null } | undefined;
  return row && (row.title ? [row.title, ...(parseTitles(row.more) ?? [])] : []);
}
/** Whether a titles entry is in place, would change the fight (it holds the wrong titles the entry names), finds other titles ("other": left alone), or the fight is not held. */
export function titlesState(db: DatabaseSync, c: FightCorrection): "missing" | "same" | "differs" | "other" {
  const now = c.titles ? heldTitles(db, c.titles) : undefined;
  if (!now) return "missing";
  const low = (l: string[]) => l.map((x) => x.toLowerCase()).sort(); // the supplier writes "Light heavyweight" too: a capital is no difference (round 335)
  const is = (l?: string[]) => JSON.stringify(low(l ?? [])) === JSON.stringify(low(now));
  const division = c.division === undefined || (db.prepare("SELECT weight_class w FROM bouts WHERE external_id = ?").get(c.titles!) as { w: string }).w === c.division;
  return is(c.is) && division ? "same" : is(c.held) || is(c.is) || (c.wasTitles && is(c.wasTitles)) ? "differs" : "other";
}

const hasReportScores = (db: DatabaseSync) => (db.prepare("PRAGMA table_info(bouts)").all() as { name: string }[]).some((x) => x.name === "report_scores");
/** Round 344: whether a scores entry is in place, would be put beside the supplier's scores it names, finds others there ("other": left alone), or the fight is not held. */
export function scoresState(db: DatabaseSync, c: FightCorrection): "missing" | "same" | "differs" | "other" {
  const row = c.scores ? db.prepare(`SELECT vendor_scores v, ${hasReportScores(db) ? "report_scores" : "NULL"} r FROM bouts WHERE external_id = ?`).get(c.scores) as { v: string | null; r: string | null } | undefined : undefined;
  if (!row) return "missing";
  if (row.r === JSON.stringify(c.is)) return "same";
  let now: unknown = [];
  try { now = row.v ? JSON.parse(row.v) : []; } catch { /* unreadable: not the ones the entry names */ now = null; }
  return JSON.stringify(now) === JSON.stringify(c.held) ? "differs" : "other";
}

/** Round 347: the referee a fight holds (none, one, or more); undefined when the fight is not held. */
function heldReferees(db: DatabaseSync, ext: string): string[] | undefined {
  const b = db.prepare("SELECT id FROM bouts WHERE external_id = ?").get(ext) as { id: number } | undefined;
  return b && (db.prepare("SELECT p.name FROM officials o JOIN people p ON p.id = o.person_id WHERE o.bout_id = ? AND o.role = 'referee' ORDER BY p.name").all(b.id) as { name: string }[]).map((x) => x.name);
}
/** Round 347: whether a referee entry is in place, would change the fight (it holds the wrong one, or none), finds another ("other": left alone), or the fight is not held. */
export function refereeState(db: DatabaseSync, c: FightCorrection): "missing" | "same" | "differs" | "other" {
  const now = c.referee ? heldReferees(db, c.referee) : undefined;
  if (!now) return "missing";
  const is = (l?: string[]) => JSON.stringify((l ?? []).map(foldName)) === JSON.stringify(now.map(foldName));
  return is(c.is) ? "same" : is(c.held) || !now.length ? "differs" : "other";
}

/** Round 330: whether a fight given as never held is shown so ("same"), is not held at all ("missing"), has a result ("has result": left alone), or would be marked. */
export function notHeldState(db: DatabaseSync, c: FightCorrection): "missing" | "has result" | "same" | "differs" {
  const row = c.notHeld ? resultRow(db, c.notHeld) : undefined;
  if (!row) return "missing";
  return row.method || row.winner !== null ? "has result" : row.status === "cancelled" ? "same" : "differs";
}

/** Whether a result entry is already in place on the held fight ("same"), not held ("missing"), names a fighter not in it, or would change it. */
export function resultState(db: DatabaseSync, c: FightCorrection): "missing" | "no fighter" | "same" | "differs" {
  const row = c.result ? resultRow(db, c.result) : undefined;
  if (!row) return "missing";
  const w = wantedWinner(row, c);
  if (w === "no fighter") return "no fighter";
  const same = row.winner === w && row.method === c.method && (c.endRound === undefined || row.endRound === c.endRound) && (c.roundTime === undefined || row.roundTime === c.roundTime) && (c.rounds === undefined || row.rounds === c.rounds);
  return same ? "same" : "differs";
}

function resultChange(db: DatabaseSync, c: FightCorrection): "missing" | "no fighter" | "same" | "changed" {
  const state = resultState(db, c);
  if (state !== "differs") return state;
  const row = resultRow(db, c.result!)!;
  const w = wantedWinner(row, c) as number | null;
  db.prepare("UPDATE bouts SET winner_id = ?, method = ?, end_round = COALESCE(?, end_round), round_time = COALESCE(?, round_time), rounds = COALESCE(?, rounds) WHERE id = ?")
    .run(w, c.method!, c.endRound ?? null, c.roundTime ?? null, c.rounds ?? null, row.id);
  return "changed";
}

/** Removes the copy `drop`: rows the kept copy lacks move over; the rest go with the copy (a key that would clash means the kept copy already has that row). */
function dropCopy(db: DatabaseSync, drop: number, keep: number, boutTables: readonly string[]) {
  for (const t of boutTables) {
    db.prepare(`UPDATE OR IGNORE ${t} SET bout_id = ? WHERE bout_id = ?`).run(keep, drop);
    db.prepare(`DELETE FROM ${t} WHERE bout_id = ?`).run(drop);
  }
  const ev = (db.prepare("SELECT event_id ev FROM bouts WHERE id = ?").get(drop) as { ev: number }).ev;
  db.prepare("DELETE FROM bouts WHERE id = ?").run(drop);
  emptyWikiCard(db, ev);
}
/** Round 337: a card written for one Wikipedia fight goes with it (a supplier's card stays, whatever is on it). */
function emptyWikiCard(db: DatabaseSync, ev: number) {
  db.prepare("DELETE FROM events WHERE id = ? AND external_id LIKE 'wikipedia:event:%' AND NOT EXISTS (SELECT 1 FROM bouts WHERE event_id = ?)").run(ev, ev);
}

type PairRow = { id: number; ext: string; date: string; x: number; y: number; winner: number | null; method: string | null; cards: number; red: string; blue: string };
const gap = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

/** Every fight (cancelled ones aside) of each pair of fighters who meet more than once, by pair and date: grouped first, so a whole league takes a moment, not a pass over every two fights. */
function repeatedPairs(db: DatabaseSync): PairRow[] {
  return db.prepare(`WITH p AS (SELECT min(red_id, blue_id) x, max(red_id, blue_id) y FROM bouts WHERE COALESCE(status, '') <> 'cancelled' GROUP BY 1, 2 HAVING count(*) > 1)
    SELECT z.id, z.external_id ext, e.date, p.x, p.y, z.winner_id winner, z.method,
      (z.vendor_scores IS NOT NULL) + (SELECT count(*) FROM scorecards s WHERE s.bout_id = z.id) cards, r.name red, u.name blue
    FROM p JOIN bouts z ON z.red_id IN (p.x, p.y) AND z.blue_id IN (p.x, p.y) AND z.red_id <> z.blue_id AND COALESCE(z.status, '') <> 'cancelled'
    JOIN events e ON e.id = z.event_id JOIN boxers r ON r.id = z.red_id JOIN boxers u ON u.id = z.blue_id
    ORDER BY p.x, p.y, e.date, z.external_id`).all() as PairRow[];
}

export interface StoredMerge { kept: string; dropped: string[]; fighters: string; date: string }

/**
 * The importer's rule for one fight listed twice (mergeDuplicateFights), applied to what is already stored, so copies that came in on different nights
 * (an update only sees its own batch) are found too: the same two fighters, copies a day or less apart unless their results disagree, or up to a week
 * apart when a result tells them apart (at least one has a result, and no two results disagree). The copy with the result is kept, then the one with
 * scorecards, then the lowest id; what hangs on the others moves to it. Copies the rule cannot settle are left for `npm run duplicates` and a person.
 * Ratings are the caller's to recompute.
 */
export function mergeStoredDuplicates(db: DatabaseSync): StoredMerge[] {
  const rows = repeatedPairs(db);
  if (!rows.length) return [];
  const hasResult = (r: PairRow) => r.method !== null && r.method !== "NC";
  const verdict = (r: PairRow) => (r.winner !== null ? `w${r.winner}` : String(r.method));
  // runs: one pair's copies, each within a week of the one before
  const runs: PairRow[][] = [];
  for (const r of rows) {
    const last = runs[runs.length - 1];
    if (last && last[0].x === r.x && last[0].y === r.y && gap(last[last.length - 1].date, r.date) <= 7) last.push(r); else runs.push([r]);
  }
  const out: StoredMerge[] = [];
  const boutTables = BOUT_TABLES.filter((t) => tableExists(db, t));
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const run of runs) {
      if (run.length < 2) continue;
      const results = run.filter(hasResult);
      if (new Set(results.map(verdict)).size > 1) continue; // results disagree: nothing is believed
      const span = gap(run[0].date, run[run.length - 1].date);
      if (!results.length && span > 1) continue; // days apart and no result to tell which date is right
      const best = [...run].sort((a, b) => Number(hasResult(b)) - Number(hasResult(a)) || b.cards - a.cards || (a.ext < b.ext ? -1 : 1))[0];
      for (const r of run) if (r !== best) dropCopy(db, r.id, best.id, boutTables);
      out.push({ kept: best.ext, dropped: run.filter((r) => r !== best).map((r) => r.ext), fighters: `${best.red} v ${best.blue}`, date: best.date });
    }
    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
    throw e;
  }
  return out;
}

export interface DuplicatePair {
  red: string; blue: string;
  copies: { ext: string; date: string; card: string; cardExt: string; city: string | null; result: string; fightsOnCard: number; attached: Record<string, number> }[];
  corrected: boolean;
}

/** The same two fighters twice within `days` days (cancelled fights aside): what the duplicates report lists. Read-only. */
export function findDuplicateFights(db: DatabaseSync, days = 7, list: FightCorrection[] = []): DuplicatePair[] {
  const rows = repeatedPairs(db), pairs: { a: string; b: string }[] = [];
  for (let i = 1; i < rows.length; i++) if (rows[i].x === rows[i - 1].x && rows[i].y === rows[i - 1].y && gap(rows[i - 1].date, rows[i].date) <= days) pairs.push({ a: rows[i - 1].ext, b: rows[i].ext });
  const tables = BOUT_TABLES.filter((t) => t !== "rating_history" && tableExists(db, t));
  const copy = (ext: string) => {
    const r = db.prepare(`SELECT b.id, b.external_id ext, e.date, e.name card, e.external_id cardExt, e.city, b.method, b.end_round, w.name winner, r.name red, u.name blue,
        (SELECT count(*) FROM bouts z WHERE z.event_id = e.id) fightsOnCard
      FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id LEFT JOIN boxers w ON w.id = b.winner_id WHERE b.external_id = ?`).get(ext) as Record<string, string | number | null>;
    const attached: Record<string, number> = {};
    for (const t of tables) { const n = Number((db.prepare(`SELECT count(*) n FROM ${t} WHERE bout_id = ?`).get(r.id) as { n: number }).n); if (n) attached[t] = n; }
    const result = r.method ? `${r.winner ? `${r.winner} ` : ""}${r.method}${r.end_round ? ` R${r.end_round}` : ""}` : "no result";
    return { red: String(r.red), blue: String(r.blue), c: { ext, date: String(r.date), card: String(r.card), cardExt: String(r.cardExt), city: (r.city as string) ?? null, result, fightsOnCard: Number(r.fightsOnCard), attached } };
  };
  const covered = new Set(list.flatMap((c) => (c.drop ? [c.drop, c.keep!] : [])));
  return pairs.map((p) => {
    const a = copy(p.a), b = copy(p.b);
    return { red: a.red, blue: a.blue, copies: [a.c, b.c], corrected: covered.has(p.a) && covered.has(p.b) };
  });
}

/** Round 302: the cards whose held date a source confirms (dateChecked entries): event id to the checked date. */
export const checkedCardDates = (list: FightCorrection[]) => new Map(list.filter((c) => c.dateChecked && c.date).map((c) => [c.dateChecked!, c.date!]));

/** Whether a dateChecked entry still speaks: "same" (the card holds the checked date), "other" (the supplier has since redated it), "missing". */
export function dateCheckedState(db: DatabaseSync, c: FightCorrection): "missing" | "same" | "other" {
  const ev = db.prepare("SELECT date FROM events WHERE external_id = ?").get(c.dateChecked ?? "") as { date: string } | undefined;
  return !ev ? "missing" : ev.date === c.date ? "same" : "other";
}

/** Whether a cardDate entry is in place ("same": the card is dated `to`), would change it ("differs": dated `from`), finds the card dated otherwise
 *  ("other": left alone and reported), or the card is not held ("missing"). */
export function cardDateState(db: DatabaseSync, c: FightCorrection): "missing" | "same" | "differs" | "other" {
  const ev = db.prepare("SELECT date FROM events WHERE external_id = ?").get(c.cardDate ?? "") as { date: string } | undefined;
  if (!ev) return "missing";
  return ev.date === c.to ? "same" : ev.date === c.from ? "differs" : "other";
}

/** Round 303: whether a cardPlace entry is in place ("same": the card is at `place`), would change it ("differs": held at `was`), finds the card
 *  somewhere else ("other": left alone and reported), or the card is not held ("missing"). */
export function cardPlaceState(db: DatabaseSync, c: FightCorrection): "missing" | "same" | "differs" | "other" {
  const ev = db.prepare("SELECT venue, city, country FROM events WHERE external_id = ?").get(c.cardPlace ?? "") as { venue: string | null; city: string | null; country: string | null } | undefined;
  if (!ev || !c.place || !c.was) return "missing";
  if (ev.city === c.place.city && ev.country === c.place.country && (c.place.venue === undefined || ev.venue === c.place.venue)) return "same";
  return ev.city === c.was.city && ev.country === c.was.country ? "differs" : "other";
}

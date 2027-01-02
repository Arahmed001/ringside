import { boxerIdOf } from "../boxer-id";
import { DIVISIONS } from "../divisions";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fetchPage } from "../importers/wikipedia-champions";
import { applyFight, divisionOf, fightOf, noteDivision, readHeld, sameName, spelledClose } from "./fights";
import { namesShareWord } from "../name-words";
import { heldCount, officialTotals, ownDates, wikiDates, wrongPerson } from "../wrong-era";
import { recordRowsOf, type RecordRow } from "./results";
import { WIKI_BOUT_PREFIX } from "../wiki-bouts";
import type { ApplyOutcome, Change, WatchContext, WatchResult, WatchSource } from "./types";

/**
 * Round 234 (the owner's option 4, 2026-12-21): fights between two boxers we already hold, told by a held boxer's Wikipedia "Professional boxing record"
 * table, on a night we hold no card for either of them: Tyson v Holyfield II (1997), and the years before the vendor's data begins (1995). Unlike
 * wikipedia:fights (§347), which only fills a card we hold, an approved fight here also writes its card, named "A vs. B" after the two boxers and placed
 * where the row's location cell says. No boxer is ever made. Each fight is a pending proposal an administrator approves (decision A); a single article is
 * enough (C) and shown as such; when the opponent's own article is read and does not have the fight, or tells it differently, nothing is proposed.
 * Only boxers with a stored article title are read: their article is known to be theirs.
 */
export const HISTORY_SOURCE_ID = "wikipedia:history";
export const HISTORY_EVENT_PREFIX = `${WIKI_BOUT_PREFIX}event:`;
/** Only fights at least this old: recent cards are the vendor's to bring (Fury v Joshua, 11 December 2026, came up before the vendor had loaded it). */
export const MIN_AGE_DAYS = 730;
/** Round 246: how many fighters' records a run reads between two saves of what it has found. */
export const CHECKPOINT_EVERY = 150;

type Held = ReturnType<typeof readHeld>;
type Boxer = Held["boxers"][number];

export { placeOf } from "../place"; // round 256: moved, so the method check can read a place without the watcher
import { isCountry, placeOf } from "../place";

const TITLES = new WeakMap<Held, Map<string, Boxer[]>>();
/** Held fighters by their article title (built once per run). */
function titlesOf(h: Held): Map<string, Boxer[]> {
  let m = TITLES.get(h);
  if (!m) { m = new Map(); for (const b of h.boxers) if (b.title) { const t = b.title.replace(/_/g, " "); (m.get(t) ?? m.set(t, []).get(t)!).push(b); } TITLES.set(h, m); }
  return m;
}

/** The one held boxer, other than the holder, a row's opponent names; null when none or more than one. Born 16 to 50 years before the fight when we know the year. */
export function opponentOf(h: Held, holder: Boxer, row: RecordRow, born: Map<number, number | null>): Boxer | null {
  const words = row.opponent.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 1);
  const seen = new Set<Boxer>();
  for (const w of words.slice(-2)) for (const b of h.byWord.get(w) ?? []) seen.add(b);
  const year = Number(row.date.slice(0, 4));
  // round 244: the article the cell links to, when exactly one held fighter has it ("[[Ken Norton|Kenny Norton]]"), names him whatever the text says
  const linked = row.opponentLink ? (titlesOf(h).get(row.opponentLink) ?? []).filter((b) => b.id !== holder.id) : [];
  const fits = linked.length === 1 ? linked : [...seen].filter((b) => b.id !== holder.id && [b.name, ...b.aliases].some((n) => sameName(n, row.opponent)));
  if (fits.length !== 1) return null;
  const y = born.get(fits[0].id);
  return y && (year - y < 16 || year - y > 50) ? null : fits[0];
}

/**
 * Round 337: a cell that links one fighter and shows another's name ("[[Sam Langford|Sandy Ferguson]]" in Sam McVey's record) is a slip in the article. True when nothing the
 * cell shows is a name, alias or nickname of the linked fighter, nor a word of one ("Kenny Norton" for Ken Norton, "Prince Naseem" for Naseem Hamed are fine): then only the
 * linked fighter's own article, having the fight that night, makes it his.
 */
export function shownAsAnother(row: RecordRow, b: { name: string; aliases: string[]; nickname?: string | null; title: string | null }): boolean {
  const names = [b.name, ...b.aliases, b.nickname ?? "", (b.title ?? "").replace(/_/g, " ").replace(/\s*\(.*\)$/, "")].filter(Boolean);
  return !names.some((n) => sameName(n, row.opponent) || namesShareWord(n, row.opponent) || spelledClose(row.opponent, n));
}

/** Round 337: the two boxers' fight whose card was written for this date, whatever the card is dated now (a cardDate correction moves the date and not the id). */
const writtenFor = (h: Held, a: Boxer, b: Boxer, date: string) => (h.byBoxer.get(a.id) ?? []).some((q) => q.status !== "cancelled" && (q.r === b.id || q.u === b.id) && (q.x ?? "").startsWith(`${WIKI_BOUT_PREFIX}${HISTORY_EVENT_PREFIX}${date}:`));

/** Why no card may be written for this fight: either boxer already fights within a day, or the two meet within three days, on a card held. */
export function busy(h: Held, a: Boxer, b: Boxer, date: string): string | null {
  const around = (x: Boxer, days: number) => (h.byBoxer.get(x.id) ?? []).filter((q) => q.status !== "cancelled" && Math.abs(Date.parse(q.date) - Date.parse(date)) <= days * 86400000);
  if (around(a, 3).some((q) => q.r === b.id || q.u === b.id)) return "the two already meet on a card held within three days";
  if (around(a, 1).length || around(b, 1).length) return "one of them already has a fight held that night";
  return null;
}

/**
 * Round 236: how far apart the vendor's date and Wikipedia's may be and still be one fight. The 2026-12-22 check found 16 of 593 proposals were fights the vendor
 * holds under another date, 6 to 92 days off (Usyk v Mendoza a week, Felix Cash v Cullen and Jesse Hart v Gavronski exactly three months: a month slip).
 */
export const SHIFT_DAYS = 120;
/** The vendor's fight of the same two boxers within SHIFT_DAYS with the same outcome (the same winner, or both without one): this fight under another date. */
export function shiftedTwin(h: Held, a: Boxer, b: Boxer, date: string, winnerId: number | null): { date: string } | null {
  const t = Date.parse(date);
  const q = (h.byBoxer.get(a.id) ?? []).find((q) => q.status !== "cancelled" && !(q.x ?? "").startsWith(WIKI_BOUT_PREFIX) && (q.r === b.id || q.u === b.id)
    && Math.abs(Date.parse(q.date) - t) <= SHIFT_DAYS * 86400000 && (q.w ?? null) === winnerId);
  return q ? { date: q.date } : null;
}

/**
 * The division: the title note's; else (round 235) the one both boxers' nearest held fights within two years are in, or the heavier of two neighbouring
 * ones, the rule wikipedia:fights uses; else both boxers' stored division when it is the same.
 */
export function divisionFor(row: RecordRow, a: { wc: string | null; noFights?: boolean }, b: { wc: string | null; noFights?: boolean }, near?: () => string | null): { division: string; from: string } | { refused: string } {
  const noted = noteDivision(row);
  if (noted === "none") return { refused: "the title note names bridgerweight, a division we do not keep" };
  if (noted) return { division: noted, from: "title note" };
  const n = near?.();
  if (n) return { division: n, from: "both fighters' nearest held fights (within two years)" };
  if (a.wc && a.wc === b.wc) return { division: a.wc, from: "both fighters' divisions (as we hold them now)" };
  // round 237: two neighbouring stored divisions, the heavier (the nearest-fights rule's catchweight answer), only when one of the two has no fights held to
  // judge by (a fighter added from Wikidata: 1,905 of their fights were refused on a copy for want of a division). A vendor fighter's stored division is
  // where the career is now, no guide to a fight years before; it gave 1,855 fights a guessed division on the copy, so not for them.
  const i = DIVISIONS.findIndex((d) => d.name === a.wc), j = DIVISIONS.findIndex((d) => d.name === b.wc);
  if ((a.noFights || b.noFights) && i >= 0 && j >= 0 && Math.abs(i - j) === 1) return { division: DIVISIONS[Math.max(i, j)]!.name, from: "the heavier of the two fighters' neighbouring divisions (as we hold them now)" };
  return { refused: "no title note names the division, the two boxers' nearest held fights do not settle it, and their divisions differ: the division is not known" };
}

const isOf = (r: RecordRow, b: Boxer) => (!!b.title && r.opponentLink === b.title.replace(/_/g, " ")) || [b.name, ...b.aliases].some((n) => sameName(n, r.opponent));
/**
 * Round 336: the date the other article gives this fight, when it is not the same: a meeting of the two within SHIFT_DAYS with the outcome this row's reverses, that this
 * article does not have under that date. Two real meetings are in both articles, each under its own date, so they never match. `mine` and `theirs`: each article's rows against the other fighter.
 */
export function otherDate(row: RecordRow, mine: RecordRow[], theirs: RecordRow[]): string | null {
  const day = (d: string) => Date.parse(d) / 86400000, near = (a: string, b: string, n: number) => Math.abs(day(a) - day(b)) <= n;
  const back: Record<string, string> = { win: "loss", loss: "win" };
  const fits = theirs.filter((t) => !near(t.date, row.date, 1) && near(t.date, row.date, SHIFT_DAYS) && t.result === (back[row.result] ?? row.result) && !mine.some((m) => near(m.date, t.date, 1)));
  return fits.length === 1 ? fits[0].date : null;
}

interface Told { holder: Boxer; opponent: Boxer; row: RecordRow; page: string; revision: string }

export const historySource: WatchSource = {
  id: HISTORY_SOURCE_ID,
  label: "Wikipedia boxing-record tables (fights between boxers we hold, on nights we hold no card for them)",
  kind: "results",
  terms: "Text CC BY-SA 4.0 (credit Wikipedia, link the article); read through the MediaWiki API with a contact header, cached, one request at a time. A single unofficial source unless both fighters' articles agree: shown to the approver as such.",
  enabled: true,
  async run(ctx: WatchContext): Promise<WatchResult> {
    const res: WatchResult = { changes: [], scope: [], refused: [], compared: 0 };
    const h = readHeld(ctx.main);
    const meta = new Map((ctx.main.prepare("SELECT id, birth_year y, weight_class wc FROM boxers").all() as { id: number; y: number | null; wc: string | null }[]).map((r) => [r.id, r]));
    const born = new Map([...meta].map(([id, r]) => [id, r.y]));
    const totals = officialTotals(ctx.main);
    const missingFile = ctx.fetch.cacheDir ? path.join(ctx.fetch.cacheDir, "_missing-titles.json") : null;
    const missing = new Set<string>(missingFile && !ctx.fetch.refresh ? (() => { try { return JSON.parse(fs.readFileSync(missingFile, "utf8")) as string[]; } catch { return []; } })() : []);
    const pages = new Map<number, { page: string; revision: string; rows: RecordRow[] } | null>();
    const read = async (b: Boxer) => {
      if (pages.has(b.id)) return pages.get(b.id)!;
      let out: { page: string; revision: string; rows: RecordRow[] } | null = null;
      const title = b.title!.replace(/ /g, "_");
      if (!missing.has(title)) {
        try { const p = await fetchPage(title, { ...ctx.fetch, log: ctx.log }); out = { page: p.page, revision: p.revision, rows: recordRowsOf(p.page, p.wikitext) }; res.compared += out.rows.length; }
        catch (e) { if (/has no page/.test((e as Error).message)) missing.add(title); else res.refused.push({ scope: b.name, reason: `could not read ${title}: ${(e as Error).message}` }); }
      }
      pages.set(b.id, out);
      return out;
    };
    const cutoff = new Date(Date.now() - MIN_AGE_DAYS * 86400000).toISOString().slice(0, 10);
    const rating = new Map((ctx.main.prepare("SELECT id, rating FROM boxers").all() as { id: number; rating: number }[]).map((r) => [r.id, r.rating]));
    let pool = h.boxers.filter((b) => b.title);
    if (ctx.boxers?.length) {
      // round 243: only the fighters asked for, by address (a new Hall of Famer has no rating yet, so a run by rating would not reach him)
      const bySlug = new Map((ctx.main.prepare("SELECT id, slug FROM boxers").all() as { id: number; slug: string }[]).map((r) => [r.slug, r.id]));
      const want = new Set<number>();
      for (const s of ctx.boxers) {
        const id = bySlug.get(s.trim().replace(/^.*\/boxers\//, "").replace(/\/$/, ""));
        if (id === undefined) { res.refused.push({ scope: s, reason: "no fighter at that address" }); continue; }
        if (!h.boxers.some((b) => b.id === id && b.title)) { res.refused.push({ scope: s, reason: "no Wikipedia article on record for this fighter" }); continue; }
        want.add(id);
      }
      pool = pool.filter((b) => want.has(b.id));
    }
    // round 244 (the owner's option 1): every fighter with an article and no fight held: a new Hall of Famer has no rating, so the best-rated-first order never reaches him
    if (ctx.unrated) pool = pool.filter((b) => !(h.byBoxer.get(b.id) ?? []).some((q) => q.status !== "cancelled"));
    // round 246 (option 2): with --resume, the fighters an earlier run read are skipped; once every one has been read, the round starts again
    if (ctx.progress && pool.length && pool.every((b) => ctx.progress!.done.has(b.id))) { ctx.progress.reset(); ctx.log?.("every fighter has been read since the last start: starting again from the top"); }
    if (ctx.progress) pool = pool.filter((b) => !ctx.progress!.done.has(b.id));
    const holders = pool.sort((a, b) => (rating.get(b.id) ?? 0) - (rating.get(a.id) ?? 0)).slice(0, ctx.limit ?? Infinity);
    const done = new Set<string>();
    let since = 0;
    const save = () => { if (ctx.checkpoint && res.changes.length) ctx.checkpoint({ ...res, changes: [...res.changes], scope: [...res.scope] }); since = 0; };
    let last: Boxer | null = null;
    try {
      for (const holder of holders) {
        // round 246 (options 1-2): rest between fighters, record each one finished, and store what has been found every CHECKPOINT_EVERY fighters (the
        // fighters recorded as read are written to disk only with a save, so a run cut off never counts one whose proposals were not stored)
        if (last) ctx.progress?.mark(last.id);
        last = holder;
        await ctx.pace?.();
        if (since >= (ctx.checkpointEvery ?? CHECKPOINT_EVERY)) save();
        since++;
        const mine = await read(holder);
        if (!mine) continue;
        for (const row of mine.rows) {
          if (row.date >= cutoff) continue; // a fight of the last two years is the vendor's to bring: a card written now would be doubled when it does
          const opponent = opponentOf(h, holder, row, born);
          if (!opponent) continue;
          // round 282 (the owner's option 1): an opponent found by name whose own held fights are all 15 years or more away is a namesake of another era;
          // a cell that links to their own article is trusted
          const byLink = !!row.opponentLink && (titlesOf(h).get(row.opponentLink) ?? []).some((b) => b.id === opponent.id);
          // round 283 (option 1): and only when their held fights, with this one, go past their official total (or they have none); round 285: judged with
          // their other Wikipedia-added fights of the same era, so one career gets one verdict
          const theirBouts = h.byBoxer.get(opponent.id) ?? [];
          const era = byLink ? null : wrongPerson(opponent.name, ownDates(theirBouts), row.date, { total: totals.get(opponent.id) ?? null, held: heldCount(theirBouts) + 1 }, wikiDates(theirBouts));
          if (era) { res.refused.push({ scope: `${holder.name} v ${row.opponent}, ${row.date}`, reason: `${era}: another person of the name; nothing proposed` }); continue; }
          const [red, blue] = holder.ext < opponent.ext ? [holder, opponent] : [opponent, holder];
          const key = `${row.date}|${red.ext}|${blue.ext}`;
          if (done.has(key)) continue;
          if (writtenFor(h, holder, opponent, row.date) || busy(h, holder, opponent, row.date)) continue; // a card is held for one of them that night: wikipedia:fights's business, or the vendor's
          done.add(key);
          const scope = `history|${row.date}|${red.ext}|${blue.ext}`;
          res.scope.push(scope);
          const told: Told[] = [{ holder, opponent, row, page: mine.page, revision: mine.revision }];
          let lacking: string | null = null;
          // the opponent's own article, when we hold its title: it must have the fight within a day, told the same way
          if (opponent.title) {
            const theirs = await read(opponent);
            if (theirs?.rows.length) {
              const days = [-1, 0, 1].map((d) => new Date(Date.parse(row.date + "T00:00:00Z") + d * 86400000).toISOString().slice(0, 10));
              const back = theirs.rows.filter((r) => days.includes(r.date) && ((!!holder.title && r.opponentLink === holder.title.replace(/_/g, " ")) || [holder.name, ...holder.aliases].some((n) => sameName(n, r.opponent))));
              // round 244 (the owner's option 2): an opponent's article that leaves the fight out (Norton's, of Ali v Norton III) no longer stops it: it is proposed
              // on the one article (decision C), in the one-article group, saying so; more than one row that night still does
              if (back.length > 1) { res.refused.push({ scope: `${holder.name} v ${opponent.name}, ${row.date}`, reason: `${opponent.name}'s article has more than one row for that night; nothing proposed` }); continue; }
              if (back.length === 1) told.push({ holder: opponent, opponent: holder, row: back[0], page: theirs.page, revision: theirs.revision });
              else {
                // round 336: the opponent's article has the fight under another date (Fenech v Payakaroon, 8 May 1987 in one and 8 June in the other): one fight, proposed once
                const other = otherDate(row, mine.rows.filter((r) => isOf(r, opponent)), theirs.rows.filter((r) => isOf(r, holder)));
                if (other) {
                  const theirKey = `${other}|${red.ext}|${blue.ext}`;
                  if (done.has(theirKey) || writtenFor(h, holder, opponent, other) || (h.byBoxer.get(holder.id) ?? []).some((q) => q.status !== "cancelled" && q.date === other && (q.r === opponent.id || q.u === opponent.id))) {
                    res.refused.push({ scope: `${holder.name} v ${opponent.name}, ${row.date}`, reason: `${opponent.name}'s article dates this fight ${other}, and it is held or proposed under that date; nothing proposed` }); continue;
                  }
                  done.add(theirKey);
                }
                lacking = other ? `${opponent.name}'s article dates this fight ${other}` : `${opponent.name}'s article does not have this fight`;
              }
            }
          }
          if (told.length === 1 && shownAsAnother(row, opponent)) {
            res.refused.push({ scope: `${holder.name} v ${row.opponent}, ${row.date}`, reason: `the article's cell shows ${row.opponent} and links ${opponent.name}, whose own article does not have the fight: nothing proposed` }); continue;
          }
          const fights = told.map((t) => fightOf(t.row, t.holder, t.opponent));
          if (fights.some((f) => !f)) { res.refused.push({ scope: `${holder.name} v ${opponent.name}, ${row.date}`, reason: "an article's row does not give the rounds exactly" }); continue; }
          const sig = fights.map((f) => JSON.stringify([f!.winner?.id ?? null, f!.method, f!.endRound, f!.rounds]));
          // round 245 (the owner's option 4): two articles that tell the fight differently (Ali v Archie Moore) no longer drop it: each version is proposed, in a
          // group of its own, for the administrator to pick the one to trust; approving one makes the other no longer true (applyHistory)
          const disputed = sig.length === 2 && sig[0] !== sig[1];
          const versions = disputed ? [0, 1] : [0];
          if (fights.some((f) => shiftedTwin(h, holder, opponent, row.date, f!.winner?.id ?? null))) {
            const twin = fights.map((f) => shiftedTwin(h, holder, opponent, row.date, f!.winner?.id ?? null)).find(Boolean)!;
            res.refused.push({ scope: `${holder.name} v ${opponent.name}, ${row.date}`, reason: `the vendor holds this fight on ${twin.date} (same two boxers, same outcome, within ${SHIFT_DAYS} days): the same fight under another date; nothing proposed` }); continue;
          }
          const none = (x: { id: number }) => !(h.byBoxer.get(x.id) ?? []).some((q) => !(q.x ?? "").startsWith(WIKI_BOUT_PREFIX));
          const div = divisionFor(row, { wc: meta.get(holder.id)?.wc ?? null, noFights: none(holder) }, { wc: meta.get(opponent.id)?.wc ?? null, noFights: none(opponent) }, () => divisionOf(h, holder, opponent, row.date));
          const noted = told.map((t) => noteDivision(t.row)).find((x) => x && x !== "none");
          const d = "refused" in div && noted ? { division: noted, from: "title note" } : div;
          if ("refused" in d) { res.refused.push({ scope: `${holder.name} v ${opponent.name}, ${row.date}`, reason: d.refused }); continue; }
          const place = placeOf(told.map((t) => t.row.location).find(Boolean));
          const name = `${red.name} vs. ${blue.name}`;
          const card = { externalId: `${HISTORY_EVENT_PREFIX}${row.date}:${red.ext}:${blue.ext}`, name, date: row.date, ...place };
          const tell = (i: number) => { const f = fights[i]!, r = told[i].row; return `${f.winner ? `${f.winner.name} won` : r.result === "nc" ? "no contest" : "draw"} by ${r.method}, round ${f.endRound} of ${f.rounds}`; };
          for (const i of versions) {
            const fight = fights[i]!, t = told[i];
            const by = disputed ? `${t.holder.name}'s article` : "";
            const change: Change = {
              kind: "fight_added",
              targetKey: disputed ? `${scope}|told-by|${t.holder.ext}` : scope,
              label: `${holder.name} v ${opponent.name}, ${row.date}${place.city ? ` (${[place.city, place.country].filter(Boolean).join(", ")})` : ""}: ${tell(i)} (${disputed ? `as ${by} tells it; ${told[1 - i].holder.name}'s article says ${tell(1 - i)}; approve one of the two` : `Wikipedia${lacking ? `, one article only: ${lacking}` : ""}`}; no card held that night, a new one is written)`,
              old: null,
              new: { method: fight.method, winner: fight.winner?.name ?? null, endRound: fight.endRound, rounds: fight.rounds, division: d.division, card: name },
              evidence: {
                page: t.page, revision: t.revision, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(t.page)}#Professional_boxing_record`, quote: t.row.quote,
                corroboration: disputed ? "the two fighters' articles disagree" : told.length === 2 ? "both fighters' articles agree" : "single unofficial source",
                ...(lacking ? { note: lacking } : {}),
                ...(!disputed && told.length === 2 ? { alsoPage: told[1].page } : {}), // round 246: the other article, for the spot check's links
                ...(disputed ? { disputed: { toldBy: t.holder.name, otherVersion: `${told[1 - i].holder.name}'s article: ${tell(1 - i)}`, otherPage: told[1 - i].page, otherQuote: told[1 - i].row.quote } } : {}),
                divisionFrom: d.from,
                apply: { eventExternalId: card.externalId, newCard: card, redExternalId: red.ext, blueExternalId: blue.ext, winnerExternalId: fight.winner?.ext ?? null, method: fight.method, endRound: fight.endRound, rounds: fight.rounds, weightClass: d.division, ...(disputed ? { disputed: true } : {}) },
              },
            };
            res.changes.push(change);
          }
          // round 251 (the owner's option 2): each version carries the other's, so "approve the other article's version" works even once the other row is gone
          if (disputed) {
            const [x, y] = res.changes.slice(-2);
            const twin = (c: Change) => ({ targetKey: c.targetKey, label: c.label, new: c.new, apply: (c.evidence as { apply: unknown }).apply, page: (c.evidence as { page?: string }).page, quote: (c.evidence as { quote?: string }).quote });
            (x.evidence as { disputed: Record<string, unknown> }).disputed.other = twin(y);
            (y.evidence as { disputed: Record<string, unknown> }).disputed.other = twin(x);
          }
        }
      }
      if (last) ctx.progress?.mark(last.id);
    } finally { if (missingFile) { fs.mkdirSync(path.dirname(missingFile), { recursive: true }); fs.writeFileSync(missingFile, JSON.stringify([...missing].sort())); } }
    return res;
  },
  apply: (main, p) => applyHistory(main, p),
};

interface NewCard { externalId: string; name: string; date: string; venue: string | null; city: string | null; country: string | null }

/** Writes an approved fight and, when it is not there yet, its card. The fight is refused (`stale`) as wikipedia:fights's is, and a card written for it is then taken away again. */
export function applyHistory(main: DatabaseSync, p: { kind: string; targetKey: string; old: unknown; new: unknown; evidence: unknown }, moved?: Map<string, string>): ApplyOutcome {
  const c = ((p.evidence ?? {}) as { apply?: { newCard?: NewCard; eventExternalId?: string } }).apply?.newCard;
  if (p.kind !== "fight_added" || !c?.externalId?.startsWith(HISTORY_EVENT_PREFIX) || !/^\d{4}-\d{2}-\d{2}$/.test(c.date ?? "") || !c.name) return { ok: false, error: "bad_proposal" };
  // round 236: the vendor holds this fight under another date (same two boxers and outcome within SHIFT_DAYS): not written, nor put back by a replay
  const ap = (p.evidence as { apply?: { redExternalId?: string; blueExternalId?: string; winnerExternalId?: string | null } }).apply ?? {};
  const idOf = (x?: string | null) => boxerIdOf(main, x); // round 317: or the profile it was merged into
  const [ra, ba, wa] = [idOf(ap.redExternalId), idOf(ap.blueExternalId), idOf(ap.winnerExternalId)];
  if (ra && ba && main.prepare(`SELECT 1 x FROM bouts v JOIN events e ON e.id = v.event_id WHERE COALESCE(v.external_id, '') NOT LIKE ? AND COALESCE(v.status, '') <> 'cancelled'
      AND ((v.red_id = ? AND v.blue_id = ?) OR (v.red_id = ? AND v.blue_id = ?)) AND ABS(julianday(e.date) - julianday(?)) <= ? AND COALESCE(v.winner_id, 0) = ?`)
    .get(`${WIKI_BOUT_PREFIX}%`, ra, ba, ba, ra, c.date, SHIFT_DAYS, wa ?? 0)) return { ok: false, error: "stale" };
  // round 245: one of two versions of a disputed fight: once a version is written on its card, the other is no longer true
  if ((p.evidence as { apply?: { disputed?: boolean } }).apply?.disputed && ra && ba) {
    const on = main.prepare(`SELECT COALESCE(b.winner_id, 0) w, b.method m, b.end_round r FROM bouts b JOIN events e ON e.id = b.event_id WHERE e.external_id = ? AND ((b.red_id = ? AND b.blue_id = ?) OR (b.red_id = ? AND b.blue_id = ?))`).get(c.externalId, ra, ba, ba, ra) as { w: number; m: string | null; r: number | null } | undefined;
    const ap2 = (p.evidence as { apply: { method?: string; endRound?: number } }).apply;
    if (on) return on.w === (wa ?? 0) && on.m === (ap2.method ?? null) && on.r === (ap2.endRound ?? null) ? { ok: true, changed: false } : { ok: false, error: "stale" };
  }
  // round 315: this fight's card was merged into the supplier's card of the same night (a fights.json moveCard): the fight goes there, and no card is made
  const to = moved?.get(c.externalId);
  if (to && main.prepare("SELECT 1 x FROM events WHERE external_id = ?").get(to)) return applyFight(main, p, to);
  const had = !!main.prepare("SELECT 1 x FROM events WHERE external_id = ?").get(c.externalId);
  // round 354: a proposal made before a state was known from a country ("Las Vegas" in "Nevada") has its place read again
  const at = c.country && !isCountry(c.country) ? placeOf([c.venue, c.city, c.country].filter(Boolean).join(", ")) : { venue: c.venue ?? null, city: c.city ?? null, country: c.country ?? null };
  if (!had) main.prepare("INSERT INTO events (external_id, name, date, venue, city, country) VALUES (?,?,?,?,?,?)").run(c.externalId, c.name, c.date, at.venue, at.city, at.country);
  const out = applyFight(main, p);
  if (!out.ok && !had) main.prepare("DELETE FROM events WHERE external_id = ? AND NOT EXISTS (SELECT 1 FROM bouts b JOIN events e ON e.id = b.event_id WHERE e.external_id = ?)").run(c.externalId, c.externalId);
  return out;
}

/**
 * Round 234: after a vendor load, a fight added from Wikipedia (either source) that the vendor now has as well (the same two boxers within three days, on a
 * card of the vendor's; round 236: or within SHIFT_DAYS with the same outcome, the same fight under another date) is taken away, and a card this source wrote that is left empty goes with it, so no fight is shown twice. Returns how many were removed.
 */
/** The fights from Wikipedia that the vendor also holds (see dropWikiDuplicates), with what each is, for a list before anything is removed. */
export function wikiDuplicates(main: DatabaseSync): { id: number; fight: string; wikiDate: string; vendorDate: string }[] {
  return main.prepare(`SELECT w.id, rb.name || ' v ' || bb.name fight, we.date wikiDate, MIN(ve.date) vendorDate
    FROM bouts w JOIN events we ON we.id = w.event_id JOIN boxers rb ON rb.id = w.red_id JOIN boxers bb ON bb.id = w.blue_id
    JOIN bouts v ON v.id <> w.id AND ((v.red_id = w.red_id AND v.blue_id = w.blue_id) OR (v.red_id = w.blue_id AND v.blue_id = w.red_id))
    JOIN events ve ON ve.id = v.event_id
    WHERE w.external_id LIKE 'wikipedia:%' AND COALESCE(w.status, '') <> 'cancelled' AND COALESCE(v.external_id, '') NOT LIKE 'wikipedia:%' AND COALESCE(v.status, '') <> 'cancelled'
      AND (ABS(julianday(ve.date) - julianday(we.date)) <= 3 OR (ABS(julianday(ve.date) - julianday(we.date)) <= ${SHIFT_DAYS} AND COALESCE(v.winner_id, 0) = COALESCE(w.winner_id, 0)))
    GROUP BY w.id ORDER BY we.date`).all() as unknown as { id: number; fight: string; wikiDate: string; vendorDate: string }[];
}

export function dropWikiDuplicates(main: DatabaseSync): number {
  const dupes = wikiDuplicates(main);
  for (const d of dupes) main.prepare("DELETE FROM bouts WHERE id = ?").run(d.id);
  main.prepare("DELETE FROM events WHERE external_id LIKE ? AND NOT EXISTS (SELECT 1 FROM bouts b WHERE b.event_id = events.id)").run(`${HISTORY_EVENT_PREFIX}%`);
  return dupes.length;
}

/** Puts every approved fight and its card back after the database was loaded again (as replayFights does for wikipedia:fights). */
export function replayHistory(main: DatabaseSync, acc: DatabaseSync, moved?: Map<string, string>): { applied: number; alreadyThere: number; skipped: number } {
  const rows = acc.prepare("SELECT kind, target_key, new_json, evidence_json FROM proposals WHERE source = ? AND status = 'approved' AND kind = 'fight_added'").all(HISTORY_SOURCE_ID) as { kind: string; target_key: string; new_json: string | null; evidence_json: string | null }[];
  const out = { applied: 0, alreadyThere: 0, skipped: 0 };
  for (const r of rows) {
    const res = applyHistory(main, { kind: r.kind, targetKey: r.target_key, old: null, new: JSON.parse(r.new_json ?? "null"), evidence: JSON.parse(r.evidence_json ?? "{}") }, moved);
    if (res.ok && res.changed) out.applied++; else if (res.ok) out.alreadyThere++; else out.skipped++;
  }
  return out;
}

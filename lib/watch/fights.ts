import { boxerIdOf } from "../boxer-id";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fetchPage, searchTitles } from "../importers/wikipedia-champions";
import { DIVISIONS } from "../divisions";
import { anyInName, namedBouts, namesAFight, namesOf } from "../card-order";
import { markExcess, recordRowsOf, type RecordRow } from "./results";
import { WIKI_BOUT_PREFIX } from "../wiki-bouts";
import { setRecordTitles } from "../record-titles";
import type { ApplyOutcome, Change, WatchContext, WatchResult, WatchSource } from "./types";

/**
 * Whole fights the vendor does not have, from a named boxer's "Professional boxing record" table on Wikipedia (round 221; the owner's decisions A-C,
 * PLAN §347). Only for a card held, named "X vs. Y", that holds no fight between X and Y (nor does any other card that night), and only when both
 * boxers are already held: no boxer or card is ever made. One article is enough (marked a single unofficial source); two that disagree propose nothing.
 * Every fight is a pending proposal; an approved one is written as a bout whose external id starts "wikipedia:" and shows "From Wikipedia".
 */
export const FIGHTS_SOURCE_ID = "wikipedia:fights";
export { WIKI_BOUT_PREFIX };

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
const SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv"]);
const dayShift = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const yearsApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / (365.25 * 86400000);

interface Boxer { id: number; ext: string; name: string; aliases: string[]; nickname: string | null; title: string | null }
interface Card { id: number; ext: string; name: string; date: string }

/** The two sides of a card's name ("Fists of the Fighting Irish: Franklin vs. Crespo" -> Franklin, Crespo; "Abraham vs. Smith II" -> Abraham, Smith). */
export function sidesOf(eventName: string): [string, string] | null {
  const part = eventName.split(":").find((x) => /\bvs?\b\.?/i.test(x));
  const m = part?.match(/^\s*(.+?)\s+vs?\.?\s+(.+?)\s*$/i);
  if (!m) return null;
  const strip = (x: string) => x.replace(/\s+(?:II|III|IV|2|3|4)$/i, "").trim();
  return [strip(m[1]), strip(m[2])];
}

/** The fight a record row tells, from the article holder's side, as the bout we would write. Null when the row cannot be written exactly. */
export function fightOf(row: RecordRow, holder: Boxer, opponent: Boxer): { winner: Boxer | null; method: string; endRound: number | null; rounds: number } | null {
  const decision = ["UD", "MD", "SD", "DRAW"].includes(row.method);
  // round 223: a stoppage whose scheduled distance the row does not give is refused, not read as "ended in the last round"
  const rounds = !decision && row.scheduledShown === false ? null : row.scheduled ?? (decision ? null : row.round);
  if (!rounds) return null;
  // round 259 (the owner's option 2): a decision the row says came before the scheduled distance ("8 (12)": a cut, the cards read early) is a technical one
  const early = decision && !!row.round && !!row.scheduled && row.round < row.scheduled;
  const endRound = decision && !early ? rounds : row.round;
  if (!endRound || endRound > rounds) return null;
  const winner = row.result === "win" ? holder : row.result === "loss" ? opponent : null;
  return { winner, method: early ? (row.method === "DRAW" ? "TDRAW" : "TD") : row.method, endRound, rounds };
}

export function readHeld(main: DatabaseSync) {
  const boxers = (main.prepare("SELECT id, external_id ext, name, aliases, nickname, wikipedia_title title FROM boxers").all() as { id: number; ext: string; name: string; aliases: string | null; nickname: string | null; title: string | null }[])
    .map((b): Boxer => ({ ...b, aliases: b.aliases ? (JSON.parse(b.aliases) as string[]) : [] }));
  const byId = new Map(boxers.map((b) => [b.id, b]));
  const bouts = main.prepare("SELECT b.id, b.event_id ev, b.red_id r, b.blue_id u, b.status, b.weight_class wc, b.winner_id w, b.external_id x, e.date FROM bouts b JOIN events e ON e.id = b.event_id").all() as { id: number; ev: number; r: number; u: number; w: number | null; x: string | null; status: string | null; wc: string; date: string }[];
  const byBoxer = new Map<number, typeof bouts>();
  for (const b of bouts) for (const x of [b.r, b.u]) (byBoxer.get(x) ?? byBoxer.set(x, []).get(x)!).push(b);
  const byEvent = new Map<number, typeof bouts>();
  for (const b of bouts) (byEvent.get(b.ev) ?? byEvent.set(b.ev, []).get(b.ev)!).push(b);
  // boxers by each word of their names, for finding a card side's boxer
  const byWord = new Map<string, Boxer[]>();
  for (const b of boxers) for (const n of namesOf(b)) for (const w of fold(n).split(" ").slice(-2)) if (w.length > 1) (byWord.get(w) ?? byWord.set(w, []).get(w)!).push(b);
  return { boxers, byId, byBoxer, byEvent, byWord };
}
type Held = ReturnType<typeof readHeld>;

/** Held boxers a card side names who fought within two years of the card. */
/** The article titles to try for a boxer: the stored one, or the name and "Name (boxer)". */
export const titlesFor = (b: Boxer) => (b.title ? [b.title] : [b.name, `${b.name} (boxer)`].map((t) => t.replace(/ /g, "_")));

export function sideBoxers(h: Held, side: string, date: string): Boxer[] {
  // round 227: "Jr." alone does not find a boxer ("Jones Jr. vs. Tarver II" was trying Julio César Chávez Jr.'s article)
  const words = new Set(fold(side).split(" ").filter((w) => !SUFFIXES.has(w)));
  const seen = new Set<Boxer>();
  for (const w of words) for (const b of h.byWord.get(w) ?? []) seen.add(b);
  return [...seen].filter((b) => anyInName(new Set(fold(side).match(/\p{L}+/gu) ?? []), side, namesOf(b)) && (h.byBoxer.get(b.id) ?? []).some((x) => yearsApart(x.date, date) <= 2));
}

/** Round 221: the record row's own notes name the division when a title was at stake ("Won vacant WBC Continental Americas super middleweight title"): that beats the boxers' nearest fights (Vargas vs. Mayorga was at super middleweight, both men's fights around it at 154). "bridgerweight", a division we do not keep, is "none". */
const TERMS = DIVISIONS.flatMap((d) => [d.name, ...d.aliases].filter((x) => /weight$/i.test(x)).map((x) => [x.toLowerCase(), d.name] as const)).sort((a, b) => b[0].length - a[0].length);
const TITLE_DIVISION = new RegExp(`(?<![\\p{L}])(bridgerweight|${TERMS.map(([x]) => x.replace(/[()]/g, "\\$&")).join("|")})\\s+(?:title|championship|belt)s?\\b`, "iu");
export function noteDivision(row: RecordRow): string | "none" | null {
  const note = (row.quote.split(" | ").pop() ?? "").replace(/(\p{L})[-‐–](?=\p{L})/gu, "$1 "); // "super-middleweight"
  const m = TITLE_DIVISION.exec(note);
  if (!m) return null;
  const w = m[1].toLowerCase();
  return w === "bridgerweight" ? "none" : TERMS.find(([x]) => x === w)![1];
}

/** The division both boxers' nearest held fights (within two years) are in, or the heavier of two neighbouring ones; null when they are further apart or either has none. */
/** Both boxers' nearest fights in the same division (not two neighbouring ones). */
const near2 = (h: Held, a: Boxer, b: Boxer, date: string) => { const n = (x: Boxer) => [...(h.byBoxer.get(x.id) ?? [])].filter((q) => q.status !== "cancelled" && yearsApart(q.date, date) <= 2).sort((p, q) => yearsApart(p.date, date) - yearsApart(q.date, date))[0]?.wc ?? null; const x = n(a); return !!x && x === n(b); };

export function divisionOf(h: Held, a: Boxer, b: Boxer, date: string): string | null {
  const near = (x: Boxer) => [...(h.byBoxer.get(x.id) ?? [])].filter((q) => q.status !== "cancelled" && yearsApart(q.date, date) <= 2).sort((p, q) => yearsApart(p.date, date) - yearsApart(q.date, date))[0]?.wc ?? null;
  const da = near(a), db = near(b);
  if (!da || !db) return null;
  if (da === db) return da;
  // round 222: two neighbouring divisions, as a catchweight fight is usually made: the heavier, the vendor's own rule for its catchweights (placeBouts)
  const i = DIVISIONS.findIndex((d) => d.name === da), j = DIVISIONS.findIndex((d) => d.name === db);
  return i >= 0 && j >= 0 && Math.abs(i - j) === 1 ? DIVISIONS[Math.max(i, j)].name : null;
}

/** Why a fight between a and b on this card cannot be added: they already meet within three days, or either already fights that night. */
function blocked(h: Held, a: Boxer, b: Boxer, date: string): string | null {
  const around = (x: Boxer, days: number) => (h.byBoxer.get(x.id) ?? []).filter((q) => q.status !== "cancelled" && Math.abs(Date.parse(q.date) - Date.parse(date)) <= days * 86400000);
  if (around(a, 3).some((q) => q.r === b.id || q.u === b.id)) return "the two already meet on a card held within three days";
  if (around(a, 1).length || around(b, 1).length) return "one of them already has a fight held that night";
  return null;
}

/** Past cards named "X vs. Y" with no fight between X and Y held (on them or on another card that night). */
export function cardsToLook(main: DatabaseSync, h: Held, limit?: number): Card[] {
  const events = main.prepare("SELECT id, external_id ext, name, date FROM events WHERE date < date('now') AND COALESCE(status, '') <> 'cancelled' ORDER BY date DESC").all() as unknown as Card[];
  const nameOf = (id: number) => namesOf(h.byId.get(id));
  const byDate = new Map<string, Card[]>();
  for (const e of events) (byDate.get(e.date) ?? byDate.set(e.date, []).get(e.date)!).push(e);
  const live = (id: number) => (h.byEvent.get(id) ?? []).map((b) => ({ status: b.status, redId: b.r, blueId: b.u }));
  const out: Card[] = [];
  for (const e of events) {
    const holds = (id: number) => namedBouts(e.name, live(id), nameOf).length > 0 || spelledFight(h, e.name, live(id));
    if (!namesAFight(e.name) || !live(e.id).length || holds(e.id)) continue;
    // the fight on another listing that night or a day either side (the vendor dates some listings a day off)
    if ([-1, 0, 1].flatMap((d) => byDate.get(dayShift(e.date, d)) ?? []).some((x) => x.id !== e.id && holds(x.id))) continue;
    out.push(e);
    if (limit && out.length >= limit) break;
  }
  return out;
}

/** Round 225: a held fight on the card whose two boxers each fit one side of its name is the named fight, so the card is not missing it. A side fits by any
 * word of the boxer's names, folded (first names "Teofimo vs. Shakur", accents, a middle surname "Vargas" in Fernando Vargas Parra, a nickname), or by a close
 * spelling of the surname ("Mbilli vs. Derevyenchenko", "Billam Smith vs. Riakporhe"). namedBouts misses these; 200 of 1,767 cards were never missing a fight. */
function spelledFight(h: Held, name: string, live: { status: string | null; redId: number; blueId: number }[]): boolean {
  const s = sidesOf(name);
  if (!s) return false;
  const fits = (side: string, id: number) => { const b = h.byId.get(id); const last = fold(side).split(" ").at(-1) ?? ""; return !!b && namesOf(b).some((n) => fold(n).split(" ").includes(last) || spelledClose(side, n)); };
  return live.some((b) => b.status !== "cancelled" && ((fits(s[0], b.redId) && fits(s[1], b.blueId)) || (fits(s[0], b.blueId) && fits(s[1], b.redId))));
}

/** Levenshtein distance, for short words. */
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
/** A card side's spelling of a boxer's surname: the same letters without hyphens or spaces ("Billam Smith"), one part of a double-barrelled surname
 * ("Brown" for Ennis-Brown), or a word of five letters or more within two edits of the surname with the same first letter ("Derevyenchenko", "Riakphore"). */
export function spelledClose(side: string, name: string): boolean {
  // the file's fold turns hyphens into spaces; here they are kept, to tell "Billam-Smith" from "Smith"
  const words = (x: string) => x.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[‐‑–]/g, "-").replace(/[^a-z0-9\s-]/g, "").split(/\s+/).filter((w) => w && !SUFFIXES.has(w));
  const s = words(side), n = words(name);
  const surname = n.at(-1) ?? "", got = s.at(-1) ?? "";
  if (!surname || !got) return false;
  if (s.join("").replace(/-/g, "") === surname.replace(/-/g, "")) return true;
  if (s.length === 1 && surname.includes("-") && surname.split("-").includes(got)) return true;
  return got.length >= 5 && surname.length >= 5 && got[0] === surname[0] && editDistance(got, surname) <= 2;
}

export interface Found { card: Card; holder: Boxer; opponent: Boxer; row: RecordRow; page: string; revision: string }

/** The record rows of one article that tell this card's named fight: the date within a day, the opponent one held boxer on the other side of the name. */
/** The same name, or (round 222) the same first and last word with one middle name more on either side: "Gabriel Gollaz Valenzuela" is our Gabriel Valenzuela, "Rene Tellez Giron" is not Angel Giron. */
export function sameName(a: string, b: string): boolean {
  const x = fold(a).split(" "), y = fold(b).split(" ");
  if (x.join(" ") === y.join(" ")) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  return short.length >= 2 && long.length === short.length + 1 && short[0] === long[0] && short.at(-1) === long.at(-1) && short.slice(1, -1).every((w) => long.slice(1, -1).includes(w));
}

export function rowsForCard(h: Held, card: Card, holder: Boxer, otherSide: Boxer[], rows: RecordRow[]): { row: RecordRow; opponent: Boxer }[] {
  const days = [dayShift(card.date, -1), card.date, dayShift(card.date, 1)];
  const out: { row: RecordRow; opponent: Boxer }[] = [];
  for (const row of rows.filter((r) => days.includes(r.date))) {
    const opp = otherSide.filter((b) => b.id !== holder.id && [b.name, ...b.aliases].some((n) => sameName(n, row.opponent)));
    if (opp.length === 1) out.push({ row, opponent: opp[0] });
  }
  return out;
}

/** Round 227: the one row an article has for this card when its opponent is not on the other side of the name: a held boxer who stepped in
 * (Golovkin's row for "Golovkin vs. Szeremeta"-style cards whose named opponent withdrew). The row must be the article's only one within a day of the card,
 * and its opponent exactly one held boxer of that name who fought within two years of it. Not the holder, and not anyone the card's name already fits. */
export function replacementFor(h: Held, card: Card, holder: Boxer, named: Boxer[], rows: RecordRow[]): { row: RecordRow; opponent: Boxer } | null {
  const days = [dayShift(card.date, -1), card.date, dayShift(card.date, 1)];
  const dated = rows.filter((r) => days.includes(r.date));
  if (dated.length !== 1) return null;
  const row = dated[0];
  const opp = [...new Set(fold(row.opponent).split(" ").flatMap((w) => h.byWord.get(w) ?? []))]
    .filter((q) => q.id !== holder.id && [q.name, ...q.aliases].some((n) => sameName(n, row.opponent)) && (h.byBoxer.get(q.id) ?? []).some((z) => yearsApart(z.date, card.date) <= 2));
  if (opp.length !== 1 || named.some((b) => b.id === opp[0].id)) return null;
  return { row, opponent: opp[0] };
}

const SEARCH = "\u0000search";
/** Round 229: a search result is this boxer's article only if its title is the boxer's name or an alias, with at most a note that says boxer ("José Pérez (boxer)",
 * "Jose Perez (Mexican boxer)"); "José Pérez (footballer)" and "José Pérez Jr." are not. */
export function searchFits(title: string, b: Boxer): boolean {
  const m = title.replace(/_/g, " ").match(/^(.*?)(?:\s*\(([^)]*)\))?$/);
  if (!m || (m[2] !== undefined && !/\bbox(?:er|ing)\b/i.test(m[2]))) return false;
  return [b.name, ...b.aliases].some((n) => fold(n) === fold(m[1]));
}

/** Round 228: on a disambiguation page, the entries that are this boxer's name with a boxing sense ("Jorge Silva (Brazilian boxer)"), as article titles; at most three. */
export function boxerSenses(wikitext: string, b: Boxer): string[] {
  if (!/\{\{\s*(?:disambiguation|hndis|dab|disambig|human name disambiguation)\b/i.test(wikitext)) return [];
  const out: string[] = [];
  for (const m of wikitext.matchAll(/\[\[([^\]|#]+?)\s*\(([^)]*\bbox(?:er|ing)\b[^)]*)\)\s*(?:\|[^\]]*)?\]\]/gi)) {
    if (![b.name, ...b.aliases].some((n) => sameName(n, m[1]))) continue;
    const t = `${m[1].trim()} (${m[2].trim()})`.replace(/ /g, "_");
    if (!out.includes(t)) out.push(t);
  }
  return out.slice(0, 3);
}

export function changeFor(h: Held, f: Found, agreeing: boolean): { change?: Change; refused?: string } {
  const { card, holder, opponent, row } = f;
  const why = blocked(h, holder, opponent, card.date);
  if (why) return { refused: why };
  const fight = fightOf(row, holder, opponent);
  if (!fight) return { refused: "the article's row does not give the rounds exactly" };
  const noted = noteDivision(row);
  if (noted === "none") return { refused: "the article's title note names bridgerweight, a division we do not keep" };
  const division = noted ?? divisionOf(h, holder, opponent, card.date);
  if (!division) return { refused: "the two boxers' nearest held fights are more than one division apart (or one has none): the division is not known" };
  const [red, blue] = holder.ext < opponent.ext ? [holder, opponent] : [opponent, holder];
  const outcome = fight.winner ? `${fight.winner.name} won` : row.result === "nc" ? "no contest" : "draw";
  return {
    change: {
      kind: "fight_added",
      targetKey: `fight|${card.ext}|${red.ext}|${blue.ext}`,
      label: `${holder.name} v ${opponent.name}, ${card.date} (${card.name}): ${outcome} by ${row.method}, round ${fight.endRound} of ${fight.rounds} (${holder.name}'s Wikipedia record; not in the vendor's data)`,
      old: null,
      new: { method: fight.method, winner: fight.winner?.name ?? null, endRound: fight.endRound, rounds: fight.rounds, division },
      evidence: {
        page: f.page, revision: f.revision, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(f.page)}#Professional_boxing_record`, quote: row.quote,
        corroboration: agreeing ? "both fighters' articles agree" : "single unofficial source",
        divisionFrom: noted ? "title note" : near2(h, holder, opponent, card.date) ? "nearest fights" : "heavier neighbour",
        division: "from both fighters' nearest held fights",
        apply: { eventExternalId: card.ext, redExternalId: red.ext, blueExternalId: blue.ext, winnerExternalId: fight.winner?.ext ?? null, method: fight.method, endRound: fight.endRound, rounds: fight.rounds, weightClass: division },
      },
    },
  };
}

export const fightsSource: WatchSource = {
  id: FIGHTS_SOURCE_ID,
  label: "Wikipedia boxing-record tables (named main events the vendor does not have)",
  kind: "results",
  terms: "Text CC BY-SA 4.0 (credit Wikipedia, link the article); read through the MediaWiki API with a contact header, cached, one request at a time. A single unofficial source unless both fighters' articles agree: shown to the approver as such.",
  enabled: true,
  async run(ctx: WatchContext): Promise<WatchResult> {
    const res: WatchResult = { changes: [], scope: [], refused: [], compared: 0 };
    const h = readHeld(ctx.main);
    // titles Wikipedia has no page for, kept beside the page cache so a second run does not ask again
    const missingFile = ctx.fetch.cacheDir ? path.join(ctx.fetch.cacheDir, "_missing-titles.json") : null;
    const missing = new Set<string>(missingFile && !ctx.fetch.refresh ? (() => { try { return JSON.parse(fs.readFileSync(missingFile, "utf8")) as string[]; } catch { return []; } })() : []);
    try {
    const proposedPairs: { pair: string; date: string; card: string }[] = [];
    for (const card of cardsToLook(ctx.main, h, ctx.limit)) {
      const sides = sidesOf(card.name);
      if (!sides) continue;
      const [x, y] = sides.map((s) => sideBoxers(h, s, card.date));
      const found: Found[] = [];
      const stepIns: (Found & { named: string })[] = [];
      let ambiguous = false;
      for (const [mine, other] of [[x, y], [y, x]] as const) {
        // round 222: up to four boxers fit the side's name; each one's article is read (by its stored title, or by "Name" and "Name (boxer)"), and a side counts only when exactly one of them has a row for this card
        // round 226: a side whose name fits five or more held boxers ("Munoz") is tried through those with a stored article title only, up to six; no
        // title is guessed there. The rule below (exactly one article has a row for this card) is the same.
        const tryable = mine.length <= 4 ? mine : mine.filter((b) => b.title);
        if (!tryable.length || tryable.length > 6) continue;
        const side: Found[] = [];
        for (const b of tryable) {
          await ctx.pace?.(); // round 246
          // round 229: a boxer with no stored title, whose guessed titles give no record, is looked up with Wikipedia's search: an article whose title is
          // the boxer's name (accents and a "(… boxer)" note aside) is read like a guessed one. SEARCH marks the place in the list.
          const titles = b.title ? titlesFor(b) : [...titlesFor(b), SEARCH];
          for (const title of titles) {
            if (title === SEARCH) {
              for (const t of await searchTitles(b.name, { ...ctx.fetch, log: ctx.log }).catch(() => [] as string[])) if (!titles.includes(t) && searchFits(t, b)) titles.push(t);
              continue;
            }
            if (missing.has(title)) continue;
            let page;
            try { page = await fetchPage(title, { ...ctx.fetch, log: ctx.log }); } catch (e) {
              if (/has no page/.test((e as Error).message)) { missing.add(title); continue; }
              res.refused.push({ scope: card.name, reason: `could not read ${title}: ${(e as Error).message}` }); continue;
            }
            const rows = recordRowsOf(page.page, page.wikitext);
            res.compared += rows.length;
            // round 228: a guessed title that is a disambiguation page leads on to its boxer entries ("Jorge Silva" -> "Jorge Silva (Brazilian boxer)")
            if (!rows.length && !b.title) for (const t of boxerSenses(page.wikitext, b)) if (!titles.includes(t)) titles.splice(titles.includes(SEARCH) ? titles.indexOf(SEARCH) : titles.length, 0, t);
            const hits = rowsForCard(h, card, b, other, rows);
            if (hits.length === 1) { side.push({ card, holder: b, opponent: hits[0].opponent, row: hits[0].row, page: page.page, revision: page.revision }); break; }
            // round 227: a side of one boxer whose only row that night names another held opponent (a replacement); kept aside, used only when nothing else is found
            const step = mine.length === 1 && !hits.length ? replacementFor(h, card, b, [...x, ...y], rows) : null;
            // a row whose fight we already hold that night (the named opponent's own fight with someone else) is not a replacement for this card
            if (step && !blocked(h, b, step.opponent, card.date)) stepIns.push({ card, holder: b, opponent: step.opponent, row: step.row, page: page.page, revision: page.revision, named: sides[mine === x ? 1 : 0] });
            if (rows.length) break; // a boxing article without the fight: no other title is tried
          }
        }
        if (side.length === 1) found.push(side[0]); else if (side.length > 1) ambiguous = true;
      }
      if (ambiguous) { res.refused.push({ scope: card.name, reason: "more than one boxer of that name has a record row for this card; nothing proposed" }); continue; }
      if (found.length === 2 && [found[0].holder.id, found[0].opponent.id].sort().join() !== [found[1].opponent.id, found[1].holder.id].sort().join()) { res.refused.push({ scope: card.name, reason: "the two articles name different fights for this card; nothing proposed" }); continue; }
      // round 227: no article has the named fight, and exactly one names a replacement: that fight is proposed on the card, the reviewer told whom the card
      // was named for. The replacement's own article is read too; if it has a row for the card against the holder, both articles must tell it the same way.
      let stepIn: (Found & { named: string }) | null = null;
      if (!found.length && stepIns.length === 1) {
        stepIn = stepIns[0];
        found.push(stepIn);
        for (const title of titlesFor(stepIn.opponent)) {
          if (missing.has(title)) continue;
          let page;
          try { page = await fetchPage(title, { ...ctx.fetch, log: ctx.log }); } catch (e) { if (/has no page/.test((e as Error).message)) missing.add(title); continue; }
          const rows = recordRowsOf(page.page, page.wikitext);
          const hits = rowsForCard(h, card, stepIn.opponent, [stepIn.holder], rows);
          if (hits.length === 1) { found.push({ card, holder: stepIn.opponent, opponent: hits[0].opponent, row: hits[0].row, page: page.page, revision: page.revision }); break; }
          if (rows.length) break;
        }
      } else if (!found.length && stepIns.length > 1) { res.refused.push({ scope: card.name, reason: "both named boxers' articles give an opponent the card does not name that night; nothing proposed" }); continue; }
      if (!found.length) continue;
      res.scope.push(`fight|${card.ext}|`);
      // two articles: the same fight told the same way from both sides, or nothing
      const told = found.map((f) => { const g = fightOf(f.row, f.holder, f.opponent); return g && JSON.stringify([g.winner?.id ?? null, g.method, g.endRound, g.rounds, [f.holder.id, f.opponent.id].sort()]); });
      if (found.length === 2 && told[0] !== told[1]) { res.refused.push({ scope: card.name, reason: "the two fighters' articles tell this fight differently; nothing proposed" }); continue; }
      const r = changeFor(h, found[0], found.length === 2);
      // round 223: an article found by a guessed title is stored on the boxer once the fight is approved (the reviewer is told)
      const titles = found.filter((f) => !f.holder.title).map((f) => ({ ext: f.holder.ext, name: f.holder.name, title: f.page }));
      if (r.change && titles.length) (r.change.evidence as { apply: { titles?: unknown } }).apply.titles = titles;
      if (r.change && stepIn) {
        r.change.label += ` [the card's name gives "${stepIn.named}"; ${found.length === 2 ? "both fighters' articles give" : `${stepIn.holder.name}'s article gives`} ${stepIn.opponent.name}: a replacement or another spelling]`;
        (r.change.evidence as { replacement?: unknown }).replacement = { cardNames: stepIn.named, articleGives: stepIn.opponent.name };
      }
      // round 223: the vendor sometimes lists one night as two cards; the fight is proposed once, on the first listing
      const pair = [found[0].holder.id, found[0].opponent.id].sort().join();
      const twin = proposedPairs.find((q) => q.pair === pair && Math.abs(Date.parse(q.date) - Date.parse(card.date)) <= 86400000);
      if (r.change && twin) { res.refused.push({ scope: card.name, reason: `the same fight is already proposed on another listing of that night (${twin.card}); proposed once` }); continue; }
      if (r.change) proposedPairs.push({ pair, date: card.date, card: card.name });
      if (r.change) res.changes.push(r.change); else res.refused.push({ scope: card.name, reason: r.refused! });
    }
    } finally { if (missingFile) { fs.mkdirSync(path.dirname(missingFile), { recursive: true }); fs.writeFileSync(missingFile, JSON.stringify([...missing].sort())); } }
    return res;
  },
  apply: (main, p) => applyFight(main, p),
};

/** Writes one approved fight. Refuses (`stale`) when the two now meet on a card held within three days, or either already fights that night, so a fight the vendor has since brought is never doubled. */
export function applyFight(main: DatabaseSync, p: { kind: string; targetKey: string; old: unknown; new: unknown; evidence: unknown }, onCard?: string): ApplyOutcome {
  const a = ((p.evidence ?? {}) as { apply?: { eventExternalId?: string; redExternalId?: string; blueExternalId?: string; winnerExternalId?: string | null; method?: string; endRound?: number; rounds?: number; weightClass?: string; titles?: { ext: string; title: string }[] } }).apply;
  if (p.kind !== "fight_added" || !a?.eventExternalId || !a.redExternalId || !a.blueExternalId || !a.method || !a.rounds || !a.weightClass) return { ok: false, error: "bad_proposal" };
  const ext = `${WIKI_BOUT_PREFIX}${a.eventExternalId}:${a.redExternalId}:${a.blueExternalId}`;
  // an article title found for a boxer with none: stored unless the boxer has one by now or another boxer holds it
  const storeTitles = () => { for (const t of a.titles ?? []) if (t.ext && t.title && (t.ext === a.redExternalId || t.ext === a.blueExternalId) && !main.prepare("SELECT 1 x FROM boxers WHERE REPLACE(wikipedia_title, ' ', '_') = REPLACE(?, ' ', '_')").get(t.title)) main.prepare("UPDATE boxers SET wikipedia_title = ? WHERE external_id = ? AND (wikipedia_title IS NULL OR wikipedia_title = '')").run(t.title, t.ext); };
  if (main.prepare("SELECT 1 x FROM bouts WHERE external_id = ?").get(ext)) { storeTitles(); return { ok: true, changed: false }; }
  const ev = main.prepare("SELECT id, date FROM events WHERE external_id = ?").get(onCard ?? a.eventExternalId) as { id: number; date: string } | undefined;
  const id = (x: string) => boxerIdOf(main, x); // round 317: or the profile it was merged into
  const red = id(a.redExternalId), blue = id(a.blueExternalId);
  if (!ev || !red || !blue) return { ok: false, error: "gone" };
  const winner = a.winnerExternalId ? id(a.winnerExternalId) : null;
  if (a.winnerExternalId && winner !== red && winner !== blue) return { ok: false, error: "bad_proposal" };
  const near = main.prepare(`SELECT b.red_id r, b.blue_id u FROM bouts b JOIN events e ON e.id = b.event_id WHERE (b.red_id IN (?, ?) OR b.blue_id IN (?, ?)) AND COALESCE(b.status, '') <> 'cancelled'
    AND ABS(julianday(e.date) - julianday(?)) <= ?`);
  const meet = (near.all(red, blue, red, blue, ev.date, 3) as { r: number; u: number }[]).some((q) => (q.r === red && q.u === blue) || (q.r === blue && q.u === red));
  if (meet || (near.all(red, blue, red, blue, ev.date, 1) as unknown[]).length) return { ok: false, error: "stale" };
  const position = ((main.prepare("SELECT MAX(position) m FROM bouts WHERE event_id = ?").get(ev.id) as { m: number | null }).m ?? -1) + 1;
  main.prepare("INSERT INTO bouts (external_id, event_id, red_id, blue_id, weight_class, rounds, winner_id, method, end_round, position) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(ext, ev.id, red, blue, a.weightClass, a.rounds, winner ?? null, a.method, a.endRound ?? null, position);
  setRecordTitles(main, ext, ((p.evidence ?? {}) as { quote?: unknown }).quote); // round 334: the titles its own note names
  markExcess(main, [red, blue]);
  storeTitles();
  return { ok: true, changed: true, ratings: true };
}

/** Puts every approved fight back after the database was loaded again. Safe to run twice; a fight the vendor has since brought is left as the vendor has it. */
export function replayFights(main: DatabaseSync, acc: DatabaseSync): { applied: number; alreadyThere: number; skipped: number } {
  const rows = acc.prepare("SELECT kind, target_key, old_json, new_json, evidence_json FROM proposals WHERE source = ? AND status = 'approved' AND kind = 'fight_added'").all(FIGHTS_SOURCE_ID) as { kind: string; target_key: string; old_json: string | null; new_json: string | null; evidence_json: string | null }[];
  const out = { applied: 0, alreadyThere: 0, skipped: 0 };
  for (const r of rows) {
    const res = applyFight(main, { kind: r.kind, targetKey: r.target_key, old: null, new: JSON.parse(r.new_json ?? "null"), evidence: JSON.parse(r.evidence_json ?? "{}") });
    if (res.ok && res.changed) out.applied++; else if (res.ok) out.alreadyThere++; else out.skipped++;
  }
  return out;
}

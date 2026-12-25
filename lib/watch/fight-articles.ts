import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { boxDate, boxResult } from "../fight-infobox";
import { cacheFile, fightIndex } from "../rtd-check";
import { divisionOf, fightOf, noteDivision, readHeld, sameName } from "./fights";
import { DIVISIONS } from "../divisions";
import { HISTORY_EVENT_PREFIX, HISTORY_SOURCE_ID, MIN_AGE_DAYS, busy, divisionFor, placeOf, shiftedTwin } from "./history";
import { reconcile } from "./proposals";
import { isoDate, parseRecordTable, type RecordRow } from "./results";
import type { Change } from "./types";

/**
 * Round 256 (the owner's option 1): fights the site does not hold, found in their own Wikipedia article ("Aaron Pryor vs. Alexis Argüello"), between two
 * fighters it does. The article's summary box gives the night, the winner, the method and the round; it does not give the scheduled distance, so the fight
 * is proposed only with a fighter's record-table row for the same night, which must agree on the winner and the round. Proposed in the Wikipedia-records
 * queue (wikipedia:history: same approval, same card written, same replay after a load; §347 A-C), in a group of its own, and never over a proposal that
 * source already has for the fight. Fights of the last two years are left to the vendor, as there.
 */
export const FIGHT_ARTICLE_CORROBORATION = "the fight's own article and a fighter's record agree";
/**
 * Round 268 (the owner's option 1): a fight no fighter's record row gives the distance for (or gives it inexactly), proposed from its own article alone when
 * the article's text gives one scheduled distance (the box's "12-round split decision", or every "N-round" / "N rounds" in the article the same number);
 * a single unofficial source (§347 C), through the same approval queue.
 */
export const FIGHT_ARTICLE_ONLY = "the fight's own article only (the distance from its text)";
const OWN = [FIGHT_ARTICLE_CORROBORATION, FIGHT_ARTICLE_ONLY];
const WORD_N: Record<string, number> = { four: 4, five: 5, six: 6, eight: 8, ten: 10, twelve: 12, fifteen: 15, twenty: 20 };
/**
 * Round 268 (option 1): the scheduled distance the article's own words give, or null. Only explicit words: the box's "12-round split decision" (a decision
 * that went the distance; never a technical one), or the article saying "scheduled for 12 rounds" / "a 12-round bout" (every such phrase the same number).
 * Phrases like "the 8th round" or "in five rounds" say when it ended, not the distance (production showed Holyfield v Rahman read as 8 of 8 so).
 */
export function scheduledFromText(boxLine: string, wikitext: string): number | null { return scheduledWords(boxLine, wikitext)?.rounds ?? null; }
/** Round 269 (the owner's option 3): the same, with the words that gave the distance (the box's line, or the first sentence's phrase in its context). */
export function scheduledWords(boxLine: string, wikitext: string): { rounds: number; words: string } | null {
  const n = (x: string) => (/^\d+$/.test(x) ? Number(x) : WORD_N[x.toLowerCase()] ?? null);
  const line = boxLine.replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1").replace(/'{2,}/g, "");
  if (!/technical/i.test(line)) { const m = /\b(\d{1,2}|ten|twelve|fifteen)[- ]round\s+(?:unanimous|split|majority)?\s*(?:decision|draw)\b/i.exec(line); const v = m ? n(m[1]) : null; if (v) return { rounds: v, words: `result: ${line.trim()}`.slice(0, 300) }; }
  const text = wikitext.replace(/\{\{[^{}]*\}\}/g, " ").replace(/<ref[^>]*\/>|<ref[^>]*>[\s\S]*?<\/ref>/gi, " ").replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1");
  const ns = new Set<number>();
  let words = "";
  const NUM = "(\\d{1,2}|four|five|six|eight|ten|twelve|fifteen|twenty)";
  for (const m of text.matchAll(new RegExp(`\\bscheduled\\s+(?:for\\s+)?${NUM}[- ]rounds?\\b|\\b${NUM}[- ]round\\s+(?:bout|fight|contest|title fight|championship(?: fight| bout)?|world title fight)\\b`, "gi"))) {
    const v = n(m[1] ?? m[2]);
    if (!v) continue;
    ns.add(v);
    if (!words) { const from = Math.max(text.lastIndexOf(". ", m.index) + 2, m.index - 160), to = text.indexOf(".", m.index + m[0].length); words = text.slice(from, to < 0 ? m.index + m[0].length + 80 : Math.min(to + 1, m.index + m[0].length + 160)).replace(/'{2,}/g, "").replace(/\s+/g, " ").trim(); }
  }
  return ns.size === 1 ? { rounds: [...ns][0]!, words: words.slice(0, 300) } : null;
}
/**
 * Round 268 (option 1): the division from the article's box: the titles line naming one ("WBA Heavyweight Championship"), else both fighters' weights in the
 * same division's band ("170 lb" and "169+1/2 lb": light heavyweight). Null when neither settles it.
 */
export function boxDivision(wikitext: string): { division: string; from: string } | null {
  const titles = field(wikitext, "titles").text;
  const named = titles ? noteDivision({ quote: titles } as Parameters<typeof noteDivision>[0]) : null;
  if (named && named !== "none") return { division: named, from: "the article's box (titles)" };
  const lb = (k: string) => { const m = /^(\d{2,3})(?:\s*\+?\s*(\d)\/(\d))?\s*(?:lb|lbs|pounds)\b/i.exec(field(wikitext, k).text); return m ? Number(m[1]) + (m[2] ? Number(m[2]) / Number(m[3]) : 0) : null; };
  const a = lb("weight1"), b = lb("weight2");
  if (a === null || b === null) return null;
  const band = (w: number) => DIVISIONS.findIndex((d) => d.lb === null || w <= d.lb);
  const i = band(a), j = band(b);
  return i >= 0 && i === j ? { division: DIVISIONS[i]!.name, from: "both fighters' weights in the article's box" } : null;
}

const field = (w: string, k: string) => {
  const m = new RegExp(`\\n\\s*\\|\\s*${k}\\s*=\\s*([^\\n]*)`, "i").exec(w);
  if (!m) return { text: "", link: "" };
  const link = /\[\[([^\]|#]+)/.exec(m[1])?.[1]?.trim() ?? "";
  const text = m[1].replace(/<ref[^>]*\/>|<ref[^>]*>.*?<\/ref>/gi, "").replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1").replace(/\{\{[^}]*\}\}|<[^>]+>|'''?/g, "").replace(/\s+/g, " ").trim();
  return { text, link };
};

export interface FightArticleRun { changes: Change[]; scope: string[]; refused: { fight: string; reason: string }[]; read: number }

export function fightArticleChanges(main: DatabaseSync, acc: DatabaseSync | null, cacheDir: string, now = new Date()): FightArticleRun {
  const out: FightArticleRun = { changes: [], scope: [], refused: [], read: 0 };
  const h = readHeld(main);
  const byTitle = new Map(h.boxers.filter((b) => b.title).map((b) => [b.title!.replace(/_/g, " ").toLowerCase(), b]));
  const meta = new Map((main.prepare("SELECT id, weight_class wc FROM boxers").all() as { id: number; wc: string | null }[]).map((r) => [r.id, r.wc]));
  const cutoff = new Date(now.getTime() - MIN_AGE_DAYS * 86400000).toISOString().slice(0, 10);
  // round 259 (option 5): this reader's own waiting proposals are read again (so one the stricter readers no longer give is withdrawn); the records
  // reader's, and anything decided, are left alone
  const proposed = acc ? acc.prepare(`SELECT status FROM proposals WHERE source = ? AND target_key LIKE ? AND status <> 'superseded'
    AND NOT (status = 'pending' AND json_extract(evidence_json, '$.corroboration') IN (?, ?)) LIMIT 1`) : null;
  const records = new Map<string, RecordRow[] | null>();
  const recordOf = (title: string) => {
    if (!records.has(title)) { try { records.set(title, parseRecordTable((JSON.parse(fs.readFileSync(cacheFile(cacheDir, title), "utf8")) as { wikitext: string }).wikitext)); } catch { records.set(title, null); } }
    return records.get(title)!;
  };
  const resolve = (f: { text: string; link: string }) => byTitle.get(f.link.toLowerCase()) ?? byTitle.get(f.text.toLowerCase()) ?? (f.text ? h.boxers.filter((b) => sameName(b.name, f.text)) : []).find((_, __, all) => all.length === 1) ?? null;
  for (const { file, article } of fightIndex(cacheDir).values()) {
    let w = "";
    try { w = (JSON.parse(fs.readFileSync(file, "utf8")) as { wikitext: string }).wikitext; } catch { continue; }
    const raw = boxDate(w), date = raw ? isoDate(raw) : null;
    if (!date) continue;
    out.read++;
    const a = resolve(field(w, "fighter1")), b = resolve(field(w, "fighter2"));
    const name = article.replace(/_/g, " ");
    if (!a || !b || a.id === b.id) continue; // a fighter the site does not hold: nothing to write (no fighter is ever made here)
    if (date >= cutoff) continue; // the vendor's to bring
    if (busy(h, a, b, date)) continue; // held already (or a card for one of them that night: another source's business)
    const [red, blue] = a.ext < b.ext ? [a, b] : [b, a];
    const key = `history|${date}|${red.ext}|${blue.ext}`;
    if (proposed?.get(HISTORY_SOURCE_ID, key, ...OWN)) continue; // the records reader has it already (waiting, approved or rejected)
    const box = boxResult(w, a.name, b.name);
    if (!box) { out.refused.push({ fight: name, reason: "the summary box gives no result" }); continue; }
    // the scheduled distance, from a fighter's record row for that night
    const days = [-1, 0, 1].map((d) => new Date(Date.parse(date + "T00:00:00Z") + d * 86400000).toISOString().slice(0, 10));
    let row: RecordRow | null = null, holder = a, opponent = b, page = "";
    for (const [x, y] of [[a, b], [b, a]] as const) {
      if (!x.title) continue;
      const rows = recordOf(x.title.replace(/ /g, "_"))?.filter((r) => days.includes(r.date) && ((!!y.title && r.opponentLink === y.title.replace(/_/g, " ")) || [y.name, ...y.aliases].some((n) => sameName(n, r.opponent)))) ?? [];
      if (rows.length === 1) { row = rows[0]; holder = x; opponent = y; page = x.title.replace(/ /g, "_"); break; }
    }
    let fight = row ? fightOf(row, holder, opponent) : null;
    // round 268 (option 1): no record row, or one that does not give the distance exactly: the article's own words, when they give one distance
    let alone = false, roundsWords = "";
    if (!fight) {
      const said = scheduledWords(box.line, w), rounds = said?.rounds ?? null, decision = ["UD", "SD", "MD"].includes(box.method ?? ""), draw = box.method === "D";
      const endRound = decision || draw ? rounds : box.round;
      const why = !row ? "no fighter's record row for that night gives the scheduled rounds" : "the record row does not give the rounds exactly";
      if (!rounds) { out.refused.push({ fight: name, reason: `${why}, and the article's text gives no one distance` }); continue; }
      if (!box.method || !["KO", "TKO", "RTD", "DQ", "UD", "SD", "MD", "D"].includes(box.method) || !endRound || endRound > rounds) { out.refused.push({ fight: name, reason: `${why}, and the article's box does not give the method and round` }); continue; }
      const winner = box.winner === null ? null : box.winner === "red" ? a : b;
      if (!winner && !draw) { out.refused.push({ fight: name, reason: `${why}, and the article's box names no winner` }); continue; }
      fight = { winner, method: draw ? "DRAW" : box.method, endRound, rounds };
      alone = true;
      roundsWords = said!.words;
      if (!row) { holder = a; opponent = b; }
    }
    const boxWinner = box.winner === null ? null : box.winner === "red" ? a : b; // boxResult's red/blue are fighter1/fighter2 here
    if (!alone && (box.winner !== null || box.method === "D" || box.method === "NC") && (boxWinner?.id ?? null) !== (fight.winner?.id ?? null)) { out.refused.push({ fight: name, reason: `the article's box and ${holder.name}'s record name different winners` }); continue; }
    if (!alone && box.round !== null && fight.endRound !== null && box.round !== fight.endRound) { out.refused.push({ fight: name, reason: `the article's box says round ${box.round}, ${holder.name}'s record round ${fight.endRound}` }); continue; }
    if (shiftedTwin(h, holder, opponent, date, fight.winner?.id ?? null)) { out.refused.push({ fight: name, reason: "the vendor holds this fight under another date" }); continue; }
    // round 268 (option 1): when the record's notes, the nearest fights and the stored divisions do not settle it, the article's box (titles, then weights)
    const held = { wc: meta.get(holder.id) ?? null }, other = { wc: meta.get(opponent.id) ?? null };
    const byRow = row ? divisionFor(row, held, other, () => divisionOf(h, holder, opponent, date)) : null;
    const nearDiv = !row ? divisionOf(h, holder, opponent, date) : null;
    const div = byRow && !("refused" in byRow) ? byRow : nearDiv ? { division: nearDiv, from: "both fighters' nearest held fights (within two years)" } : boxDivision(w) ?? (byRow ?? { refused: "no title note names the division, the two boxers' nearest held fights do not settle it, and their divisions differ: the division is not known" });
    if ("refused" in div) { out.refused.push({ fight: name, reason: `${div.refused}; the article's box does not name it either` }); continue; }
    const place = placeOf(row?.location || field(w, "location").text); // the record's cell ends with a country; a box often with a state
    const cardName = `${red.name} vs. ${blue.name}`;
    const card = { externalId: `${HISTORY_EVENT_PREFIX}${date}:${red.ext}:${blue.ext}`, name: cardName, date, ...place };
    // the box's method when it names one (it is the article's own statement), else the record's
    const boxSays = box.method && ["KO", "TKO", "RTD", "DQ", "UD", "SD", "MD"].includes(box.method) ? box.method : fight.method;
    // round 259 (the owner's option 2): a decision before the scheduled distance is a technical decision (Holyfield v Rahman: the cards read after the
    // 8th of 12, the box saying "split"); a draw so, a technical draw
    const early = fight.endRound !== null && fight.endRound < fight.rounds;
    const method = early && ["UD", "SD", "MD", "TD"].includes(boxSays) ? "TD" : early && ["D", "DRAW", "TDRAW"].includes(boxSays) ? "TDRAW" : boxSays;
    out.scope.push(key);
    out.changes.push({
      kind: "fight_added",
      targetKey: key,
      label: `${a.name} v ${b.name}, ${date}${place.city ? ` (${[place.city, place.country].filter(Boolean).join(", ")})` : ""}: ${fight.winner ? `${fight.winner.name} won` : "draw"} by ${method}, round ${fight.endRound} of ${fight.rounds} (${alone ? FIGHT_ARTICLE_ONLY : FIGHT_ARTICLE_CORROBORATION})`,
      old: null,
      new: { method, winner: fight.winner?.name ?? null, endRound: fight.endRound, rounds: fight.rounds, division: div.division, card: cardName },
      evidence: {
        page: article, revision: "", url: `https://en.wikipedia.org/wiki/${encodeURIComponent(article)}`, quote: `result: ${box.line}`,
        corroboration: alone ? FIGHT_ARTICLE_ONLY : FIGHT_ARTICLE_CORROBORATION, ...(alone ? { roundsFrom: "the article's text", roundsQuote: roundsWords } : { alsoPage: page, recordQuote: row!.quote }), divisionFrom: div.from,
        apply: { eventExternalId: card.externalId, newCard: card, redExternalId: red.ext, blueExternalId: blue.ext, winnerExternalId: fight.winner?.ext ?? null, method, endRound: fight.endRound, rounds: fight.rounds, weightClass: div.division },
      },
    });
  }
  return out;
}

/** Round 259: the keys of this reader's waiting proposals (told apart from the records reader's by their corroboration). */
export const ownPending = (acc: DatabaseSync): string[] =>
  (acc.prepare("SELECT target_key k FROM proposals WHERE source = ? AND status = 'pending' AND json_extract(evidence_json, '$.corroboration') IN (?, ?)").all(HISTORY_SOURCE_ID, ...OWN) as { k: string }[]).map((r) => r.k);
/** Stores the run's fights in the Wikipedia-records queue; only its own keys are looked at, so nothing the records reader proposed is touched. */
export function proposeFightArticles(acc: DatabaseSync, run: FightArticleRun) {
  // round 259 (option 5): this reader's waiting proposals are in scope too, so one it no longer gives is withdrawn (superseded)
  const mine = new Set([...run.scope, ...ownPending(acc)]);
  return reconcile(acc, HISTORY_SOURCE_ID, run.changes, (key) => mine.has(key));
}

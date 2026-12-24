import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { boxDate, boxResult } from "../fight-infobox";
import { cacheFile, fightIndex } from "../rtd-check";
import { divisionOf, fightOf, readHeld, sameName } from "./fights";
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
    AND NOT (status = 'pending' AND json_extract(evidence_json, '$.corroboration') = ?) LIMIT 1`) : null;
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
    if (proposed?.get(HISTORY_SOURCE_ID, key, FIGHT_ARTICLE_CORROBORATION)) continue; // the records reader has it already (waiting, approved or rejected)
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
    if (!row) { out.refused.push({ fight: name, reason: "no fighter's record row for that night gives the scheduled rounds" }); continue; }
    const fight = fightOf(row, holder, opponent);
    if (!fight) { out.refused.push({ fight: name, reason: "the record row does not give the rounds exactly" }); continue; }
    const boxWinner = box.winner === null ? null : box.winner === "red" ? a : b; // boxResult's red/blue are fighter1/fighter2 here
    if ((box.winner !== null || box.method === "D" || box.method === "NC") && (boxWinner?.id ?? null) !== (fight.winner?.id ?? null)) { out.refused.push({ fight: name, reason: `the article's box and ${holder.name}'s record name different winners` }); continue; }
    if (box.round !== null && fight.endRound !== null && box.round !== fight.endRound) { out.refused.push({ fight: name, reason: `the article's box says round ${box.round}, ${holder.name}'s record round ${fight.endRound}` }); continue; }
    if (shiftedTwin(h, holder, opponent, date, fight.winner?.id ?? null)) { out.refused.push({ fight: name, reason: "the vendor holds this fight under another date" }); continue; }
    const div = divisionFor(row, { wc: meta.get(holder.id) ?? null }, { wc: meta.get(opponent.id) ?? null }, () => divisionOf(h, holder, opponent, date));
    if ("refused" in div) { out.refused.push({ fight: name, reason: div.refused }); continue; }
    const place = placeOf(row.location || field(w, "location").text); // the record's cell ends with a country; a box often with a state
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
      label: `${a.name} v ${b.name}, ${date}${place.city ? ` (${[place.city, place.country].filter(Boolean).join(", ")})` : ""}: ${fight.winner ? `${fight.winner.name} won` : "draw"} by ${method}, round ${fight.endRound} of ${fight.rounds} (${FIGHT_ARTICLE_CORROBORATION})`,
      old: null,
      new: { method, winner: fight.winner?.name ?? null, endRound: fight.endRound, rounds: fight.rounds, division: div.division, card: cardName },
      evidence: {
        page: article, revision: "", url: `https://en.wikipedia.org/wiki/${encodeURIComponent(article)}`, quote: `result: ${box.line}`,
        corroboration: FIGHT_ARTICLE_CORROBORATION, alsoPage: page, recordQuote: row.quote, divisionFrom: div.from,
        apply: { eventExternalId: card.externalId, newCard: card, redExternalId: red.ext, blueExternalId: blue.ext, winnerExternalId: fight.winner?.ext ?? null, method, endRound: fight.endRound, rounds: fight.rounds, weightClass: div.division },
      },
    });
  }
  return out;
}

/** Round 259: the keys of this reader's waiting proposals (told apart from the records reader's by their corroboration). */
export const ownPending = (acc: DatabaseSync): string[] =>
  (acc.prepare("SELECT target_key k FROM proposals WHERE source = ? AND status = 'pending' AND json_extract(evidence_json, '$.corroboration') = ?").all(HISTORY_SOURCE_ID, FIGHT_ARTICLE_CORROBORATION) as { k: string }[]).map((r) => r.k);
/** Stores the run's fights in the Wikipedia-records queue; only its own keys are looked at, so nothing the records reader proposed is touched. */
export function proposeFightArticles(acc: DatabaseSync, run: FightArticleRun) {
  // round 259 (option 5): this reader's waiting proposals are in scope too, so one it no longer gives is withdrawn (superseded)
  const mine = new Set([...run.scope, ...ownPending(acc)]);
  return reconcile(acc, HISTORY_SOURCE_ID, run.changes, (key) => mine.has(key));
}

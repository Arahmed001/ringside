import fs from "node:fs";
import { alsoIn } from "../other-wikis";
import type { DatabaseSync } from "node:sqlite";
import { aboutThisFight, fightArticleFiles, sentencesOf } from "../rtd-check";
import { ringNamesOf } from "../fight-infobox";
import { hasBoutColumn, heldScoresSql } from "../judges-scores";
import { reconcile, refreshEvidence } from "./proposals";
import type { ApplyOutcome, Change, WatchContext, WatchResult, WatchSource } from "./types";

/**
 * Round 256 (the owner's option 3): the three judges' scores of a decision, from the fight's own Wikipedia article ("with scores of 116–112, 115–114
 * and 115–113"), for a fight the site holds without them. Each is a proposal an administrator approves; approving writes the scores (red's first, as
 * the vendor's are) where none are held, and the vendor's own scores, when they come, are kept over them (the load writes its own only where it has
 * some). Only unanimous and majority decisions: every card then favours the winner or is even, so whose score is whose is known; a split decision's
 * or a draw's sentence seldom says which judge had whom. A sentence is read only when it names one of the two fighters or the judges, gives exactly
 * three scores, and each adds up to what the scheduled rounds allow (10-10 to 10-7 a round), so another fight's or an amateur bout's scores are not.
 */
export const SCORES_SOURCE_ID = "wikipedia:scores";
const SCORE = /\b(\d{2,3})\s*[–\-−]\s*(\d{2,3})\b/g;
const UNOFFICIAL = /\b(?:unofficial\w*|media|press|ringside|reporters?|observers|writers?|HBO|Showtime|ESPN|Sky Sports|DAZN|BBC|Lederman|Sweet Science|CompuBox|scored it|had it)\b/i;

/** Round 258: without accents ("Munguía" is Munguia). */
const fold = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const surname = (name: string) => name.trim().split(/\s+/).filter((w) => !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(w)).pop() ?? name;

/** The three scores a sentence gives, each as [winner's, loser's], when they fit a decision over `rounds` rounds with `method`; else null. */
export function scoresIn(sentence: string, rounds: number, method: "UD" | "MD"): [number, number][] | null {
  const all = [...sentence.matchAll(SCORE)].map((m) => [Number(m[1]), Number(m[2])] as [number, number]);
  if (all.length !== 3) return null;
  if (!all.every(([a, b]) => a + b >= 17 * rounds && a + b <= 20 * rounds && a <= 10 * rounds && b <= 10 * rounds)) return null;
  const won = all.map(([a, b]) => [Math.max(a, b), Math.min(a, b)] as [number, number]);
  // a unanimous decision: all three for the winner; a majority: two for the winner and one even. A sentence whose scores point both ways is a split.
  const even = all.filter(([a, b]) => a === b).length;
  if (method === "UD" && even) return null;
  if (method === "MD" && even !== 1) return null;
  // scores written both ways round, or a sentence naming another kind of decision, tell another fight (or a split)
  if (new Set(all.filter(([a, b]) => a !== b).map(([a, b]) => a > b)).size > 1) return null;
  // another of their fights told in the same sentence (the first fight's draw, the rematch)
  if (/\b(?:draw|rematch|first (?:fight|bout|meeting)|previous|earlier)\b/i.test(sentence)) return null;
  // round 258 (the owner's option 4): the press's or a broadcaster's own cards (Ward v Kovalev was read from "Harold Lederman, HBO Sports: 116–111")
  // round 346: "judge … Caiz Jr scored it 115–113" is official; "scored it" and "had it" tell of the press only where no judge is named
  if (UNOFFICIAL.test(/\bjudges?\b/i.test(sentence) ? sentence.replace(/\b(?:scored|had) it\b/gi, "") : sentence)) return null;
  if (/\bsplit\b/i.test(sentence) || (method === "UD" && /\bmajority\b/i.test(sentence)) || (method === "MD" && /\bunanimous\b/i.test(sentence))) return null;
  return won;
}

interface Row { id: number; date: string; red: string; blue: string; method: "UD" | "MD"; rounds: number; side: "red" | "blue" | null; scores: string | null; ext: string | null; nth: number }
const NTH = `(SELECT COUNT(*) FROM bouts p JOIN events pe ON pe.id = p.event_id WHERE ((p.red_id = b.red_id AND p.blue_id = b.blue_id) OR (p.red_id = b.blue_id AND p.blue_id = b.red_id)) AND COALESCE(p.status, '') <> 'cancelled' AND (pe.date < e.date OR (pe.date = e.date AND p.id <= b.id)))`;

export interface ScoreFinding { boutId: number; /** round 346: the fight's own id, which a load from scratch keeps */ ext?: string | null; date: string; red: string; blue: string; held: string; says: string; scores: string[]; sentence: string; article: string; url: string; /** round 260 (option 2): why the held cards are likely wrong; such a row can be corrected to the article's */ likely?: string; set?: { scores: string }; /** round 265 (option 3): the other Wikipedias' fight articles that give a card */ others?: import("../other-wikis").OtherVote[] }

/**
 * Round 260 (the owner's option 2): whether the held cards are likely wrong beside the article's: they fit the result neither way round (a unanimous
 * decision's three cards for the winner; a majority's two and a level one), or the article's cards, which do fit, are wider by 3 points a card or more
 * (Camacho v Chávez 1992 held 112-114 on all three, the article 107-120, 110-119, 111-117). Null when the held cards may stand.
 */
export function heldLikelyWrong(held: string[], article: string[], method: string): string | null {
  const pairs = (xs: string[]) => xs.map((x) => x.split("-").map(Number) as [number, number]);
  const fits = (cs: [number, number][]) => {
    const a = cs.filter(([p, q]) => p > q).length, l = cs.filter(([p, q]) => p === q).length;
    return method === "UD" ? a === cs.length : method === "MD" ? a === cs.length - 1 && l === 1 : true;
  };
  const h = pairs(held), w = pairs(article);
  if (h.length !== 3 || w.length !== 3 || h.some((c) => c.some(Number.isNaN))) return null;
  const flip = (cs: [number, number][]) => cs.map(([p, q]) => [q, p] as [number, number]);
  const artFits = fits(w) || fits(flip(w));
  if (!fits(h) && !fits(flip(h)) && artFits) return "the held cards do not give this result";
  const margin = (cs: [number, number][]) => cs.reduce((n, [p, q]) => n + Math.abs(p - q), 0);
  if (artFits && margin(w) - margin(h) >= 9) return "the article's cards are much wider than the held ones";
  return null;
}
export interface ScoresRun { missing: ScoreFinding[]; agree: ScoreFinding[]; differ: ScoreFinding[] }

/** Reads every unanimous or majority decision the site holds that has an article about it in the cache. */
export function readScores(main: DatabaseSync, cacheDir: string): ScoresRun {
  const out: ScoresRun = { missing: [], agree: [], differ: [] };
  const rows = main.prepare(`SELECT b.id, e.date, r.name red, u.name blue, b.method, b.rounds, ${heldScoresSql(main, "NULLIF(b.report_scores, '[]')")} scores, b.external_id ext, ${NTH} nth,
      CASE WHEN b.winner_id = b.red_id THEN 'red' WHEN b.winner_id = b.blue_id THEN 'blue' END side
    FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id
    WHERE b.method IN ('UD', 'MD') AND b.rounds > 0 AND COALESCE(b.status, '') <> 'cancelled' ORDER BY e.date`).all() as unknown as Row[];
  const texts = new Map<string, string | null>();
  const text = (file: string) => { if (!texts.has(file)) { try { texts.set(file, (JSON.parse(fs.readFileSync(file, "utf8")) as { wikitext: string }).wikitext); } catch { texts.set(file, null); } } return texts.get(file)!; };
  for (const b of rows) {
    if (!b.side) continue;
    const names = [surname(b.red), surname(b.blue)];
    const hits: { won: [number, number][]; sentence: string; article: string }[] = [];
    for (const { file, article } of fightArticleFiles(cacheDir, b.red, b.blue, b.nth)) {
      const w = text(file);
      if (!w || !aboutThisFight(w, b.date, b.red, b.blue, ringNamesOf(main))) continue;
      for (const s of sentencesOf(w)) {
        // round 258 (option 4): the sentence names one of the two (an undercard's "in favour of Burnett" and "The judges scorecards read …" were read)
        const plain = fold(s);
        if (!names.some((n) => plain.includes(fold(n)))) continue;
        // a winner named who is neither of them: another fight's cards
        const favour = /\b(?:in favou?r of|for|to)\s+(\p{Lu}[\p{L}'’.-]+(?:\s+\p{Lu}[\p{L}'’.-]+)*)/u.exec(s)?.[1];
        if (favour && !names.some((n) => fold(favour).includes(fold(n)))) continue;
        if ((s.match(/\b(?:19|20)\d\d\b/g) ?? []).some((y) => y !== b.date.slice(0, 4))) continue; // a sentence about another year's fight
        const won = scoresIn(s, b.rounds, b.method);
        if (won) hits.push({ won, sentence: s, article });
      }
    }
    if (!hits.length) continue;
    // the vendor's scores are not always red's first (Maidana v Broner is held 109-117): compared whichever way round
    const plain = (xs: string[]) => xs.map((x) => x.split("-").map(Number).sort((p, q) => q - p).join("-")).sort().join();
    const held = b.scores ? (JSON.parse(b.scores) as string[]) : null;
    const told = (h: (typeof hits)[number]) => plain(h.won.map((c) => c.join("-")));
    // round 346: an article that gives two different sets of cards (Zbik v Chávez Jr: 115-113 judge by judge, 115-114 in the fight list) settles nothing,
    // unless one of them is the set held
    const hit = (held && hits.find((h) => told(h) === plain(held))) || (new Set(hits.map(told)).size === 1 ? hits[0] : null);
    if (!hit) continue;
    // red's score first, as the site keeps them
    const scores = hit.won.map(([w, l]) => (b.side === "red" ? `${w}-${l}` : `${l}-${w}`));
    const f: ScoreFinding = { boutId: b.id, ext: b.ext, date: b.date, red: b.red, blue: b.blue, held: held ? held.join(", ") : "—", says: scores.join(", "), scores, sentence: hit.sentence.slice(0, 400), article: hit.article, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(hit.article)}` };
    if (!held) out.missing.push(f);
    else if (plain(held) === plain(scores)) out.agree.push(f);
    else {
      const why = heldLikelyWrong(held, scores, b.method);
      out.differ.push(why ? { ...f, likely: why, set: { scores: scores.join(", ") } } : f);
    }
  }
  return out;
}

export function scoreChanges(run: ScoresRun): { changes: Change[]; scope: string[] } {
  const changes = run.missing.map((f): Change => ({
    kind: "scores_added",
    targetKey: `scores|${f.boutId}`,
    label: `${f.red} v ${f.blue}, ${f.date}: judges' scores ${f.says} (red's first)`,
    old: null,
    new: { scores: f.scores },
    evidence: { page: f.article, url: f.url, quote: f.sentence, ...alsoIn(f.others), apply: { boutId: f.boutId, ...(f.ext ? { ext: f.ext } : {}), scores: f.scores } },
  }));
  return { changes, scope: changes.map((c) => c.targetKey) };
}

/** Round 346: an approved score as kept on the fight: red's number first, with the article it came from. */
export type WikiScores = { scores: string[]; page: string; url: string };
type Proposal = { kind: string; label?: string; evidence: unknown };
type Evidence = { page?: string; url?: string; apply?: { boutId?: number; ext?: string; scores?: string[] } } | null;

/**
 * The fight a proposal is about. By its own id where the proposal keeps it (round 346); an older proposal has only the row's number, which a load from
 * scratch may give to another fight, so both surnames must stand in its label.
 */
function boutOf(main: DatabaseSync, p: Proposal) {
  const a = (p.evidence as Evidence)?.apply;
  const row = main.prepare(`SELECT b.id, b.external_id ext, b.method, b.vendor_scores s, r.name red, u.name blue FROM bouts b JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id WHERE ${a?.ext ? "b.external_id" : "b.id"} = ?`)
    .get(a?.ext ?? a?.boutId ?? -1) as { id: number; ext: string | null; method: string | null; s: string | null; red: string; blue: string } | undefined;
  if (!row || a?.ext || !p.label) return row;
  const label = fold(p.label);
  return [row.red, row.blue].every((n) => label.includes(fold(surname(n)))) ? row : undefined;
}
const wikiOf = (main: DatabaseSync, id: number): WikiScores | null => {
  if (!hasBoutColumn(main, "wiki_scores")) return null;
  const v = (main.prepare("SELECT wiki_scores v FROM bouts WHERE id = ?").get(id) as { v: string | null } | undefined)?.v;
  return v ? (JSON.parse(v) as WikiScores) : null;
};
function keep(main: DatabaseSync, id: number, e: Evidence) {
  if (!hasBoutColumn(main, "wiki_scores")) main.exec("ALTER TABLE bouts ADD COLUMN wiki_scores TEXT"); // a database not yet opened by this version
  const url = /^https:\/\/[a-z-]+\.wikipedia\.org\//.test(e?.url ?? "") ? e!.url! : "";
  main.prepare("UPDATE bouts SET wiki_scores = ? WHERE id = ?").run(JSON.stringify({ scores: e!.apply!.scores!, page: e?.page ?? "", url } satisfies WikiScores), id);
}

/**
 * Puts approved scores on a fight that still has none; refuses (stale) a fight that has gone, is no longer a decision, or has scores now.
 * Round 346: kept apart from the supplier's (bouts.wiki_scores), which they used to be written among: the page said "As given by the data supplier".
 */
export function applyScores(main: DatabaseSync, p: Proposal): ApplyOutcome {
  const e = p.evidence as Evidence, a = e?.apply;
  if (p.kind !== "scores_added" || !a?.boutId || !Array.isArray(a.scores) || a.scores.length !== 3 || !a.scores.every((s) => /^\d{2,3}-\d{2,3}$/.test(s))) return { ok: false, error: "bad_proposal" };
  const b = boutOf(main, p);
  if (!b || !["UD", "MD"].includes(b.method ?? "")) return { ok: false, error: "stale" };
  const now = b.s ? (JSON.parse(b.s) as string[]) : wikiOf(main, b.id)?.scores;
  if (now) return now.join() === a.scores.join() ? { ok: true, changed: false } : { ok: false, error: "stale" };
  keep(main, b.id, e);
  return { ok: true, changed: true };
}

const approvedScores = (acc: DatabaseSync) => (acc.prepare("SELECT kind, label, evidence_json FROM proposals WHERE source = ? AND status = 'approved'").all(SCORES_SOURCE_ID) as { kind: string; label: string; evidence_json: string | null }[])
  .map((r): Proposal => ({ kind: r.kind, label: r.label, evidence: JSON.parse(r.evidence_json ?? "null") }));

/** After a load from scratch: approved scores put back where the fight has none. */
export function replayScores(main: DatabaseSync, acc: DatabaseSync): number {
  let n = 0;
  for (const p of approvedScores(acc)) { const x = applyScores(main, p); if (x.ok && x.changed) n++; }
  return n;
}

/**
 * Round 346: the scores approved before this round were written among the supplier's. Each still standing there exactly as approved is moved to its own
 * place; one an administrator has since corrected by hand is left, as is any the supplier has replaced. Safe to run again.
 */
export function separateApprovedScores(main: DatabaseSync, acc: DatabaseSync): number {
  const byHand = acc.prepare("SELECT 1 FROM reports WHERE target_type = 'bout' AND target_ext = ? AND field = 'scores' AND status = 'accepted' AND state = 'active'");
  let n = 0;
  for (const p of approvedScores(acc)) {
    const e = p.evidence as Evidence, b = e?.apply?.scores ? boutOf(main, p) : undefined;
    if (!b?.s || b.s !== JSON.stringify(e!.apply!.scores) || (b.ext && byHand.get(b.ext))) continue;
    // a fight since corrected to a stoppage never went to the cards: what was approved is another meeting's (Fury v Chisora II had the first fight's)
    if (["UD", "MD"].includes(b.method ?? "")) keep(main, b.id, e);
    main.prepare("UPDATE bouts SET vendor_scores = NULL WHERE id = ?").run(b.id);
    n++;
  }
  return n;
}

export function proposeScores(acc: DatabaseSync, run: ScoresRun) {
  const { changes } = scoreChanges(run);
  // every waiting proposal of this source is in scope: one whose fight has scores now, or is no longer read, is superseded
  const r = reconcile(acc, SCORES_SOURCE_ID, changes, () => true);
  refreshEvidence(acc, SCORES_SOURCE_ID, changes); // round 265: the other Wikipedias' agreement reaches proposals already waiting
  return r;
}

export const scoresSource: WatchSource = {
  id: SCORES_SOURCE_ID,
  label: "Wikipedia fight articles (the judges' scores of decisions we hold without them)",
  kind: "details",
  terms: "Text CC BY-SA 4.0 (credit Wikipedia, link the article); read from the articles the Monday retirement check has cached. A single unofficial source: shown to the approver as such.",
  enabled: true,
  async run(ctx: WatchContext): Promise<WatchResult> {
    const run = readScores(ctx.main, ctx.fetch.cacheDir ?? "data/wikipedia-cache");
    const { changes, scope } = scoreChanges(run);
    return { changes, scope, refused: [], compared: run.missing.length + run.agree.length + run.differ.length };
  },
  apply: (main, p) => applyScores(main, p),
};

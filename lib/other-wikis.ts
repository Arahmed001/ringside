import fs from "node:fs";
import path from "node:path";
import { call, fetchPage, type FetchOptions } from "./importers/wikipedia-champions";
import { bodiesOf } from "./stoppage-check"; // round 266 (option 2): WBA, WBC, IBF, WBO, IBO and The Ring are written alike in every language

/**
 * Round 263 (the owner's option 2): a second source from the other Wikipedias. For a KO, TKO or DQ the site holds otherwise, and a held card the English
 * fight article calls likely wrong, the same fight's article in Spanish, German, French, Italian or Portuguese (found through the English article's language
 * links) is read too. Only fight articles: a fighter's article tells many fights, and a whole page in another language cannot be pinned to one of them.
 *
 * The reading is strict. A method counts only when the page's opening (the infobox and the lead, before any results table) names one way of ending and no
 * other; a card only when every score the English article gives is there too. Anything less is no vote. An agreeing page is counted with the English
 * articles ("{n} articles agree"); nothing is corrected by it.
 */
export const OTHER_LANGS = ["es", "de", "fr", "it", "pt"] as const;
export type OtherLang = (typeof OTHER_LANGS)[number];
/** Other-language pages fetched at most in one run (one a second). */
export const OTHER_MAX = 200;

export interface OtherVote {
  lang: OtherLang; title: string; url: string; /** the method or card the page gives, when it gives one */ says: string | null; agrees: boolean;
  /** round 265 (the owner's option 1): read from a fight article's opening, or from a fighter's record table (shown, not counted as an article) */
  from?: "opening" | "record";
}
/** Round 265 (option 1): the votes counted as articles agreeing: other-language fight articles only (record tables are often copied from one another). */
export const countedAgreeing = (v: OtherVote[] | undefined) => (splitVotes(v) ? 0 : (v ?? []).filter((x) => x.agrees && x.from !== "record").length);
/**
 * Round 267 (the owner's option 4): the other Wikipedias disagree among themselves: two or more different answers among the pages that give one (agreeing
 * with the English article is one answer). Such votes count neither way: not as articles agreeing, nor as siding with the site.
 */
export function splitVotes(v: OtherVote[] | undefined): boolean {
  // (fight articles only: a record table is often copied from another and does not split them; round 265 does not count it either)
  const answers = new Set((v ?? []).filter((x) => x.from !== "record" && (x.agrees || x.says !== null)).map((x) => (x.agrees ? "\u0000english" : fold(x.says!))));
  return answers.size >= 2;
}

const otherDir = (cacheDir: string) => path.join(cacheDir, "_other"); // a folder: the readers of the English cache skip it
const linksFile = (cacheDir: string) => path.join(otherDir(cacheDir), "_langlinks.json");
const apiOf = (lang: OtherLang) => (process.env.WIKIPEDIA_API_URL ? process.env.WIKIPEDIA_API_URL : `https://${lang}.wikipedia.org/w/api.php`); // tests serve a local copy
export const otherUrl = (lang: OtherLang, title: string) => `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;

type Links = Record<string, { lang: string; title: string }[]>;
/** Round 265 (the owner's option 4): an article with no other-language page is asked again after this many days; a page held is fetched again after PAGE_DAYS. */
export const LINKS_RECHECK_DAYS = 30;
export const PAGE_RECHECK_DAYS = 90;
const linksAtFile = (cacheDir: string) => path.join(otherDir(cacheDir), "_langlinks-at.json");
function readLinks(cacheDir: string): Links { try { return JSON.parse(fs.readFileSync(linksFile(cacheDir), "utf8")) as Links; } catch { return {}; } }
function readLinksAt(cacheDir: string): Record<string, string> { try { return JSON.parse(fs.readFileSync(linksAtFile(cacheDir), "utf8")) as Record<string, string>; } catch { return {}; } }
function writeJson(f: string, x: unknown) { fs.mkdirSync(path.dirname(f), { recursive: true }); const tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(x)); fs.renameSync(tmp, f); }
function writeLinks(cacheDir: string, l: Links, at: Record<string, string>) { writeJson(linksFile(cacheDir), l); writeJson(linksAtFile(cacheDir), at); }

/**
 * The other-language titles of these English articles (only OTHER_LANGS), ten a request with continuation; remembered in the cache (an article with none is
 * remembered as none). `fetchNew` false reads the cache only.
 */
export async function langLinks(titles: string[], o: FetchOptions & { cacheDir: string; fetchNew?: boolean; now?: number }): Promise<Links> {
  const known = readLinks(o.cacheDir), at = readLinksAt(o.cacheDir), now = o.now ?? Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  // round 265 (option 4): none found, and asked more than LINKS_RECHECK_DAYS ago (or before the dates were kept): asked again
  const stale = (t: string) => (known[t] ?? []).length === 0 && (!at[t] || now - Date.parse(at[t]) > LINKS_RECHECK_DAYS * 86_400_000);
  const want = [...new Set(titles.map((t) => t.replace(/_/g, " ")))].filter((t) => !(t in known) || stale(t));
  if (o.fetchNew !== false) {
    for (let i = 0; i < want.length; i += 10) {
      const batch = want.slice(i, i + 10);
      const got: Links = Object.fromEntries(batch.map((t) => [t, []]));
      let cont: Record<string, string> = {};
      for (let guard = 0; guard < 20; guard++) {
        const j = await call<{ continue?: Record<string, string>; query?: { pages?: { title: string; langlinks?: { lang: string; title: string }[] }[]; normalized?: { from: string; to: string }[]; redirects?: { from: string; to: string }[] } }>(
          { action: "query", prop: "langlinks", lllimit: "max", titles: batch.join("|"), ...cont }, o);
        const hop = (t: string) => { let x = t; for (const n of j.query?.normalized ?? []) if (n.from === x) x = n.to; for (const r of j.query?.redirects ?? []) if (r.from === x) x = r.to; return x; };
        for (const t of batch) {
          const page = (j.query?.pages ?? []).find((p) => p.title === hop(t));
          for (const l of page?.langlinks ?? []) if ((OTHER_LANGS as readonly string[]).includes(l.lang) && !got[t].some((x) => x.lang === l.lang)) got[t].push({ lang: l.lang, title: l.title });
        }
        if (!j.continue) break;
        cont = j.continue;
      }
      Object.assign(known, got);
      for (const t of batch) at[t] = today;
      writeLinks(o.cacheDir, known, at);
    }
  }
  return known;
}

/** The page's opening: everything before its first results or record table, without references and comments (at most 6,000 characters). */
export function opening(wikitext: string): string {
  const cut = wikitext.search(/\n\{\|/);
  return (cut > 0 ? wikitext.slice(0, cut) : wikitext).replace(/<!--[\s\S]*?-->/g, " ").replace(/<ref[^>]*\/>/gi, " ").replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, " ").slice(0, 6000);
}

// a technical knockout in each language (removed before the plain knockout is looked for, as it holds the same words)
const TKO: Record<OtherLang, RegExp> = {
  es: /nocaut t[ée]cnico|k\.?\s?o\.?\s?t[ée]cnico|\btko\b|\bkot\b/gi,
  de: /technische[nrms]? k\.?\s?o\.?|\btko\b|technischer knockout/gi,
  fr: /k\.?-?\s?o\.? technique|\btko\b|\bkot\b|arr[êe]t de l'arbitre/gi,
  it: /k\.?\s?o\.? tecnico|\btko\b|\bkot\b|knock-?out tecnico/gi,
  pt: /nocaute t[ée]cnico|\btko\b|\bkot\b/gi,
};
const KO: Record<OtherLang, RegExp> = {
  es: /nocaut|\bk\.\s?o\.|\bko\b|knock-?out/i,
  de: /\bk\.\s?o\.|\bko\b|knock-?out/i,
  fr: /\bk\.-?\s?o\.?|\bko\b|knock-?out/i,
  it: /\bk\.\s?o\.|\bko\b|knock-?out/i,
  pt: /nocaute|\bk\.\s?o\.|\bko\b|knock-?out/i,
};
const DQ: Record<OtherLang, RegExp> = { es: /descalifica/i, de: /disqualifi/i, fr: /disqualifi/i, it: /squalific/i, pt: /desqualifica/i };

/** The one way of ending a page's opening names (KO, TKO or DQ), or null when it names none or more than one. */
export function methodIn(lang: OtherLang, wikitext: string): "KO" | "TKO" | "DQ" | null {
  return methodInText(lang, opening(wikitext));
}

/** The judges' scores a page gives ("116–112"), as "116-112", in the order written. */
export function scoresIn(wikitext: string): string[] {
  return [...wikitext.matchAll(/\b(1[0-2]\d|[4-9]\d)\s*(?:[-–—:]|&ndash;|\{\{(?:ndash|snd)\}\})\s*(1[0-2]\d|[4-9]\d)\b/g)].map((m) => `${m[1]}-${m[2]}`);
}
/** Every score in `want` (either way round) is in the page, each used once. */
export function cardIn(wikitext: string, want: string[]): boolean {
  const have = scoresIn(wikitext);
  for (const w of want) {
    const [a, b] = w.split("-");
    const i = have.findIndex((h) => h === `${a}-${b}` || h === `${b}-${a}`);
    if (i < 0) return false;
    have.splice(i, 1);
  }
  return want.length > 0;
}

/** Letters without accents, lower case: "Nápoles" -> "napoles". */
export const fold = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/**
 * Round 264 (the owner's option 1): the one row of a fighter's record table (any table on the page) that names the opponent's surname and the year; null
 * when none does, or more than one (a rematch the same year).
 */
export function recordRow(wikitext: string, opponent: string, year: string): string | null {
  const sur = fold(opponent.trim().split(/\s+/).filter((w) => !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(w)).pop() ?? opponent);
  const rows: string[] = [];
  for (const table of wikitext.split(/\n\{\|/).slice(1)) {
    for (const row of table.split(/\n\|\}/)[0].split(/\n\|-[^\n]*/)) {
      const f = fold(row);
      if (f.includes(sur) && new RegExp(`\\b${year}\\b`).test(f)) rows.push(row);
    }
  }
  return rows.length === 1 ? rows[0] : null;
}

/** Round 264: the one way of ending a piece of text names (KO, TKO or DQ), or null; methodIn reads a page's opening with it. */
export function methodInText(lang: OtherLang, text: string): "KO" | "TKO" | "DQ" | null {
  const tko = new RegExp(TKO[lang].source, "i").test(text);
  const ko = KO[lang].test(text.replace(TKO[lang], " "));
  const dq = DQ[lang].test(text);
  const found = [ko && "KO", tko && "TKO", dq && "DQ"].filter(Boolean) as ("KO" | "TKO" | "DQ")[];
  return found.length === 1 ? found[0] : null;
}

// round 264 (the owner's option 3): a corner retirement, and a round's number, in each language
const RTD: Record<OtherLang, RegExp> = {
  es: /\brtd\b|abandon[oó]|se retir[oó]|retiro/i, de: /\brtd\b|aufgabe|gab .{0,30}auf/i, fr: /\brtd\b|abandon/i,
  it: /\brtd\b|ritiro|abbandon/i, pt: /\brtd\b|desist[eê]ncia|abandono|desistiu/i,
};
const ROUND: Record<OtherLang, RegExp> = {
  es: /(\d{1,2})\s*(?:\.?\s*[ºo°]|\.ª)?\s*(?:asalto|round)|(?:asalto|round)\s*(\d{1,2})\b/gi,
  de: /(\d{1,2})\.\s*runde|runde\s*(\d{1,2})\b/gi,
  fr: /(\d{1,2})\s*(?:e|ème|eme|er|re)\s*(?:round|reprise)|(?:round|reprise)\s*(\d{1,2})\b/gi,
  it: /(\d{1,2})\s*(?:[°ºª]|\.)?\s*(?:round|ripresa)|(?:round|ripresa)\s*(\d{1,2})\b/gi,
  pt: /(\d{1,2})\s*(?:\.?\s*[ºo°]|\.ª)?\s*(?:assalto|round)|(?:assalto|round)\s*(\d{1,2})\b/gi,
};
/**
 * Round 264: a corner retirement's round in a page's opening or a record row: the text must name a retirement; the round is the one number a round word
 * gives, or in a record row the first number in the cell after the retirement's. Null when it gives none or more than one.
 */
export function rtdRoundIn(lang: OtherLang, text: string, row: boolean): number | null {
  if (!RTD[lang].test(text)) return null;
  if (row) {
    const cells = text.split(/\n\||\|\|/).map((c) => c.trim());
    const at = cells.findIndex((c) => RTD[lang].test(c));
    const next = at >= 0 ? cells[at + 1]?.match(/^\{?\{?[^0-9]{0,6}(\d{1,2})\b/) : null;
    if (next) return Number(next[1]);
  }
  const ns = new Set([...text.matchAll(ROUND[lang])].map((m) => Number(m[1] ?? m[2])).filter((n) => n >= 1 && n <= 15));
  return ns.size === 1 ? [...ns][0] : null;
}

// round 265 (the owner's option 2): the referee, in each language (an infobox field or the word in the text)
const REFEREE: Record<OtherLang, RegExp> = {
  es: /[aá]rbitro|referee/gi, de: /ringrichter|schiedsrichter|referee/gi, fr: /arbitre|referee/gi, it: /arbitro|referee/gi, pt: /[aá]rbitro|referee/gi,
};
const surnameOf = (n: string) => fold(n.trim().split(/\s+/).filter((w) => !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(w)).pop() ?? n);
/**
 * Round 265: which referee a page's opening names: the English article's ("says") or the site's ("held"), by surname within 80 characters after a referee
 * word. Null when it names neither, or both.
 */
export function refereeIn(lang: OtherLang, text: string, says: string, held: string | null): "says" | "held" | null {
  const near = [...text.matchAll(REFEREE[lang])].map((m) => fold(text.slice(m.index!, m.index! + 90)));
  const has = (n: string) => near.some((x) => new RegExp(`\\b${surnameOf(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(x));
  const a = has(says), b = !!held && surnameOf(held) !== surnameOf(says) && has(held);
  return a && !b ? "says" : b && !a ? "held" : null;
}

export interface OtherQuestion {
  article: string; kind: "method" | "card" | "rtd" | "referee" | "titles";
  /** the method the English article gives, its scores, or the retirement's round */ says: string | string[] | number;
  /** what the site holds: the method, the scores, or the round */ held?: string | string[] | number;
  /** round 264 (option 1): a fighter's article: read the record row naming this opponent and year (a fight article is read by its opening) */
  row?: { opponent: string; year: string };
}
export interface OtherRun { questions: number; linked: number; answered: number; pages: number; max: number; /** pages left for another run, the budget spent */ waiting: number; /** round 265 (option 4): pages held for more than 90 days fetched again */ refreshed?: number }

const isFightArticle = (a: string) => /_vs\.?_|\svs\.?\s/i.test(a);

/**
 * The other-language votes for each question (in the same order; undefined where none). Pages already in the cache are always read; with `fetchNew`, the
 * language links and up to `max` new pages are asked for (one a second). A fight's article is read by its opening; a fighter's only by the record row for
 * the question's opponent and year.
 */
export async function otherVotes(qs: OtherQuestion[], o: { cacheDir: string; fetchNew: boolean; max?: number; gapMs?: number; log?: (m: string) => void; now?: number } & Pick<FetchOptions, "fetchImpl" | "sleep">): Promise<{ votes: (OtherVote[] | undefined)[]; run: OtherRun }> {
  const usable = (q: OtherQuestion) => isFightArticle(q.article) || !!q.row;
  const links = await langLinks(qs.filter(usable).map((q) => q.article), { cacheDir: o.cacheDir, fetchNew: o.fetchNew, gapMs: o.gapMs ?? 1000, fetchImpl: o.fetchImpl, sleep: o.sleep, now: o.now });
  const max = o.max ?? OTHER_MAX;
  const run: OtherRun = { questions: qs.length, linked: 0, answered: 0, pages: 0, max, waiting: 0 };
  const texts = new Map<string, string | null>(); // lang:title -> the page (null: could not be had)
  const waiting = new Set<string>();
  const page = async (lang: OtherLang, title: string): Promise<string | null> => {
    const key = `${lang}:${title}`;
    if (texts.has(key)) return texts.get(key)!;
    const dir = path.join(otherDir(o.cacheDir), lang);
    const file = path.join(dir, `${title.replace(/ /g, "_").replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
    const cached = fs.existsSync(file);
    if (!cached && (!o.fetchNew || run.pages >= max)) { waiting.add(key); return null; }
    // round 265 (option 4): a page held for more than PAGE_RECHECK_DAYS is fetched again, within the budget (the copy held is read otherwise)
    const old = cached && o.fetchNew && run.pages < max && (o.now ?? Date.now()) - fs.statSync(file).mtimeMs > PAGE_RECHECK_DAYS * 86_400_000;
    try {
      const t = (await fetchPage(title.replace(/ /g, "_"), { cacheDir: dir, api: apiOf(lang), gapMs: cached && !old ? 0 : o.gapMs ?? 1000, fetchImpl: o.fetchImpl, sleep: o.sleep, refresh: old })).wikitext;
      if (!cached || old) run.pages++;
      if (old) run.refreshed = (run.refreshed ?? 0) + 1;
      texts.set(key, t); return t;
    } catch (e) {
      o.log?.(`  ${lang}: ${title}: ${(e as Error).message}`);
      if (old) { try { const t = (JSON.parse(fs.readFileSync(file, "utf8")) as { wikitext: string }).wikitext; texts.set(key, t); return t; } catch { /* unreadable */ } }
      texts.set(key, null); return null;
    }
  };
  const votes: (OtherVote[] | undefined)[] = [];
  for (const q of qs) {
    if (!usable(q)) { votes.push(undefined); continue; }
    const ls = links[q.article.replace(/_/g, " ")] ?? [];
    if (ls.length) run.linked++;
    const out: OtherVote[] = [];
    for (const l of ls) {
      const lang = l.lang as OtherLang;
      const text = await page(lang, l.title);
      if (text === null) continue;
      const part = q.row ? recordRow(text, q.row.opponent, q.row.year) : opening(text);
      if (part === null) continue;
      const vote = (says: string | null, agrees: boolean) => out.push({ lang, title: l.title, url: otherUrl(lang, l.title), says, agrees, from: q.row ? "record" : "opening" });
      if (q.kind === "method") { const m = methodInText(lang, part); if (m) vote(m, m === q.says); }
      else if (q.kind === "titles") { const got = bodiesOf(part); if (got.length) { const want = bodiesOf(String(q.says)); vote(got.join(", "), want.length > 0 && want.every((b) => got.includes(b))); } }
      else if (q.kind === "referee") { const who = refereeIn(lang, part, String(q.says), typeof q.held === "string" ? q.held : null); if (who) vote(who === "says" ? String(q.says) : String(q.held), who === "says"); }
      else if (q.kind === "rtd") { const n = rtdRoundIn(lang, part, !!q.row); if (n !== null) vote(String(n), n === q.says); }
      else if (cardIn(part, q.says as string[])) vote((q.says as string[]).join(", "), true);
      else if (Array.isArray(q.held) && q.held.length && cardIn(part, q.held)) vote(q.held.join(", "), false); // it gives the held card
    }
    if (out.length) run.answered++;
    votes.push(out.length ? out : undefined);
  }
  run.waiting = waiting.size;
  return { votes, run };
}

/**
 * Round 264 (the owner's option 2): how many other Wikipedias give what the site holds, when none gives what the English article says: two or more, and the
 * row is marked "the other Wikipedias side with the site" (sorted last, left out of the ticks that pick rows for you). 0 otherwise.
 */
export function heldBacked(votes: OtherVote[] | undefined, held: string): number {
  if (!votes?.length || votes.some((v) => v.agrees) || splitVotes(votes)) return 0; // round 267 (option 4): not when they are split
  const n = votes.filter((v) => v.says !== null && fold(v.says) === fold(held)).length;
  return n >= 2 ? n : 0;
}

/**
 * Round 265 (the owner's options 2 and 3): a queue proposal's corroboration: "single unofficial source", or "another Wikipedia agrees" with the pages that
 * give the same (`others`, each {lang, url, agrees}); a page giving something else is listed too, so the approver sees it.
 */
export function alsoIn(v: OtherVote[] | undefined): { corroboration: string; others?: { lang: string; url: string; agrees: boolean; says: string | null }[] } {
  if (!v?.length) return { corroboration: "single unofficial source" };
  return { corroboration: v.some((x) => x.agrees) ? "another Wikipedia agrees" : "single unofficial source", others: v.map((x) => ({ lang: x.lang, url: x.url, agrees: x.agrees, says: x.says })) };
}

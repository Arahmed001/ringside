import fs from "node:fs";
import path from "node:path";
import { call, fetchPage, type FetchOptions } from "./importers/wikipedia-champions";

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

export interface OtherVote { lang: OtherLang; title: string; url: string; /** the method or card the page gives, when it gives one */ says: string | null; agrees: boolean }

const otherDir = (cacheDir: string) => path.join(cacheDir, "_other"); // a folder: the readers of the English cache skip it
const linksFile = (cacheDir: string) => path.join(otherDir(cacheDir), "_langlinks.json");
const apiOf = (lang: OtherLang) => (process.env.WIKIPEDIA_API_URL ? process.env.WIKIPEDIA_API_URL : `https://${lang}.wikipedia.org/w/api.php`); // tests serve a local copy
export const otherUrl = (lang: OtherLang, title: string) => `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;

type Links = Record<string, { lang: string; title: string }[]>;
function readLinks(cacheDir: string): Links { try { return JSON.parse(fs.readFileSync(linksFile(cacheDir), "utf8")) as Links; } catch { return {}; } }
function writeLinks(cacheDir: string, l: Links) {
  fs.mkdirSync(otherDir(cacheDir), { recursive: true });
  const f = linksFile(cacheDir), tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(l)); fs.renameSync(tmp, f);
}

/**
 * The other-language titles of these English articles (only OTHER_LANGS), ten a request with continuation; remembered in the cache (an article with none is
 * remembered as none). `fetchNew` false reads the cache only.
 */
export async function langLinks(titles: string[], o: FetchOptions & { cacheDir: string; fetchNew?: boolean }): Promise<Links> {
  const known = readLinks(o.cacheDir);
  const want = [...new Set(titles.map((t) => t.replace(/_/g, " ")))].filter((t) => !(t in known));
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
      writeLinks(o.cacheDir, known);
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
  const text = opening(wikitext);
  const tko = new RegExp(TKO[lang].source, "i").test(text);
  const ko = KO[lang].test(text.replace(TKO[lang], " "));
  const dq = DQ[lang].test(text);
  const found = [ko && "KO", tko && "TKO", dq && "DQ"].filter(Boolean) as ("KO" | "TKO" | "DQ")[];
  return found.length === 1 ? found[0] : null;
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

export interface OtherQuestion { article: string; kind: "method" | "card"; /** the method the English article gives, or its scores */ says: string | string[]; /** for a card, the held scores */ held?: string[] }

/**
 * The other-language votes for each question, by English article. Pages already in the cache are always read; with `fetchNew`, the language links and up to
 * `max` new pages are asked for (one a second). `pages` counts the pages fetched this time.
 */
export async function otherVotes(qs: OtherQuestion[], o: { cacheDir: string; fetchNew: boolean; max?: number; gapMs?: number; log?: (m: string) => void } & Pick<FetchOptions, "fetchImpl" | "sleep">): Promise<{ votes: Map<string, OtherVote[]>; pages: number; linked: number }> {
  const fightQs = qs.filter((q) => /_vs\.?_|\svs\.?\s/i.test(q.article));
  const links = await langLinks(fightQs.map((q) => q.article), { cacheDir: o.cacheDir, fetchNew: o.fetchNew, gapMs: o.gapMs ?? 1000, fetchImpl: o.fetchImpl, sleep: o.sleep });
  const votes = new Map<string, OtherVote[]>();
  let pages = 0, linked = 0;
  const max = o.max ?? OTHER_MAX;
  for (const q of fightQs) {
    const ls = links[q.article.replace(/_/g, " ")] ?? [];
    if (ls.length) linked++;
    const out: OtherVote[] = [];
    for (const l of ls) {
      const lang = l.lang as OtherLang, dir = path.join(otherDir(o.cacheDir), lang);
      const file = path.join(dir, `${l.title.replace(/ /g, "_").replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
      const cached = fs.existsSync(file);
      if (!cached && (!o.fetchNew || pages >= max)) continue;
      let text: string;
      try { text = (await fetchPage(l.title.replace(/ /g, "_"), { cacheDir: dir, api: apiOf(lang), gapMs: cached ? 0 : o.gapMs ?? 1000, fetchImpl: o.fetchImpl, sleep: o.sleep })).wikitext; if (!cached) pages++; }
      catch (e) { o.log?.(`  ${lang}: ${l.title}: ${(e as Error).message}`); continue; }
      if (q.kind === "method") { const m = methodIn(lang, text); if (m) out.push({ lang, title: l.title, url: otherUrl(lang, l.title), says: m, agrees: m === q.says }); }
      else if (cardIn(text, q.says as string[])) out.push({ lang, title: l.title, url: otherUrl(lang, l.title), says: (q.says as string[]).join(", "), agrees: true });
      else if (q.held?.length && cardIn(text, q.held)) out.push({ lang, title: l.title, url: otherUrl(lang, l.title), says: q.held.join(", "), agrees: false }); // it gives the held card
    }
    if (out.length) votes.set(q.article, out);
  }
  return { votes, pages, linked };
}

import { mergedInto } from "../boxer-id";
import type { DatabaseSync } from "node:sqlite";
import { sparql, type Binding } from "../importers/wikidata";
import { slugify } from "../slug";
import { canonicalCountry } from "../format";
import { DIVISIONS, normalizeDivision } from "../divisions";
import { careerSubject, fetchPage, type FetchOptions } from "../importers/wikipedia-champions";
import { sameName } from "./fights";
import { editDistance } from "./fixtures";
import { isoDate, parseRecordTable, recordRowsOf } from "./results";
import { wikidataDeaths } from "../fighter-merge";
import type { ApplyOutcome, Change, WatchContext, WatchResult, WatchSource } from "./types";

/**
 * Round 235 (the owner's option 5, 2026-12-22): boxers we do not hold, proposed from the Wikidata staging table (`npm run wikidata:import`), only the notable:
 * an International Boxing Hall of Fame inductee (P4474), or a world champion on the four bodies' Wikipedia lists (title_reigns with no boxer of ours).
 * Until now no source ever made a boxer (§347). Each is a pending proposal an administrator approves; an approved one becomes a fighter with no fights
 * (external id "wikidata:Q…"), linked to Wikidata and to its English Wikipedia article, so the wikipedia:history reader can then propose its fights against
 * boxers we hold (Leonard v Hagler, once both are approved). Refused: someone of the same name we already hold born within a year (likely the same person under
 * the vendor's record, left to a merge decision), and anyone whose sex Wikidata does not give as male or female.
 */
export const NEW_BOXERS_SOURCE_ID = "wikidata:boxers";
export const WIKIDATA_BOXER_PREFIX = "wikidata:";

interface Staged { qid: string; name: string; birth_date: string | null; birth_year: number | null; country: string | null; height_cm: number | null; weight_kg?: number | null; ibhof_id: string | null; enwiki: string | null; nickname: string | null; death_date: string | null }

/**
 * Round 236: whether a held boxer of the same name may be this candidate. Both birth years known: within a year. Ours unknown: only if every fight we hold for
 * them falls when the candidate was 16 to 50 (the Muhammad Ali we hold fights in 2026; Ali was born in 1942). No fights, or the candidate's year unknown: yes, to
 * be safe (a merge is easier to judge than a double).
 */
export function maySamePerson(h: { y: number | null; first: string | null; last: string | null }, born: number | null): boolean {
  if (born === null) return true;
  if (h.y !== null) return Math.abs(h.y - born) <= 1;
  if (!h.first || !h.last) return true;
  const a = Number(h.first.slice(0, 4)) - born, b = Number(h.last.slice(0, 4)) - born;
  return a >= 16 && b <= 50;
}

const nameWords = (n: string) => n.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z ]/g, " ").trim().split(/\s+/).filter(Boolean);
/**
 * Round 354: the same name but for a letter or two: "Yulihan Luna" and the supplier's Yuliahn Luna, "Sumire Yamanaka" and Sumira Yamanaka, whom round 353
 * made twice. As many words, one of them at least the same (in any order), and the other two letters apart at most, five letters or longer.
 */
export function nearName(a: string, b: string): boolean {
  const x = nameWords(a), y = nameWords(b);
  if (x.length < 2 || x.length !== y.length) return false;
  const left = [...y], odd: string[] = [];
  for (const w of x) { const i = left.indexOf(w); if (i >= 0) left.splice(i, 1); else odd.push(w); }
  return odd.length === 1 && left.length === 1 && Math.min(odd[0].length, left[0].length) >= 5 && editDistance(odd[0], left[0]) <= 2;
}
/** Round 354: whether a held fighter with a near name may be this person: the same sex, the same birth year, and no other country when both are known. */
export const nearTwin = (h: { y: number | null; sex: string | null; country: string | null }, s: { born: number | null; sex: string | null; country: string | null }): boolean =>
  !!h.y && h.y === s.born && !!h.sex && h.sex === s.sex && (!h.country || !s.country || canonicalCountry(h.country) === canonicalCountry(s.country));

export type Role = "trainer" | "referee" | "promoter" | "manager" | "writer" | "official";
/** Round 237: the roles outside the ring that Wikidata's occupations (P106) name, in a fixed order; "boxer" and others give none. */
export function rolesFromOccupations(labels: string[]): Role[] {
  const has = (re: RegExp) => labels.some((l) => re.test(l));
  const out: Role[] = [];
  if (has(/trainer|coach|cornerman|cutman/i)) out.push("trainer");
  if (has(/referee|boxing judge/i)) out.push("referee");
  if (has(/promoter/i)) out.push("promoter");
  if (has(/manager/i)) out.push("manager");
  if (has(/journalist|writer|historian|editor|commentator|broadcaster/i)) out.push("writer");
  if (has(/executive|sports official|sports administrator|businessperson/i)) out.push("official");
  return out;
}

/** Round 237: each candidate's occupations from Wikidata (English labels), 200 to a query. */
export async function occupations(qids: string[], fetchRows: (q: string) => Promise<Binding[]> = sparql): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (let i = 0; i < qids.length; i += 200) {
    const part = qids.slice(i, i + 200);
    for (const r of await fetchRows(`SELECT ?b ?oLabel WHERE { VALUES ?b { ${part.map((q) => `wd:${q}`).join(" ")} } ?b wdt:P106 ?o . SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } }`)) {
      const q = r.b?.value.split("/").pop(), l = r.oLabel?.value;
      if (q && l) (out.get(q) ?? out.set(q, []).get(q)!).push(l);
    }
  }
  return out;
}

/** Each candidate's sex from Wikidata (P21), 200 to a query. */
async function sexes(qids: string[], fetchRows: (q: string) => Promise<Binding[]>): Promise<Map<string, "male" | "female">> {
  const seen = new Map<string, Set<"male" | "female">>();
  for (let i = 0; i < qids.length; i += 200) {
    const part = qids.slice(i, i + 200);
    for (const r of await fetchRows(`SELECT ?b ?s WHERE { VALUES ?b { ${part.map((q) => `wd:${q}`).join(" ")} } ?b wdt:P21 ?s }`)) {
      const q = r.b?.value.split("/").pop(), s = r.s?.value.split("/").pop();
      const sx = s === "Q6581097" ? "male" : s === "Q6581072" ? "female" : null;
      if (q && sx) (seen.get(q) ?? seen.set(q, new Set()).get(q)!).add(sx);
    }
  }
  // two different answers: neither
  return new Map([...seen].filter(([, v]) => v.size === 1).map(([q, v]) => [q, [...v][0]]));
}

/**
 * The country a candidate boxes for: Wikidata's "country for sport" (P1532) when it gives exactly one, else the citizenship (P27) when there is exactly one,
 * else none; and none when the citizenships do not include the country for sport. The staging table keeps one citizenship of several (Roberto Durán came out
 * as Argentina). Never the birthplace.
 */
async function countries(qids: string[], fetchRows: (q: string) => Promise<Binding[]>): Promise<Map<string, string | null>> {
  const sport = new Map<string, Set<string>>(), ctz = new Map<string, Set<string>>();
  for (let i = 0; i < qids.length; i += 200) {
    const part = qids.slice(i, i + 200);
    const rows = await fetchRows(`SELECT ?b ?p ?cLabel WHERE { VALUES ?b { ${part.map((q) => `wd:${q}`).join(" ")} } VALUES ?p { wdt:P1532 wdt:P27 } ?b ?p ?c . SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } }`);
    for (const r of rows) {
      const q = r.b?.value.split("/").pop(), prop = r.p?.value.split("/").pop(), c = r.cLabel?.value;
      if (!q || !c || /^Q\d+$/.test(c)) continue;
      const m = prop === "P1532" ? sport : ctz;
      (m.get(q) ?? m.set(q, new Set()).get(q)!).add(c);
    }
  }
  const out = new Map<string, string | null>();
  // round 235: the two must not disagree (Durán: country for sport "United States", citizenship "Argentina", neither his Panama): then none, the reviewer's to give
  const tidy = (x: string) => canonicalCountry(x === "United Kingdom of Great Britain and Ireland" ? "United Kingdom" : x);
  for (const q of qids) {
    const s = [...(sport.get(q) ?? [])].map(tidy), c = [...(ctz.get(q) ?? [])].map(tidy);
    const pick = s.length === 1 ? s[0] : !s.length && c.length === 1 ? c[0] : null;
    out.set(q, pick && (!c.length || c.includes(pick)) ? pick : null);
  }
  return out;
}

/** Each candidate's English aliases on Wikidata ("Marvin Hagler" for Marvelous Marvin Hagler), so the other fighters' articles find them; only name-like ones. */
async function aliasesOf(qids: string[], fetchRows: (q: string) => Promise<Binding[]>): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (let i = 0; i < qids.length; i += 200) {
    const part = qids.slice(i, i + 200);
    for (const r of await fetchRows(`SELECT ?b ?a WHERE { VALUES ?b { ${part.map((q) => `wd:${q}`).join(" ")} } ?b skos:altLabel ?a . FILTER(LANG(?a) = "en") }`)) {
      const q = r.b?.value.split("/").pop(), a = r.a?.value?.trim();
      if (q && a && a.length <= 40 && /^[\p{L}][\p{L}'’.\- ]+$/u.test(a) && a.split(/\s+/).length >= 2) (out.get(q) ?? out.set(q, []).get(q)!).push(a);
    }
  }
  return out;
}

const kgDivision = (kg: number) => (DIVISIONS.find((d) => d.kg !== null && kg <= d.kg + 0.05) ?? DIVISIONS[DIVISIONS.length - 1]).name;

/**
 * Round 236: a division from a Wikipedia article. The infobox's weight field (weight, weights, weight class, weight_class), which may run over several
 * lines ({{plainlist| * [[Lightweight]] * [[Welterweight]] }}): the last division it names (the list goes lightest first, so the last is where the career
 * ended, as the reign and fight rules take the latest), else a weight in kg or lb in it. Only for a boxer's infobox: the article's categories ("World
 * heavyweight boxing champions"), else the first division in its opening paragraph. A trainer's or referee's article (no boxer infobox) gives none: "trained
 * heavyweight champion Mike Tyson" is not a division.
 */
export function divisionFromArticle(w: string): { division: string; from: string } | null {
  const field = w.match(/^\s*\|\s*weight(?:\(s\)|s)?(?:[\s_]*class(?:es)?)?\s*=([\s\S]*?)(?=^\s*\||^\s*\}\}\s*$)/im)?.[1] ?? "";
  const named = (text: string) => [...text.matchAll(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]|((?:(?:light|super|junior)[- ])?(?:cruiser|feather|bantam|fly|welter|middle|heavy|minimum|straw|atom|light)weight)/gi)]
    .map((m) => normalizeDivision((m[1] ?? m[2] ?? "").trim())).filter((d): d is string => !!d);
  const fromField = named(field);
  if (fromField.length) return { division: fromField[fromField.length - 1]!, from: "Wikipedia infobox" };
  const kg = field.match(/(\d{2,3}(?:\.\d+)?)\s*(?:kg|kilo)/i)?.[1], lb = field.match(/(\d{2,3}(?:\.\d+)?)\s*(?:lb|pound)/i)?.[1];
  const weight = kg ? Number(kg) : lb ? Number(lb) * 0.45359237 : null;
  if (weight && weight > 40 && weight < 200) return { division: kgDivision(weight), from: `Wikipedia infobox (${Math.round(weight * 10) / 10} kg)` };
  if (!/\{\{\s*Infobox[ _](?:boxer|martial artist)/i.test(w)) return null;
  const cats = [...w.matchAll(/\[\[Category:([^\]|]+)/gi)].map((m) => m[1]!).filter((c) => /boxers|boxing champions/i.test(c));
  for (const c of cats) { const d = named(c)[0]; if (d) return { division: d, from: `Wikipedia category (${c})` }; }
  const lead = w.replace(/\{\{[\s\S]*?\}\}/g, "").split(/^==/m)[0]!.replace(/<ref[\s\S]*?(?:\/>|<\/ref>)/g, "");
  const first = named(lead)[0];
  return first ? { division: first, from: "Wikipedia article's opening" } : null;
}

/**
 * Round 236: a fighter's division, which every page of the site needs (the vendor's fighters always have one; the first 1,171 added from Wikidata had none, and
 * their pages failed). In order: the division of their latest world-title reign on the bodies' lists; their latest fight we hold; their weight on Wikidata
 * (the lightest division whose limit it is within); the first division named in the "weight" line of their Wikipedia article's infobox. Else none.
 */
export async function divisionForNew(db: DatabaseSync, x: { qid: string; name?: string | null; boxerId?: number | null; weightKg?: number | null; enwiki?: string | null }, fetch?: FetchOptions): Promise<{ division: string; from: string } | null> {
  const has = (t: string) => !!db.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  if (has("title_reigns")) {
    // round 237: with the reigns the lists linked through an article about this fighter's career ("Boxing career of Muhammad Ali")
    const hasTitle = (db.prepare("PRAGMA table_info(title_reigns)").all() as { name: string }[]).some((c) => c.name === "wiki_title");
    const career = hasTitle && x.name ? (db.prepare("SELECT division, start_date, wiki_title t FROM title_reigns WHERE wiki_title LIKE '%career of %'").all() as { division: string; start_date: string | null; t: string }[])
      .filter((r) => (careerSubject(r.t) ?? "").toLowerCase() === x.name!.toLowerCase()) : [];
    const own = db.prepare("SELECT division, start_date FROM title_reigns WHERE wikidata_id = ?").all(x.qid) as { division: string; start_date: string | null }[];
    for (const r of [...own, ...career].sort((a, b) => (b.start_date ?? "").localeCompare(a.start_date ?? ""))) {
      const d = normalizeDivision(r.division ?? ""); if (d) return { division: d, from: "latest world-title reign" };
    }
  }
  if (x.boxerId) {
    const b = db.prepare("SELECT b.weight_class wc FROM bouts b JOIN events e ON e.id = b.event_id WHERE (b.red_id = ? OR b.blue_id = ?) AND b.weight_class IS NOT NULL ORDER BY e.date DESC LIMIT 1").get(x.boxerId, x.boxerId) as { wc: string } | undefined;
    const d = b && normalizeDivision(b.wc); if (d) return { division: d, from: "latest fight held" };
  }
  // round 237: a division the infobox names comes before Wikidata's one weight, which is often an amateur or early one (Muhammad Ali's 1960 Olympic light
  // heavyweight); the rest of the article (a weight in its infobox, its categories, its opening) comes after it
  let article: { division: string; from: string } | null = null;
  if (x.enwiki && fetch) {
    try { article = divisionFromArticle((await fetchPage(x.enwiki.replace(/ /g, "_"), fetch)).wikitext); } catch { /* no article or no answer: none */ }
    if (article?.from === "Wikipedia infobox") return article;
  }
  if (x.weightKg && x.weightKg > 40 && x.weightKg < 200) return { division: kgDivision(x.weightKg), from: `weight on Wikidata (${x.weightKg} kg)` };
  return article;
}

/** Why the staging table's boxer is notable: the Hall of Fame, the world titles on the bodies' lists, or both. */
function whyNotable(db: DatabaseSync, s: Staged, foughtBy?: Map<string, string[]>): string[] {
  const why: string[] = [];
  const fought = s.enwiki ? foughtBy?.get(s.enwiki) : undefined;
  if (fought?.length) why.push(`fought ${fought.join(", ")} (their Wikipedia record)`);
  if (s.ibhof_id) why.push("International Boxing Hall of Fame");
  const reigns = db.prepare("SELECT DISTINCT r.org, r.division FROM title_reigns r LEFT JOIN boxers b ON b.id = r.boxer_id WHERE r.wikidata_id = ? AND (r.boxer_id IS NULL OR b.wikidata_id IS NULL) ORDER BY r.org, r.division").all(s.qid) as { org: string; division: string }[];
  if (reigns.length) why.push(`world champion: ${reigns.map((r) => `${r.org} ${r.division}`).join(", ")}`);
  return why;
}

/**
 * Round 244 (the owner's option 3, 2026-12-22): the opponents a held fighter's Wikipedia record links to, by article title, with whose record names them.
 * Only rows whose opponent cell links an article; the staging table then says whether that article is a boxer's (its Wikidata item), so a link to a
 * place or a disambiguation page proposes nothing.
 */
export async function opponentsInRecords(db: DatabaseSync, legends: { name: string; title: string; id?: number }[], fetch?: FetchOptions, pace?: () => Promise<void>): Promise<{ foughtBy: Map<string, string[]>; unread: string[]; fights: Map<string, FoughtOn[]> }> {
  const foughtBy = new Map<string, string[]>(), unread: string[] = [], fights = new Map<string, FoughtOn[]>();
  for (const l of legends) {
    await pace?.(); // round 246
    let rows: ReturnType<typeof parseRecordTable> = [];
    try { rows = recordRowsOf(l.title, (await fetchPage(l.title.replace(/ /g, "_"), fetch ?? {})).wikitext); } catch { unread.push(l.name); continue; }
    for (const r of rows) if (r.opponentLink) {
      const a = foughtBy.get(r.opponentLink) ?? foughtBy.set(r.opponentLink, []).get(r.opponentLink)!; if (!a.includes(l.name)) a.push(l.name);
      (fights.get(r.opponentLink) ?? fights.set(r.opponentLink, []).get(r.opponentLink)!).push({ legend: l.name, legendId: l.id, date: isoDate(r.date) });
    }
  }
  return { foughtBy, unread, fights };
}

/** Round 245: one fight of a legend's record against an opponent we do not hold: whose record, and when. */
export interface FoughtOn { legend: string; legendId?: number; date: string | null }

/**
 * Round 245 (the owner's option 1, 2026-12-23): the division an opponent fought in, for one we know no other way (Tunney Hunsaker, Jim Robinson: no reign, no
 * Wikidata weight, no infobox division). Taken from the legend's side of the latest of their fights: the legend's own held fight nearest that date (within
 * three years) that has a division, else the legend's division. A fight is between two men of one division, so the opponent's is that division at that time.
 */
export function divisionFromOpponent(db: DatabaseSync, fights: FoughtOn[]): { division: string; from: string } | null {
  for (const f of [...fights].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))) {
    if (!f.legendId) continue;
    const when = f.date ? `, ${f.date.slice(0, 4)}` : "";
    if (f.date) {
      const near = db.prepare(`SELECT b.weight_class wc FROM bouts b JOIN events e ON e.id = b.event_id WHERE (b.red_id = ? OR b.blue_id = ?) AND b.weight_class IS NOT NULL AND b.weight_class <> ''
        AND ABS(julianday(e.date) - julianday(?)) <= 1096 ORDER BY ABS(julianday(e.date) - julianday(?)) LIMIT 1`).get(f.legendId, f.legendId, f.date, f.date) as { wc: string } | undefined;
      const d = near && normalizeDivision(near.wc);
      if (d) return { division: d, from: `their fight with ${f.legend}${when} (${f.legend}'s fights then were at ${d})` };
    }
    const own = db.prepare("SELECT weight_class wc FROM boxers WHERE id = ?").get(f.legendId) as { wc: string | null } | undefined;
    const d = own?.wc && normalizeDivision(own.wc);
    if (d) return { division: d, from: `their fight with ${f.legend}${when} (${f.legend}'s division)` };
  }
  return null;
}

export async function newBoxerChanges(db: DatabaseSync, opts: { limit?: number; fetchRows?: (q: string) => Promise<Binding[]>; fetch?: FetchOptions; foughtBy?: Map<string, string[]>; fights?: Map<string, FoughtOn[]> } = {}): Promise<WatchResult> {
  const res: WatchResult = { changes: [], scope: [], refused: [], compared: 0 };
  const hasReigns = !!db.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'title_reigns'").get();
  // round 244: with --boxer/--hall-of-fame, only the opponents named in those fighters' records (any staged boxer with that article, notable or not by the rule above)
  const titles = opts.foughtBy ? JSON.stringify([...opts.foughtBy.keys()]) : null;
  const staged = db.prepare(`SELECT qid, name, birth_date, birth_year, country, height_cm, weight_kg, ibhof_id, enwiki, nickname, death_date FROM wikidata_boxers w
    WHERE matched_boxer_id IS NULL AND name IS NOT NULL AND qid NOT IN (SELECT wikidata_id FROM boxers WHERE wikidata_id IS NOT NULL)
      AND ${titles ? "enwiki IN (SELECT value FROM json_each(?))" : `(ibhof_id IS NOT NULL ${hasReigns ? "OR qid IN (SELECT r.wikidata_id FROM title_reigns r LEFT JOIN boxers b ON b.id = r.boxer_id WHERE r.wikidata_id IS NOT NULL AND (r.boxer_id IS NULL OR b.wikidata_id IS NULL))" : ""})`}
    ORDER BY (ibhof_id IS NOT NULL) DESC, birth_year, qid LIMIT ?`).all(...(titles ? [titles] : []), opts.limit ?? -1) as unknown as Staged[];
  res.compared = staged.length;
  // round 236: with each held boxer's first and last fight, so a namesake with no birth year is judged by when they fought
  const held = db.prepare(`SELECT b.name, b.aliases, b.birth_year y, b.external_id ext, b.wikidata_id wq, b.sex, b.country, MIN(e.date) first, MAX(e.date) last FROM boxers b
    LEFT JOIN bouts x ON x.red_id = b.id OR x.blue_id = b.id LEFT JOIN events e ON e.id = x.event_id GROUP BY b.id`).all() as { name: string; aliases: string | null; y: number | null; ext: string; wq: string | null; sex: string | null; country: string | null; first: string | null; last: string | null }[];
  const byLast = new Map<string, typeof held>();
  const last = (n: string) => n.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z ]/g, " ").trim().split(/\s+/).at(-1) ?? "";
  for (const h of held) for (const n of [h.name, ...(h.aliases ? (JSON.parse(h.aliases) as string[]) : [])]) (byLast.get(last(n)) ?? byLast.set(last(n), []).get(last(n))!).push(h);
  const sex = await sexes(staged.map((s) => s.qid), opts.fetchRows ?? sparql);
  const country = await countries(staged.map((s) => s.qid), opts.fetchRows ?? sparql);
  const alias = await aliasesOf(staged.map((s) => s.qid), opts.fetchRows ?? sparql);
  const occ = await occupations(staged.map((s) => s.qid), opts.fetchRows ?? sparql);
  for (const s of staged) {
    const scope = `boxer|${s.qid}`;
    res.scope.push(scope);
    if (mergedInto(db, `${WIKIDATA_BOXER_PREFIX}${s.qid}`)) continue; // round 317: held, under the profile theirs was merged into
    // round 237: an item with no English label takes its Wikipedia title for a name ("Hilmer Kenty"; "Whitey Bimstein"), less a "(boxer)" kind of ending
    if (/^Q\d+$/.test(s.name) && s.enwiki && !careerSubject(s.enwiki)) s.name = s.enwiki.replace(/\s*\([^)]*\)\s*$/, "").trim();
    if (/^Q\d+$/.test(s.name)) { res.refused.push({ scope: s.name, reason: "no name: no English label on Wikidata and no English Wikipedia article" }); continue; }
    if (careerSubject(s.name)) { res.refused.push({ scope: s.name, reason: `an article about ${careerSubject(s.name)}'s career, not a person: the lists' reigns linked to it are given to the person (their own Wikidata item)` }); continue; }
    // round 353: a fighter of ours the lists' rows of this person are linked to (they won a fight on the day a reign began), with no Wikidata person yet: the same one, whatever year we hold
    const byReign = hasReigns ? db.prepare("SELECT DISTINCT b.name, b.birth_year y, b.external_id ext FROM title_reigns r JOIN boxers b ON b.id = r.boxer_id WHERE r.wikidata_id = ? AND b.wikidata_id IS NULL").all(s.qid) as { name: string; y: number | null; ext: string }[] : [];
    // round 353: the names the English article and the bodies' lists use count too (Wikidata's "Sara Hagnighat-Joo" is the lists' Sara Bailey, whom we hold)
    const article = s.enwiki && !careerSubject(s.enwiki) ? s.enwiki.replace(/\s*\([^)]*\)\s*$/, "").trim() : null;
    const listed = hasReigns ? (db.prepare("SELECT DISTINCT name n FROM title_reigns WHERE wikidata_id = ? ORDER BY start_date DESC").all(s.qid) as { n: string }[]).map((r) => r.n) : [];
    const known = [...new Set([s.name, ...(article ? [article] : []), ...listed])];
    const twins = [...new Set(known.flatMap((k) => byLast.get(last(k)) ?? []))].filter((h) => [h.name, ...(h.aliases ? (JSON.parse(h.aliases) as string[]) : [])].some((n) => known.some((k) => sameName(n, k))) && maySamePerson(h, s.birth_year));
    const twin = twins[0];
    // round 237: the one namesake we hold, unlinked, born within a year of the Wikidata person: proposed as a link (our fighter is this Hall of Famer or
    // champion), which brings the item's facts, reigns and photo to the profile we have, not a second profile. A weaker match stays refused, for a merge by hand.
    const sure = byReign.length === 1 ? byReign[0] : null;
    const same = sure ?? (twin && twins.length === 1 && !twin.wq && twin.y && s.birth_year && Math.abs(twin.y - s.birth_year) <= 1 ? twin : null);
    if (same) {
      const why = whyNotable(db, s, opts.foughtBy);
      const apply = { qid: s.qid, ext: same.ext, name: s.name, birthDate: s.birth_date, birthYear: s.birth_year, wikipediaTitle: s.enwiki, deathDate: s.death_date };
      res.changes.push({
        kind: "boxer_linked", targetKey: `link|${same.ext}|${s.qid}`,
        label: `${same.name} (born ${same.y ?? "?"}) is ${s.name} (born ${s.birth_year ?? "?"}) on Wikidata: ${why.join("; ")} (${s.qid}); link them`,
        old: { wikidata: null }, new: { wikidata: s.qid, name: s.name, born: s.birth_date ?? s.birth_year },
        evidence: { url: `https://www.wikidata.org/wiki/${s.qid}`, wikidata: s.qid, why, corroboration: sure ? "won a fight on the day one of this champion's listed reigns began" : "the same name, born within a year, the only namesake we hold", ...(s.enwiki ? { page: s.enwiki.replace(/ /g, "_") } : {}), held: same.name, apply },
      });
      continue;
    }
    if (twin) { res.refused.push({ scope: s.name, reason: `we already hold ${twin.name}${twin.y ? ` (born ${twin.y})` : ""}: probably the same person, not linked to Wikidata; a merge or a link is the way, not a new fighter` }); continue; }
    const sx = sex.get(s.qid);
    if (!sx) { res.refused.push({ scope: s.name, reason: "Wikidata does not give the sex as male or female" }); continue; }
    // round 354: a fighter we hold, with no Wikidata person, whose name is a letter or two off and everything else the same: proposed as a link, for the administrator to judge
    const near = held.filter((h) => !h.wq && nearTwin(h, { born: s.birth_year, sex: sx, country: country.get(s.qid) ?? null })
      && [h.name, ...(h.aliases ? (JSON.parse(h.aliases) as string[]) : [])].some((n) => known.some((k) => nearName(n, k))));
    if (near.length === 1) {
      const why = whyNotable(db, s, opts.foughtBy), h = near[0];
      res.changes.push({
        kind: "boxer_linked", targetKey: `link|${h.ext}|${s.qid}`,
        label: `${h.name} (born ${h.y}) is ${s.name} (born ${s.birth_year}) on Wikidata, spelled another way: ${why.join("; ")} (${s.qid}); link them`,
        old: { wikidata: null }, new: { wikidata: s.qid, name: s.name, born: s.birth_date ?? s.birth_year },
        evidence: { url: `https://www.wikidata.org/wiki/${s.qid}`, wikidata: s.qid, why, corroboration: "a name a letter or two off, the same birth year, sex and country", ...(s.enwiki ? { page: s.enwiki.replace(/ /g, "_") } : {}),
          apply: { qid: s.qid, ext: h.ext, name: s.name, birthDate: s.birth_date, birthYear: s.birth_year, wikipediaTitle: s.enwiki, deathDate: s.death_date } },
      });
      continue;
    }
    if (near.length > 1) { res.refused.push({ scope: s.name, reason: `we hold ${near.map((h) => h.name).join(" and ")}, born the same year, a letter or two off: which one is not clear` }); continue; }
    const div = await divisionForNew(db, { qid: s.qid, name: s.name, weightKg: s.weight_kg ?? null, enwiki: s.enwiki }, opts.fetch)
      ?? (s.enwiki && opts.fights?.get(s.enwiki)?.length ? divisionFromOpponent(db, opts.fights.get(s.enwiki)!) : null); // round 245
    if (!div) { res.refused.push({ scope: s.name, reason: "no division known (no title reign on the bodies' lists, no weight on Wikidata, none in the article's infobox, none from a held fighter they fought)" }); continue; }
    const why = whyNotable(db, s, opts.foughtBy);
    // a champion goes by the name the article has, or else the lists ("Ann Saccurato", not "Ann Marie Saccurato"); the others are kept for the search
    const name = listed.length ? article ?? listed[0] : s.name;
    const fields = { name, sex: sx, birthDate: s.birth_date, birthYear: s.birth_year, country: country.get(s.qid) ?? null, heightCm: s.height_cm, nickname: s.nickname, wikipediaTitle: s.enwiki, deathDate: s.death_date, ibhofId: s.ibhof_id, weightClass: div.division, divisionFrom: div.from, roles: rolesFromOccupations(occ.get(s.qid) ?? []),
      aliases: [...new Set([...known, ...(alias.get(s.qid) ?? [])])].filter((x) => x !== name).slice(0, 8) };
    const change: Change = {
      kind: "boxer_added",
      targetKey: scope,
      label: `${name}${s.birth_year ? ` (born ${s.birth_year}${fields.country ? `, ${fields.country}` : ""})` : ""}: ${why.join("; ")} (Wikidata ${s.qid}; not in the vendor's data)`,
      old: null,
      new: fields,
      evidence: {
        url: `https://www.wikidata.org/wiki/${s.qid}`, wikidata: s.qid, why,
        // the opponents group only for a fighter whom nothing else makes notable (a Hall of Famer or a champion stays with the Hall of Famers and champions)
        corroboration: s.enwiki && opts.foughtBy?.get(s.enwiki)?.length && !whyNotable(db, s).length ? "Wikidata item; named as an opponent in a held fighter's Wikipedia record" : "Wikidata item (the Hall of Fame id or the bodies' champions lists name it)",
        ...(s.enwiki && opts.foughtBy?.get(s.enwiki)?.length ? { foughtBy: opts.foughtBy.get(s.enwiki) } : {}),
        ...(s.enwiki ? { page: s.enwiki.replace(/ /g, "_") } : {}),
        apply: { qid: s.qid, ...fields },
      },
    };
    res.changes.push(change);
  }
  return res;
}

export const newBoxersSource: WatchSource = {
  id: NEW_BOXERS_SOURCE_ID,
  label: "Wikidata boxers we do not hold: Hall of Famers and world champions (a new fighter is written)",
  kind: "results",
  terms: "Wikidata facts are CC0. Read from the staging table filled by wikidata:import, plus one query of Wikidata's query service per 200 candidates for their sex, with a contact header.",
  enabled: true,
  run: async (ctx: WatchContext) => {
    const fetch = { ...ctx.fetch, log: ctx.log };
    if (!ctx.boxers?.length && !ctx.hallOfFame) return newBoxerChanges(ctx.main, { limit: ctx.limit, fetch });
    // round 244: the opponents in these fighters' records (by address), or in every held Hall of Famer's
    const all = ctx.main.prepare(`SELECT id, slug, name, wikipedia_title title, ${ctx.hallOfFame ? "COALESCE(ibhof_id, '') <> ''" : "0"} hof FROM boxers`).all() as { id: number; slug: string; name: string; title: string | null; hof: number }[];
    const refused: WatchResult["refused"] = [];
    const legends: { name: string; title: string; id: number }[] = [];
    for (const s of ctx.boxers ?? []) {
      const b = all.find((x) => x.slug === s.trim().replace(/^.*\/boxers\//, "").replace(/\/$/, ""));
      if (!b) refused.push({ scope: s, reason: "no fighter at that address" });
      else if (!b.title) refused.push({ scope: s, reason: "no Wikipedia article on record for this fighter" });
      else legends.push({ name: b.name, title: b.title, id: b.id });
    }
    if (ctx.hallOfFame) for (const b of all) if (b.hof && b.title && !legends.some((l) => l.title === b.title)) legends.push({ name: b.name, title: b.title, id: b.id });
    const { foughtBy, unread, fights } = await opponentsInRecords(ctx.main, legends, fetch, ctx.pace);
    for (const u of unread) refused.push({ scope: u, reason: "the Wikipedia article could not be read" });
    const r = await newBoxerChanges(ctx.main, { limit: ctx.limit, fetch, foughtBy, fights });
    r.refused.unshift(...refused);
    return r;
  },
  apply: (main, p) => (p.kind === "boxer_linked" ? applyBoxerLink(main, p) : applyNewBoxer(main, p)),
};

type Apply = { qid: string; name: string; sex: "male" | "female"; birthDate: string | null; birthYear: number | null; country: string | null; heightCm: number | null; nickname: string | null; wikipediaTitle: string | null; ibhofId?: string | null; aliases?: string[]; weightClass?: string | null; deathDate?: string | null; roles?: string[] };

/** Writes an approved fighter, linked to Wikidata (the staging row and any reigns of that item point to it). Refused (`stale`) when a fighter of ours now carries the item. */
/**
 * Round 237: links a fighter we hold to the Wikidata person they are (an approved boxer_linked): the item, and what the profile lacks of its birth date and
 * year, Wikipedia article and death date (never one before a fight we hold); the bodies' reigns of the item; the staging row marked as matched. Stale when
 * the fighter is gone, carries another item, or another fighter carries this one.
 */
export function applyBoxerLink(main: DatabaseSync, p: { kind: string; targetKey: string; old: unknown; new: unknown; evidence: unknown }): ApplyOutcome {
  const a = ((p.evidence ?? {}) as { apply?: { qid: string; ext: string; birthDate?: string | null; birthYear?: number | null; wikipediaTitle?: string | null; deathDate?: string | null } }).apply;
  if (p.kind !== "boxer_linked" || !a || !/^Q\d+$/.test(a.qid ?? "") || !a.ext) return { ok: false, error: "bad_proposal" };
  const b = main.prepare("SELECT id, wikidata_id q FROM boxers WHERE external_id = ?").get(a.ext) as { id: number; q: string | null } | undefined;
  if (!b) return { ok: false, error: "stale" };
  if (b.q === a.qid) return { ok: true, changed: false };
  if (b.q || main.prepare("SELECT 1 x FROM boxers WHERE wikidata_id = ?").get(a.qid)) return { ok: false, error: "stale" };
  const cols = new Set((main.prepare("PRAGMA table_info(boxers)").all() as { name: string }[]).map((c) => c.name));
  const lastFight = (main.prepare("SELECT MAX(e.date) d FROM bouts x JOIN events e ON e.id = x.event_id WHERE x.red_id = ? OR x.blue_id = ?").get(b.id, b.id) as { d: string | null }).d;
  const death = /^\d{4}-\d{2}-\d{2}/.test(a.deathDate ?? "") && (!lastFight || a.deathDate!.slice(0, 10) >= lastFight) ? a.deathDate!.slice(0, 10) : null;
  const title = a.wikipediaTitle && !main.prepare("SELECT 1 x FROM boxers WHERE REPLACE(wikipedia_title, ' ', '_') = REPLACE(?, ' ', '_')").get(a.wikipediaTitle) ? a.wikipediaTitle : null;
  main.prepare(`UPDATE boxers SET wikidata_id = ?, birth_date = COALESCE(birth_date, ?), birth_year = COALESCE(birth_year, ?), wikipedia_title = COALESCE(wikipedia_title, ?)
    ${cols.has("death_date") ? ", death_date = COALESCE(death_date, ?)" : ""} WHERE id = ?`).run(a.qid, a.birthDate ?? null, a.birthYear ?? null, title, ...(cols.has("death_date") ? [death] : []), b.id);
  if (main.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'wikidata_boxers'").get()) main.prepare("UPDATE wikidata_boxers SET matched_boxer_id = ?, match_method = 'review' WHERE qid = ?").run(b.id, a.qid);
  if (main.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'title_reigns'").get()) main.prepare("UPDATE title_reigns SET boxer_id = ? WHERE wikidata_id = ? AND boxer_id IS NULL").run(b.id, a.qid);
  return { ok: true, changed: true };
}

export function applyNewBoxer(main: DatabaseSync, p: { kind: string; targetKey: string; old: unknown; new: unknown; evidence: unknown }): ApplyOutcome {
  const a = ((p.evidence ?? {}) as { apply?: Apply }).apply;
  if (p.kind !== "boxer_added" || !a || !/^Q\d+$/.test(a.qid ?? "") || !a.name || (a.sex !== "male" && a.sex !== "female")) return { ok: false, error: "bad_proposal" };
  const ext = `${WIKIDATA_BOXER_PREFIX}${a.qid}`;
  // a new proposal always carries a division (round 236); the approvals of round 235 had none and are still written on a replay after a reload, and the
  // replay then gives them one (fixNewDivisions); a fighter with none shows "Division not known"
  if (main.prepare("SELECT 1 x FROM boxers WHERE external_id = ?").get(ext)) return { ok: true, changed: false };
  if (mergedInto(main, ext)) return { ok: false, error: "stale" }; // round 317: this person's second profile was merged into the vendor's: not made again
  if (main.prepare("SELECT 1 x FROM boxers WHERE wikidata_id = ?").get(a.qid)) return { ok: false, error: "stale" };
  const taken = (s: string) => !!main.prepare("SELECT 1 x FROM boxers WHERE slug = ?").get(s);
  const base = slugify(a.name) || "boxer";
  let slug = base, n = 2;
  while (taken(slug)) slug = `${base}-${n++}`;
  const cols = new Set((main.prepare("PRAGMA table_info(boxers)").all() as { name: string }[]).map((c) => c.name));
  const hasIbhof = cols.has("ibhof_id"), hasDeath = cols.has("death_date");
  const title = a.wikipediaTitle && !main.prepare("SELECT 1 x FROM boxers WHERE REPLACE(wikipedia_title, ' ', '_') = REPLACE(?, ' ', '_')").get(a.wikipediaTitle) ? a.wikipediaTitle : null;
  const id = Number(main.prepare(`INSERT INTO boxers (external_id, slug, name, nickname, country, birth_year, height_cm, birth_date, wikidata_id, wikipedia_title, sex, active, aliases, weight_class${hasDeath ? ", death_date" : ""}${hasIbhof ? ", ibhof_id" : ""})
    VALUES (?,?,?,?,?,?,?,?,?,?,?,0,?,?${hasDeath ? ",?" : ""}${hasIbhof ? ",?" : ""})`).run(ext, slug, a.name, a.nickname ?? null, a.country ?? null, a.birthYear ?? null, a.heightCm ?? null, a.birthDate ?? null, a.qid, title, a.sex, a.aliases?.length ? JSON.stringify(a.aliases) : null, a.weightClass ?? null, ...(hasDeath ? [/^\d{4}-\d{2}-\d{2}/.test(a.deathDate ?? "") ? a.deathDate!.slice(0, 10) : null] : []), ...(hasIbhof ? [a.ibhofId ?? null] : [])).lastInsertRowid);
  if (cols.has("roles") && a.roles?.length) main.prepare("UPDATE boxers SET roles = ? WHERE id = ?").run(JSON.stringify(a.roles), id); // round 237
  const has = (t: string) => !!main.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  if (has("wikidata_boxers")) main.prepare("UPDATE wikidata_boxers SET matched_boxer_id = ?, match_method = 'approved' WHERE qid = ?").run(id, a.qid);
  if (has("title_reigns")) {
    main.prepare("UPDATE title_reigns SET boxer_id = ? WHERE wikidata_id = ? AND boxer_id IS NULL").run(id, a.qid);
    // round 237: reigns the lists linked through an article about this fighter's career (stored before such links were followed to the person)
    const names = new Set([a.name, a.wikipediaTitle].filter((x): x is string => !!x).map((x) => x.toLowerCase()));
    const hasTitle = (main.prepare("PRAGMA table_info(title_reigns)").all() as { name: string }[]).some((c) => c.name === "wiki_title");
    const careerOf = hasTitle ? main.prepare("SELECT id, wiki_title t FROM title_reigns WHERE boxer_id IS NULL AND wiki_title LIKE '%career of %'").all() as { id: number; t: string }[] : [];
    const take = main.prepare("UPDATE title_reigns SET boxer_id = ?, wikidata_id = ? WHERE id = ?");
    for (const r of careerOf) if (names.has((careerSubject(r.t) ?? "").toLowerCase())) take.run(id, a.qid, r.id);
  }
  return { ok: true, changed: true };
}

/** Puts every approved fighter back after the database was loaded again; run before the fights' replay, which needs them. */
export function replayNewBoxers(main: DatabaseSync, acc: DatabaseSync): { applied: number; alreadyThere: number; skipped: number } {
  const rows = acc.prepare("SELECT kind, target_key, new_json, evidence_json FROM proposals WHERE source = ? AND status = 'approved' AND kind IN ('boxer_added', 'boxer_linked') ORDER BY kind").all(NEW_BOXERS_SOURCE_ID) as { kind: string; target_key: string; new_json: string | null; evidence_json: string | null }[];
  const out = { applied: 0, alreadyThere: 0, skipped: 0 };
  for (const r of rows) {
    const res = (r.kind === "boxer_linked" ? applyBoxerLink : applyNewBoxer)(main, { kind: r.kind, targetKey: r.target_key, old: null, new: JSON.parse(r.new_json ?? "null"), evidence: JSON.parse(r.evidence_json ?? "{}") });
    if (res.ok && res.changed) out.applied++; else if (res.ok) out.alreadyThere++; else out.skipped++;
  }
  return out;
}

/** After a vendor load: fighters we added from Wikidata whom the vendor now seems to hold too (same name, born within a year), for a merge decision. Reports only. */
export function wikidataTwins(main: DatabaseSync): { added: string; vendor: string }[] {
  const mine = main.prepare("SELECT name, birth_year y, external_id ext FROM boxers WHERE external_id LIKE 'wikidata:%'").all() as { name: string; y: number | null; ext: string }[];
  if (!mine.length) return [];
  const others = main.prepare("SELECT name, birth_year y, external_id ext FROM boxers WHERE external_id NOT LIKE 'wikidata:%'").all() as { name: string; y: number | null; ext: string }[];
  const out: { added: string; vendor: string }[] = [];
  for (const m of mine) for (const o of others) if (sameName(m.name, o.name) && m.y && o.y && Math.abs(m.y - o.y) <= 1) out.push({ added: `${m.name} (${m.ext})`, vendor: `${o.name} (${o.ext})` });
  return out;
}

/**
 * Round 236: gives a division to the fighters added from Wikidata that have none (the 1,171 approved on 2026-12-22, written before divisions were set), by the
 * same order as divisionForNew. Returns what was set and who is left without one.
 */
/** Round 237: reigns the lists linked through an article about a fighter's career, given to the fighter added from Wikidata whose name or article it is. */
export function attachCareerReigns(db: DatabaseSync): number {
  if (!db.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'title_reigns'").get()) return 0;
  const reigns = db.prepare("SELECT id, wiki_title t FROM title_reigns WHERE boxer_id IS NULL AND wiki_title LIKE '%career of %'").all() as { id: number; t: string }[];
  const find = db.prepare(`SELECT id, wikidata_id q FROM boxers WHERE external_id LIKE '${WIKIDATA_BOXER_PREFIX}%' AND (LOWER(name) = LOWER(?) OR LOWER(wikipedia_title) = LOWER(?))`);
  const take = db.prepare("UPDATE title_reigns SET boxer_id = ?, wikidata_id = ? WHERE id = ?");
  let n = 0;
  for (const r of reigns) {
    const who = careerSubject(r.t); if (!who) continue;
    const b = find.all(who, who) as { id: number; q: string }[];
    if (b.length === 1) { take.run(b[0]!.id, b[0]!.q, r.id); n++; }
  }
  return n;
}

export async function fixNewDivisions(db: DatabaseSync, fetch?: FetchOptions, fetchRows?: (q: string) => Promise<Binding[]>, opts: { recheck?: boolean } = {}): Promise<{ changed: string[]; set: { name: string; division: string; from: string }[]; left: string[]; deaths: string[]; roles: string[] }> {
  attachCareerReigns(db);
  // round 237: --recheck goes over every fighter added from Wikidata by the current order (Muhammad Ali had been placed by an Olympic weight); only changes are written
  const rows = db.prepare(`SELECT b.id, b.name, b.wikidata_id qid, b.wikipedia_title enwiki, w.weight_kg kg, b.weight_class wc FROM boxers b LEFT JOIN wikidata_boxers w ON w.qid = b.wikidata_id
    WHERE b.external_id LIKE '${WIKIDATA_BOXER_PREFIX}%' ${opts.recheck ? "" : "AND (b.weight_class IS NULL OR b.weight_class = '')"}`).all() as { id: number; name: string; qid: string; enwiki: string | null; kg: number | null; wc: string | null }[];
  const out = { changed: [] as string[], set: [] as { name: string; division: string; from: string }[], left: [] as string[], deaths: [] as string[], roles: [] as string[] };
  const upd = db.prepare("UPDATE boxers SET weight_class = ? WHERE id = ?");
  const found: { id: number; division: string }[] = [];
  for (const r of rows) {
    const d = await divisionForNew(db, { qid: r.qid, name: r.name, boxerId: r.id, weightKg: r.kg, enwiki: r.enwiki }, fetch);
    if (r.wc) { if (d && d.division !== r.wc) { found.push({ id: r.id, division: d.division }); out.changed.push(`${r.name}: ${r.wc} → ${d.division} (${d.from})`); } continue; }
    if (d) { found.push({ id: r.id, division: d.division }); out.set.push({ name: r.name, ...d }); } else out.left.push(r.name);
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const f of found) upd.run(f.division, f.id);
    // and the death date Wikidata gives, for every fighter linked to it that has none
    // (never a date before a fight we hold for them; round 329: the same rule runs with the corrections); each one written is listed for the operator
    out.deaths.push(...wikidataDeaths(db));
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  // round 237: the roles outside the ring of those with no fights held (trainers, referees, promoters, writers of the Hall of Fame), from Wikidata; "[]" marks one asked
  if ((db.prepare("PRAGMA table_info(boxers)").all() as { name: string }[]).some((c) => c.name === "roles")) {
    const none = db.prepare(`SELECT b.id, b.name, b.wikidata_id q FROM boxers b WHERE b.external_id LIKE '${WIKIDATA_BOXER_PREFIX}%' AND b.roles IS NULL AND b.wikidata_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM bouts x WHERE x.red_id = b.id OR x.blue_id = b.id)`).all() as { id: number; name: string; q: string }[];
    if (none.length) {
      const occ = await occupations(none.map((r) => r.q), fetchRows ?? sparql);
      const set = db.prepare("UPDATE boxers SET roles = ? WHERE id = ?");
      db.exec("BEGIN IMMEDIATE");
      try { for (const r of none) { const roles = rolesFromOccupations(occ.get(r.q) ?? []); set.run(JSON.stringify(roles), r.id); if (roles.length) out.roles.push(`${r.name} (${roles.join(", ")})`); } db.exec("COMMIT"); }
      catch (e) { db.exec("ROLLBACK"); throw e; }
    }
  }
  return out;
}

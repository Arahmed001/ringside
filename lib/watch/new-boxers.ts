import type { DatabaseSync } from "node:sqlite";
import { sparql, type Binding } from "../importers/wikidata";
import { slugify } from "../slug";
import { canonicalCountry } from "../format";
import { DIVISIONS, normalizeDivision } from "../divisions";
import { fetchPage, type FetchOptions } from "../importers/wikipedia-champions";
import { sameName } from "./fights";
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
export async function divisionForNew(db: DatabaseSync, x: { qid: string; boxerId?: number | null; weightKg?: number | null; enwiki?: string | null }, fetch?: FetchOptions): Promise<{ division: string; from: string } | null> {
  const has = (t: string) => !!db.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  if (has("title_reigns")) {
    for (const r of db.prepare("SELECT division FROM title_reigns WHERE wikidata_id = ? ORDER BY COALESCE(start_date, '') DESC").all(x.qid) as { division: string }[]) {
      const d = normalizeDivision(r.division ?? ""); if (d) return { division: d, from: "latest world-title reign" };
    }
  }
  if (x.boxerId) {
    const b = db.prepare("SELECT b.weight_class wc FROM bouts b JOIN events e ON e.id = b.event_id WHERE (b.red_id = ? OR b.blue_id = ?) AND b.weight_class IS NOT NULL ORDER BY e.date DESC LIMIT 1").get(x.boxerId, x.boxerId) as { wc: string } | undefined;
    const d = b && normalizeDivision(b.wc); if (d) return { division: d, from: "latest fight held" };
  }
  if (x.weightKg && x.weightKg > 40 && x.weightKg < 200) {
    return { division: kgDivision(x.weightKg), from: `weight on Wikidata (${x.weightKg} kg)` };
  }
  if (x.enwiki && fetch) {
    try {
      const w = (await fetchPage(x.enwiki.replace(/ /g, "_"), fetch)).wikitext;
      const d = divisionFromArticle(w); if (d) return d;
    } catch { /* no article or no answer: none */ }
  }
  return null;
}

/** Why the staging table's boxer is notable: the Hall of Fame, the world titles on the bodies' lists, or both. */
function whyNotable(db: DatabaseSync, s: Staged): string[] {
  const why: string[] = [];
  if (s.ibhof_id) why.push("International Boxing Hall of Fame");
  const reigns = db.prepare("SELECT DISTINCT org, division FROM title_reigns WHERE wikidata_id = ? AND boxer_id IS NULL ORDER BY org, division").all(s.qid) as { org: string; division: string }[];
  if (reigns.length) why.push(`world champion: ${reigns.map((r) => `${r.org} ${r.division}`).join(", ")}`);
  return why;
}

export async function newBoxerChanges(db: DatabaseSync, opts: { limit?: number; fetchRows?: (q: string) => Promise<Binding[]>; fetch?: FetchOptions } = {}): Promise<WatchResult> {
  const res: WatchResult = { changes: [], scope: [], refused: [], compared: 0 };
  const hasReigns = !!db.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'title_reigns'").get();
  const staged = db.prepare(`SELECT qid, name, birth_date, birth_year, country, height_cm, weight_kg, ibhof_id, enwiki, nickname, death_date FROM wikidata_boxers w
    WHERE matched_boxer_id IS NULL AND name IS NOT NULL AND qid NOT IN (SELECT wikidata_id FROM boxers WHERE wikidata_id IS NOT NULL)
      AND (ibhof_id IS NOT NULL ${hasReigns ? "OR qid IN (SELECT wikidata_id FROM title_reigns WHERE boxer_id IS NULL AND wikidata_id IS NOT NULL)" : ""})
    ORDER BY (ibhof_id IS NOT NULL) DESC, birth_year, qid LIMIT ?`).all(opts.limit ?? -1) as unknown as Staged[];
  res.compared = staged.length;
  // round 236: with each held boxer's first and last fight, so a namesake with no birth year is judged by when they fought
  const held = db.prepare(`SELECT b.name, b.aliases, b.birth_year y, b.external_id ext, MIN(e.date) first, MAX(e.date) last FROM boxers b
    LEFT JOIN bouts x ON x.red_id = b.id OR x.blue_id = b.id LEFT JOIN events e ON e.id = x.event_id GROUP BY b.id`).all() as { name: string; aliases: string | null; y: number | null; ext: string; first: string | null; last: string | null }[];
  const byLast = new Map<string, typeof held>();
  const last = (n: string) => n.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z ]/g, " ").trim().split(/\s+/).at(-1) ?? "";
  for (const h of held) for (const n of [h.name, ...(h.aliases ? (JSON.parse(h.aliases) as string[]) : [])]) (byLast.get(last(n)) ?? byLast.set(last(n), []).get(last(n))!).push(h);
  const sex = await sexes(staged.map((s) => s.qid), opts.fetchRows ?? sparql);
  const country = await countries(staged.map((s) => s.qid), opts.fetchRows ?? sparql);
  const alias = await aliasesOf(staged.map((s) => s.qid), opts.fetchRows ?? sparql);
  for (const s of staged) {
    const scope = `boxer|${s.qid}`;
    res.scope.push(scope);
    if (/^Q\d+$/.test(s.name) || /^(?:boxing career|career) of\b/i.test(s.name)) { res.refused.push({ scope: s.name, reason: "not a person's name (no English label, or an article about a career)" }); continue; }
    const twin = (byLast.get(last(s.name)) ?? []).find((h) => [h.name, ...(h.aliases ? (JSON.parse(h.aliases) as string[]) : [])].some((n) => sameName(n, s.name)) && maySamePerson(h, s.birth_year));
    if (twin) { res.refused.push({ scope: s.name, reason: `we already hold ${twin.name}${twin.y ? ` (born ${twin.y})` : ""}: probably the same person, not linked to Wikidata; a merge or a link is the way, not a new fighter` }); continue; }
    const sx = sex.get(s.qid);
    if (!sx) { res.refused.push({ scope: s.name, reason: "Wikidata does not give the sex as male or female" }); continue; }
    const div = await divisionForNew(db, { qid: s.qid, weightKg: s.weight_kg ?? null, enwiki: s.enwiki }, opts.fetch);
    if (!div) { res.refused.push({ scope: s.name, reason: "no division known (no title reign on the bodies' lists, no weight on Wikidata, none in the article's infobox)" }); continue; }
    const why = whyNotable(db, s);
    const fields = { name: s.name, sex: sx, birthDate: s.birth_date, birthYear: s.birth_year, country: country.get(s.qid) ?? null, heightCm: s.height_cm, nickname: s.nickname, wikipediaTitle: s.enwiki, deathDate: s.death_date, ibhofId: s.ibhof_id, weightClass: div.division, divisionFrom: div.from,
      aliases: [...new Set(alias.get(s.qid) ?? [])].filter((x) => x !== s.name).slice(0, 8) };
    const change: Change = {
      kind: "boxer_added",
      targetKey: scope,
      label: `${s.name}${s.birth_year ? ` (born ${s.birth_year}${fields.country ? `, ${fields.country}` : ""})` : ""}: ${why.join("; ")} (Wikidata ${s.qid}; not in the vendor's data)`,
      old: null,
      new: fields,
      evidence: {
        url: `https://www.wikidata.org/wiki/${s.qid}`, wikidata: s.qid, why, corroboration: "Wikidata item (the Hall of Fame id or the bodies' champions lists name it)",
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
  run: (ctx: WatchContext) => newBoxerChanges(ctx.main, { limit: ctx.limit, fetch: { ...ctx.fetch, log: ctx.log } }),
  apply: (main, p) => applyNewBoxer(main, p),
};

type Apply = { qid: string; name: string; sex: "male" | "female"; birthDate: string | null; birthYear: number | null; country: string | null; heightCm: number | null; nickname: string | null; wikipediaTitle: string | null; ibhofId?: string | null; aliases?: string[]; weightClass?: string | null; deathDate?: string | null };

/** Writes an approved fighter, linked to Wikidata (the staging row and any reigns of that item point to it). Refused (`stale`) when a fighter of ours now carries the item. */
export function applyNewBoxer(main: DatabaseSync, p: { kind: string; targetKey: string; old: unknown; new: unknown; evidence: unknown }): ApplyOutcome {
  const a = ((p.evidence ?? {}) as { apply?: Apply }).apply;
  if (p.kind !== "boxer_added" || !a || !/^Q\d+$/.test(a.qid ?? "") || !a.name || (a.sex !== "male" && a.sex !== "female")) return { ok: false, error: "bad_proposal" };
  const ext = `${WIKIDATA_BOXER_PREFIX}${a.qid}`;
  // a new proposal always carries a division (round 236); the approvals of round 235 had none and are still written on a replay after a reload, and the
  // replay then gives them one (fixNewDivisions); a fighter with none shows "Division not known"
  if (main.prepare("SELECT 1 x FROM boxers WHERE external_id = ?").get(ext)) return { ok: true, changed: false };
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
  const has = (t: string) => !!main.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  if (has("wikidata_boxers")) main.prepare("UPDATE wikidata_boxers SET matched_boxer_id = ?, match_method = 'approved' WHERE qid = ?").run(id, a.qid);
  if (has("title_reigns")) main.prepare("UPDATE title_reigns SET boxer_id = ? WHERE wikidata_id = ? AND boxer_id IS NULL").run(id, a.qid);
  return { ok: true, changed: true };
}

/** Puts every approved fighter back after the database was loaded again; run before the fights' replay, which needs them. */
export function replayNewBoxers(main: DatabaseSync, acc: DatabaseSync): { applied: number; alreadyThere: number; skipped: number } {
  const rows = acc.prepare("SELECT kind, target_key, new_json, evidence_json FROM proposals WHERE source = ? AND status = 'approved' AND kind = 'boxer_added'").all(NEW_BOXERS_SOURCE_ID) as { kind: string; target_key: string; new_json: string | null; evidence_json: string | null }[];
  const out = { applied: 0, alreadyThere: 0, skipped: 0 };
  for (const r of rows) {
    const res = applyNewBoxer(main, { kind: r.kind, targetKey: r.target_key, old: null, new: JSON.parse(r.new_json ?? "null"), evidence: JSON.parse(r.evidence_json ?? "{}") });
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
export async function fixNewDivisions(db: DatabaseSync, fetch?: FetchOptions): Promise<{ set: { name: string; division: string; from: string }[]; left: string[]; deaths: string[] }> {
  const rows = db.prepare(`SELECT b.id, b.name, b.wikidata_id qid, b.wikipedia_title enwiki, w.weight_kg kg FROM boxers b LEFT JOIN wikidata_boxers w ON w.qid = b.wikidata_id
    WHERE b.external_id LIKE '${WIKIDATA_BOXER_PREFIX}%' AND (b.weight_class IS NULL OR b.weight_class = '')`).all() as { id: number; name: string; qid: string; enwiki: string | null; kg: number | null }[];
  const out = { set: [] as { name: string; division: string; from: string }[], left: [] as string[], deaths: [] as string[] };
  const upd = db.prepare("UPDATE boxers SET weight_class = ? WHERE id = ?");
  const found: { id: number; division: string }[] = [];
  for (const r of rows) {
    const d = await divisionForNew(db, { qid: r.qid, boxerId: r.id, weightKg: r.kg, enwiki: r.enwiki }, fetch);
    if (d) { found.push({ id: r.id, division: d.division }); out.set.push({ name: r.name, ...d }); } else out.left.push(r.name);
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const f of found) upd.run(f.division, f.id);
    // and the death date Wikidata gives, for every fighter linked to it that has none
    // never a date before a fight we hold for them (that would be a wrong Wikidata link, not a death); each one written is listed for the operator
    const deaths = db.prepare(`SELECT b.id, b.name, substr(w.death_date, 1, 10) d FROM boxers b JOIN wikidata_boxers w ON w.qid = b.wikidata_id
      WHERE b.death_date IS NULL AND w.death_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
        AND NOT EXISTS (SELECT 1 FROM bouts x JOIN events e ON e.id = x.event_id WHERE (x.red_id = b.id OR x.blue_id = b.id) AND e.date > substr(w.death_date, 1, 10))`).all() as { id: number; name: string; d: string }[];
    const setDeath = db.prepare("UPDATE boxers SET death_date = ? WHERE id = ?");
    for (const x of deaths) { setDeath.run(x.d, x.id); out.deaths.push(`${x.name} (${x.d})`); }
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  return out;
}

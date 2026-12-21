import type { DatabaseSync } from "node:sqlite";
import { sparql, type Binding } from "../importers/wikidata";
import { slugify } from "../slug";
import { canonicalCountry } from "../format";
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

interface Staged { qid: string; name: string; birth_date: string | null; birth_year: number | null; country: string | null; height_cm: number | null; ibhof_id: string | null; enwiki: string | null; nickname: string | null; death_date: string | null }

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

/** Why the staging table's boxer is notable: the Hall of Fame, the world titles on the bodies' lists, or both. */
function whyNotable(db: DatabaseSync, s: Staged): string[] {
  const why: string[] = [];
  if (s.ibhof_id) why.push("International Boxing Hall of Fame");
  const reigns = db.prepare("SELECT DISTINCT org, division FROM title_reigns WHERE wikidata_id = ? AND boxer_id IS NULL ORDER BY org, division").all(s.qid) as { org: string; division: string }[];
  if (reigns.length) why.push(`world champion: ${reigns.map((r) => `${r.org} ${r.division}`).join(", ")}`);
  return why;
}

export async function newBoxerChanges(db: DatabaseSync, opts: { limit?: number; fetchRows?: (q: string) => Promise<Binding[]> } = {}): Promise<WatchResult> {
  const res: WatchResult = { changes: [], scope: [], refused: [], compared: 0 };
  const hasReigns = !!db.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'title_reigns'").get();
  const staged = db.prepare(`SELECT qid, name, birth_date, birth_year, country, height_cm, ibhof_id, enwiki, nickname, death_date FROM wikidata_boxers w
    WHERE matched_boxer_id IS NULL AND name IS NOT NULL AND qid NOT IN (SELECT wikidata_id FROM boxers WHERE wikidata_id IS NOT NULL)
      AND (ibhof_id IS NOT NULL ${hasReigns ? "OR qid IN (SELECT wikidata_id FROM title_reigns WHERE boxer_id IS NULL AND wikidata_id IS NOT NULL)" : ""})
    ORDER BY (ibhof_id IS NOT NULL) DESC, birth_year, qid LIMIT ?`).all(opts.limit ?? -1) as unknown as Staged[];
  res.compared = staged.length;
  const held = db.prepare("SELECT name, aliases, birth_year y, external_id ext FROM boxers").all() as { name: string; aliases: string | null; y: number | null; ext: string }[];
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
    const twin = (byLast.get(last(s.name)) ?? []).find((h) => [h.name, ...(h.aliases ? (JSON.parse(h.aliases) as string[]) : [])].some((n) => sameName(n, s.name)) && (h.y === null || s.birth_year === null || Math.abs(h.y - s.birth_year) <= 1));
    if (twin) { res.refused.push({ scope: s.name, reason: `we already hold ${twin.name}${twin.y ? ` (born ${twin.y})` : ""}: probably the same person, not linked to Wikidata; a merge or a link is the way, not a new fighter` }); continue; }
    const sx = sex.get(s.qid);
    if (!sx) { res.refused.push({ scope: s.name, reason: "Wikidata does not give the sex as male or female" }); continue; }
    const why = whyNotable(db, s);
    const fields = { name: s.name, sex: sx, birthDate: s.birth_date, birthYear: s.birth_year, country: country.get(s.qid) ?? null, heightCm: s.height_cm, nickname: s.nickname, wikipediaTitle: s.enwiki, deathDate: s.death_date, ibhofId: s.ibhof_id,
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
  run: (ctx: WatchContext) => newBoxerChanges(ctx.main, { limit: ctx.limit }),
  apply: (main, p) => applyNewBoxer(main, p),
};

type Apply = { qid: string; name: string; sex: "male" | "female"; birthDate: string | null; birthYear: number | null; country: string | null; heightCm: number | null; nickname: string | null; wikipediaTitle: string | null; ibhofId?: string | null; aliases?: string[] };

/** Writes an approved fighter, linked to Wikidata (the staging row and any reigns of that item point to it). Refused (`stale`) when a fighter of ours now carries the item. */
export function applyNewBoxer(main: DatabaseSync, p: { kind: string; targetKey: string; old: unknown; new: unknown; evidence: unknown }): ApplyOutcome {
  const a = ((p.evidence ?? {}) as { apply?: Apply }).apply;
  if (p.kind !== "boxer_added" || !a || !/^Q\d+$/.test(a.qid ?? "") || !a.name || (a.sex !== "male" && a.sex !== "female")) return { ok: false, error: "bad_proposal" };
  const ext = `${WIKIDATA_BOXER_PREFIX}${a.qid}`;
  if (main.prepare("SELECT 1 x FROM boxers WHERE external_id = ?").get(ext)) return { ok: true, changed: false };
  if (main.prepare("SELECT 1 x FROM boxers WHERE wikidata_id = ?").get(a.qid)) return { ok: false, error: "stale" };
  const taken = (s: string) => !!main.prepare("SELECT 1 x FROM boxers WHERE slug = ?").get(s);
  const base = slugify(a.name) || "boxer";
  let slug = base, n = 2;
  while (taken(slug)) slug = `${base}-${n++}`;
  const hasIbhof = (main.prepare("PRAGMA table_info(boxers)").all() as { name: string }[]).some((c) => c.name === "ibhof_id");
  const title = a.wikipediaTitle && !main.prepare("SELECT 1 x FROM boxers WHERE REPLACE(wikipedia_title, ' ', '_') = REPLACE(?, ' ', '_')").get(a.wikipediaTitle) ? a.wikipediaTitle : null;
  const id = Number(main.prepare(`INSERT INTO boxers (external_id, slug, name, nickname, country, birth_year, height_cm, birth_date, wikidata_id, wikipedia_title, sex, active, aliases${hasIbhof ? ", ibhof_id" : ""})
    VALUES (?,?,?,?,?,?,?,?,?,?,?,0,?${hasIbhof ? ",?" : ""})`).run(ext, slug, a.name, a.nickname ?? null, a.country ?? null, a.birthYear ?? null, a.heightCm ?? null, a.birthDate ?? null, a.qid, title, a.sex, a.aliases?.length ? JSON.stringify(a.aliases) : null, ...(hasIbhof ? [a.ibhofId ?? null] : [])).lastInsertRowid);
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

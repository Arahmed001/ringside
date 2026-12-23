import type { DatabaseSync } from "node:sqlite";
import { headshotByEntity, headshotFromCategory, type Outcome } from "./wikimedia";
import { refusedPhotos, resolveOtherWikipediaLeads, resolveWikipediaLeads, type ResolveSummary } from "./resolve";
import { pictureNames } from "../photos/web";

/**
 * Round 245 (the owner's option 5, 2026-12-23): pictures for the ranked fighters still drawn, in rank order (every division's no. 1 first, then the no. 2s, ...),
 * so the names that matter get the first requests. For each: the Wikidata item's image asked again (it may have been added since the last run), then the
 * fighter's own Commons category; then, for those still without one, the lead picture of their Wikipedia article, in English and in other languages. Every
 * picture is free (Wikimedia Commons) and carries its credit; a file refused on review is never put back.
 */
export interface RankedPick { id: number; name: string; qid: string | null; rank: number; division: string }

export async function resolveRanked(db: DatabaseSync, picks: RankedPick[], o: { log?: (m: string) => void; byEntity?: (q: string) => Promise<Outcome>; byCategory?: (q: string, name: string) => Promise<Outcome>; leads?: boolean } = {}): Promise<ResolveSummary & { byStep: Record<string, number>; left: string[] }> {
  const log = o.log ?? (() => {});
  const byEntity = o.byEntity ?? headshotByEntity;
  const byCategory = o.byCategory ?? ((q: string, n: string) => headshotFromCategory(q, n, aloneInName));
  const refused = refusedPhotos();
  const out = { checked: 0, matched: 0, noMatch: 0, errors: 0, byStep: { wikidata: 0, category: 0, "wikipedia lead": 0, "other languages": 0 } as Record<string, number>, left: [] as string[] };
  const save = db.prepare(`INSERT INTO boxer_media (boxer_id, status, reason, wikidata_id, file_title, thumb_url, page_url, license, license_url, credit, checked_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(boxer_id) DO UPDATE SET status=excluded.status, reason=excluded.reason, wikidata_id=excluded.wikidata_id,
    file_title=excluded.file_title, thumb_url=excluded.thumb_url, page_url=excluded.page_url, license=excluded.license, license_url=excluded.license_url,
    credit=excluded.credit, checked_at=excluded.checked_at`);
  const setPhoto = db.prepare("UPDATE boxers SET photo_url = ?, photo_credit = ? WHERE id = ? AND COALESCE(photo_url, '') = ''");
  const found: { id: number; m: Extract<Outcome, { status: "matched" }>["match"]; step: string }[] = [];
  const notes: { id: number; reason: string }[] = [];
  for (const p of picks) {
    out.checked++;
    if (!p.qid) { notes.push({ id: p.id, reason: "ranked: no Wikidata item to ask" }); continue; }
    try {
      let hit: { m: Extract<Outcome, { status: "matched" }>["match"]; step: string } | null = null;
      const reasons: string[] = [];
      for (const [step, ask] of [["wikidata", () => byEntity(p.qid!)], ["category", () => byCategory(p.qid!, p.name)]] as const) {
        const r = await ask();
        if (r.status === "matched" && !refused.has(r.match.fileTitle.replace(/_/g, " "))) { hit = { m: r.match, step }; break; }
        reasons.push(r.status === "matched" ? `${r.match.fileTitle} refused on review` : r.reason);
      }
      if (hit) { found.push({ id: p.id, ...hit }); log(`✓ #${p.rank} ${p.division}: ${p.name} → ${hit.m.fileTitle} (${hit.step}, ${hit.m.license})`); }
      else notes.push({ id: p.id, reason: `ranked: ${reasons.join("; ")}` });
    } catch (e) { out.errors++; log(`! ${p.name}: ${(e as Error).message}`); if (/WIKIMEDIA_CONTACT/.test((e as Error).message)) throw e; }
  }
  // one write for the whole pass (a commit per fighter made the running site rebuild its world again and again: round 235)
  const now = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const f of found) {
      save.run(f.id, "matched", `ranked: ${f.step}`, f.m.wikidataId, f.m.fileTitle, f.m.thumbUrl, f.m.pageUrl, f.m.license, f.m.licenseUrl, f.m.credit, now);
      setPhoto.run(f.m.thumbUrl, JSON.stringify({ text: f.m.credit, license: f.m.license, licenseUrl: f.m.licenseUrl, pageUrl: f.m.pageUrl, source: "Wikimedia Commons" }), f.id);
      out.byStep[f.step]++; out.matched++;
    }
    for (const n of notes) save.run(n.id, "no_match", n.reason.slice(0, 300), null, null, null, null, null, null, null, now);
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  if (o.leads !== false) {
    const rest = picks.filter((p) => !found.some((f) => f.id === p.id)).map((p) => p.id);
    if (rest.length) {
      const en = await resolveWikipediaLeads(db, { ids: rest, log });
      out.byStep["wikipedia lead"] += en.matched; out.matched += en.matched; out.errors += en.errors;
      const left = rest.filter((id) => !(db.prepare("SELECT photo_url p FROM boxers WHERE id = ?").get(id) as { p: string | null }).p);
      if (left.length) { const ot = await resolveOtherWikipediaLeads(db, { ids: left, log }); out.byStep["other languages"] += ot.matched; out.matched += ot.matched; out.errors += ot.errors; }
    }
  }
  for (const p of picks) if (!(db.prepare("SELECT photo_url p FROM boxers WHERE id = ?").get(p.id) as { p: string | null }).p) out.left.push(`#${p.rank} ${p.division}: ${p.name}`);
  out.noMatch = out.left.length;
  return out;
}

const PLAIN = new Set(["portrait", "photo", "photograph", "boxer", "boxing", "champion", "cropped", "crop", "img", "dsc", "headshot", "official", "jr", "sr",
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec"]);
/**
 * Round 245: a file in a fighter's Commons category is taken only when its name is about the fighter alone: it names them (`pictureNames`: their surname, no
 * "vs", "and", "with", ...) and no other capitalised word that is not part of their name or a plain word above ("Benigno Aquino III greets Nonito Donaire"
 * shows two people; "Tyson Fury at Wembley" is passed over too, which costs little: a category has many files).
 */
export function aloneInName(file: string, name: string): boolean {
  if (!pictureNames(file, name)) return false;
  const fold = (x: string) => x.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const mine = new Set(fold(name).split(/[^a-z]+/).filter(Boolean));
  const stem = file.replace(/\.[a-z0-9]+$/i, "");
  return !stem.split(/[^\p{L}]+/u).filter(Boolean).some((w) => /^\p{Lu}/u.test(w) && !mine.has(fold(w)) && !PLAIN.has(fold(w)));
}

/** The ranked fighters still drawn, from the coverage list, in rank order across divisions (all no. 1s, then all no. 2s, ...). */
export function rankedPicks(db: DatabaseSync, rows: { division: string; sex: string; missing: { slug: string; name: string; rank: number }[] }[]): RankedPick[] {
  const ids = db.prepare("SELECT id, wikidata_id q FROM boxers WHERE slug = ?");
  return rows.flatMap((r) => r.missing.map((m) => ({ ...m, division: `${r.sex === "female" ? "women's " : ""}${r.division}` })))
    .sort((a, b) => a.rank - b.rank)
    .map((m) => { const x = ids.get(m.slug) as { id: number; q: string | null } | undefined; return x ? { id: x.id, name: m.name, qid: x.q || null, rank: m.rank, division: m.division } : null; })
    .filter((x): x is RankedPick => !!x);
}

import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { api, findHeadshot, headshotByEntity, imageFor } from "./wikimedia";

export interface ResolveSummary { checked: number; matched: number; noMatch: number; errors: number }

const RECHECK_DAYS = 45;
/** Round 235: answers written per transaction (about five to ten minutes of lookups). */
export const BATCH = 250;

/** Round 235: Commons files a person looked at and refused as a headshot (data/media/refused-photos.json), by file title, with the reason. */
export function refusedPhotos(file = path.join(process.cwd(), "data", "media", "refused-photos.json")): Map<string, string> {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")) as { refused?: { file: string; why: string }[] };
    return new Map((j.refused ?? []).map((r) => [r.file.replace(/_/g, " "), r.why]));
  } catch { return new Map(); }
}

/** Takes a refused file away from every fighter shown with it: the photo is cleared and the look is recorded as no match, with the reviewed reason. */
export function dropRefusedPhotos(db: DatabaseSync, refused = refusedPhotos(), log: (m: string) => void = () => {}): number {
  if (!refused.size) return 0;
  const rows = db.prepare("SELECT m.boxer_id id, m.file_title f, m.thumb_url t, b.name FROM boxer_media m JOIN boxers b ON b.id = m.boxer_id WHERE m.status = 'matched'").all() as { id: number; f: string | null; t: string | null; name: string }[];
  let n = 0;
  for (const r of rows) {
    const why = r.f ? refused.get(r.f.replace(/_/g, " ")) : undefined;
    if (!why) continue;
    db.prepare("UPDATE boxer_media SET status = 'no_match', reason = ?, thumb_url = NULL, page_url = NULL, license = NULL, license_url = NULL, credit = NULL, checked_at = ? WHERE boxer_id = ?").run(`refused on review: ${why}`, new Date().toISOString(), r.id);
    db.prepare("UPDATE boxers SET photo_url = NULL, photo_credit = NULL WHERE id = ? AND photo_url = ?").run(r.id, r.t);
    log(`× ${r.name}: ${r.f} taken away (${why})`);
    n++;
  }
  return n;
}

/**
 * Worker: finds free-licensed Wikimedia headshots for fighters that don't have one yet.
 * Highest-rated fighters go first, so a small request budget covers the pages people visit most.
 * Fighters whose provider already supplied a photo are left alone. "no_match" results are
 * retried after RECHECK_DAYS in case Wikidata has since been updated.
 */
// round 234: fighters already linked to Wikidata come first (one exact lookup each, and most photos are found there), then the rest by rating
export async function resolveMissingMedia(db: DatabaseSync, opts: { limit?: number; log?: (m: string) => void; batch?: number } = {}): Promise<ResolveSummary> {
  const { limit = 50, log = () => {} } = opts;
  const refused = refusedPhotos();
  dropRefusedPhotos(db, refused, log);
  const cutoff = new Date(Date.now() - RECHECK_DAYS * 86400000).toISOString();
  const rows = db.prepare(`
    SELECT b.id, b.name, b.birth_year AS birthYear, b.wikidata_id AS qid FROM boxers b
    LEFT JOIN boxer_media m ON m.boxer_id = b.id
    WHERE (b.photo_url IS NULL OR m.status = 'matched')
      AND (m.boxer_id IS NULL OR (m.status = 'no_match' AND m.checked_at < ?))
    ORDER BY (b.wikidata_id IS NOT NULL AND b.wikidata_id <> '') DESC, b.rating DESC LIMIT ?`).all(cutoff, limit) as { id: number; name: string; birthYear: number | null; qid: string | null }[];

  const save = db.prepare(`INSERT INTO boxer_media (boxer_id, status, reason, wikidata_id, file_title, thumb_url, page_url, license, license_url, credit, checked_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(boxer_id) DO UPDATE SET status=excluded.status, reason=excluded.reason, wikidata_id=excluded.wikidata_id,
    file_title=excluded.file_title, thumb_url=excluded.thumb_url, page_url=excluded.page_url, license=excluded.license, license_url=excluded.license_url,
    credit=excluded.credit, checked_at=excluded.checked_at`);
  const setPhoto = db.prepare("UPDATE boxers SET photo_url = ?, photo_credit = ? WHERE id = ?");

  const s: ResolveSummary = { checked: 0, matched: 0, noMatch: 0, errors: 0 };
  // round 235: the answers are written in batches (one transaction per BATCH fighters, and at the end), not one commit per fighter: every commit makes the
  // running site rebuild its world once things go quiet, and a commit every second or two kept it rebuilding for the whole run
  let open = false, inBatch = 0;
  const begin = () => { if (!open) { db.exec("BEGIN IMMEDIATE"); open = true; } };
  const commit = () => { if (open) { db.exec("COMMIT"); open = false; inBatch = 0; } };
  try {
  for (const r of rows) {
    s.checked++;
    if (inBatch >= (opts.batch ?? BATCH)) commit();
    inBatch++;
    try {
      // A fighter already linked to Wikidata skips the name search entirely.
      const out = r.qid ? await headshotByEntity(r.qid) : await findHeadshot({ name: r.name, birthYear: r.birthYear });
      const now = new Date().toISOString();
      begin();
      const no = out.status === "matched" ? refused.get(out.match.fileTitle.replace(/_/g, " ")) : undefined;
      if (out.status === "matched" && no) {
        save.run(r.id, "no_match", `refused on review: ${no}`, out.match.wikidataId, out.match.fileTitle, null, null, null, null, null, now);
        s.noMatch++;
        log(`× ${r.name}: ${out.match.fileTitle} refused on review (${no})`);
      } else if (out.status === "matched") {
        const m = out.match;
        save.run(r.id, "matched", null, m.wikidataId, m.fileTitle, m.thumbUrl, m.pageUrl, m.license, m.licenseUrl, m.credit, now);
        setPhoto.run(m.thumbUrl, JSON.stringify({ text: m.credit, license: m.license, licenseUrl: m.licenseUrl, pageUrl: m.pageUrl, source: "Wikimedia Commons" }), r.id);
        s.matched++;
        log(`✓ ${r.name} → ${m.fileTitle} (${m.license})`);
      } else {
        save.run(r.id, "no_match", out.reason, null, null, null, null, null, null, null, now);
        s.noMatch++;
        log(`– ${r.name}: ${out.reason}`);
      }
    } catch (e) {
      s.errors++;
      log(`! ${r.name}: ${(e as Error).message}`);
      if (/WIKIMEDIA_CONTACT/.test((e as Error).message)) throw e; // misconfiguration: stop, don't burn the list
    }
  }
  } finally { commit(); }
  return s;
}

/**
 * Round 239 (the owner: more photos, Commons included): the lead picture of the fighter's own English Wikipedia article, for fighters with a stored article
 * and no photo. Only the free ones (`pilicense=free`, then the same licence and size rules as every Commons file: `imageFor`); a file refused on review stays
 * refused. Fifty articles a request. Written at once, as the Wikidata headshots are, with the credit and licence, and recorded in boxer_media.
 */
export async function resolveWikipediaLeads(db: DatabaseSync, opts: { limit?: number; ids?: number[]; log?: (m: string) => void; lookup?: (titles: string[]) => Promise<Map<string, string>>; image?: typeof imageFor; refused?: Map<string, string> } = {}): Promise<ResolveSummary> {
  const { limit = 5000, log = () => {} } = opts;
  const refused = opts.refused ?? refusedPhotos();
  // round 240: a lead picture refused on review after it was written is taken away first, as the Wikidata run does
  const dropped = dropRefusedPhotos(db, refused, log);
  if (dropped) log(`${dropped} photo${dropped === 1 ? "" : "s"} refused on review taken away`);
  const rows = db.prepare(`SELECT b.id, b.name, b.wikipedia_title t FROM boxers b LEFT JOIN boxer_media m ON m.boxer_id = b.id
    WHERE COALESCE(b.photo_url, '') = '' AND COALESCE(b.wikipedia_title, '') <> '' AND ${opts.ids ? "b.id IN (SELECT value FROM json_each(?))" : "COALESCE(m.reason, '') NOT LIKE 'wikipedia lead%'"} ORDER BY b.rating DESC LIMIT ?`)
    .all(...(opts.ids ? [JSON.stringify(opts.ids)] : []), limit) as { id: number; name: string; t: string }[]; // round 245: ids (the ranked without a picture) are asked again
  const lookup = opts.lookup ?? leadImages;
  const image = opts.image ?? imageFor;
  const save = db.prepare(`INSERT INTO boxer_media (boxer_id, status, reason, wikidata_id, file_title, thumb_url, page_url, license, license_url, credit, checked_at)
    VALUES (?,?,?,NULL,?,?,?,?,?,?,?) ON CONFLICT(boxer_id) DO UPDATE SET status=excluded.status, reason=excluded.reason, file_title=excluded.file_title, thumb_url=excluded.thumb_url,
    page_url=excluded.page_url, license=excluded.license, license_url=excluded.license_url, credit=excluded.credit, checked_at=excluded.checked_at`);
  const setPhoto = db.prepare("UPDATE boxers SET photo_url = ?, photo_credit = ? WHERE id = ? AND COALESCE(photo_url, '') = ''");
  const s: ResolveSummary = { checked: 0, matched: 0, noMatch: 0, errors: 0 };
  for (let i = 0; i < rows.length; i += 50) {
    const part = rows.slice(i, i + 50);
    let files: Map<string, string>;
    try { files = await lookup(part.map((r) => r.t.replace(/_/g, " "))); } catch (e) { s.errors += part.length; log(`! ${(e as Error).message}`); continue; }
    // the lookups first, then one short write: the database is never held while waiting on the network
    const answers: { r: (typeof part)[number]; file: string | undefined; no: string | undefined; got: Awaited<ReturnType<typeof imageFor>> | null }[] = [];
    for (const r of part) {
      const file = files.get(r.t.replace(/_/g, " "));
      const no = file ? refused.get(file.replace(/_/g, " ")) ?? doubtfulLead(file) ?? undefined : undefined;
      let got: Awaited<ReturnType<typeof imageFor>> | null = null;
      try { got = file && !no ? await image(file) : null; } catch (e) { s.errors++; log(`! ${r.name}: ${(e as Error).message}`); continue; }
      answers.push({ r, file, no, got });
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const { r, file, no, got } of answers) {
        s.checked++;
        const now = new Date().toISOString();
        if (got && !("reject" in got)) {
          save.run(r.id, "matched", "wikipedia lead: the article's own free picture", got.fileTitle, got.thumbUrl, got.pageUrl, got.license, got.licenseUrl, got.credit, now);
          setPhoto.run(got.thumbUrl, JSON.stringify({ text: got.credit, license: got.license, licenseUrl: got.licenseUrl, pageUrl: got.pageUrl, source: "Wikimedia Commons" }), r.id);
          s.matched++; log(`✓ ${r.name} → ${got.fileTitle} (${got.license})`);
        } else {
          save.run(r.id, "no_match", `wikipedia lead: ${no ? (refused.has(file!.replace(/_/g, " ")) ? `refused on review: ${no}` : no) : !file ? "no free picture leads the article" : (got as { reject: string }).reject}`, file ?? null, null, null, null, null, null, now);
          s.noMatch++;
        }
      }
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }
  return s;
}

/**
 * Round 245: a lead picture whose file name says it is not a photo of the fighter alone: two people ("Vergil_Ortiz_Jr_and_Cris_Cyborg", "X vs Y") or not a
 * photograph ("Gemälde_Agit_Kabayel", a painting). Both were taken by the trial run of 2026-12-23; the reason, else null.
 */
const TWO_PEOPLE = new Set(["vs", "v", "versus", "and", "with", "greets", "meets", "against", "und", "y", "et", "contra"]);
const NOT_A_PHOTO = /gem[aä]lde|painting|portrait_by|statue|mural|drawing|caricature|signature|autograph|grave|plaque|poster|stamp|coin|cartoon/i;
export function doubtfulLead(file: string): string | null {
  const words = file.replace(/\.[a-z0-9]+$/i, "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^a-z]+/).filter(Boolean);
  if (words.some((w) => TWO_PEOPLE.has(w))) return "the file name says two people";
  if (NOT_A_PHOTO.test(file)) return "the file name says it is not a photograph";
  return null;
}

/** The free lead picture of each article (by its title as given), from English Wikipedia's PageImages. */
export async function leadImages(titles: string[], lang = "en"): Promise<Map<string, string>> {
  if (!/^[a-z-]{2,12}$/.test(lang)) throw new Error(`not a Wikipedia language: ${lang}`);
  const r = await api<{ query?: { normalized?: { from: string; to: string }[]; redirects?: { from: string; to: string }[]; pages?: { title: string; pageimage?: string }[] } }>(`https://${lang}.wikipedia.org/w/api.php`,
    { action: "query", prop: "pageimages", piprop: "name", pilicense: "free", redirects: "1", titles: titles.join("|") });
  const to = new Map<string, string>();
  for (const p of r.query?.pages ?? []) if (p.pageimage) to.set(p.title, p.pageimage);
  const out = new Map<string, string>();
  const hop = (t: string) => { let x = t; for (const m of [...(r.query?.normalized ?? []), ...(r.query?.redirects ?? [])]) if (m.from === x) x = m.to; return x; };
  for (const t of titles) { const f = to.get(hop(t)); if (f) out.set(t, f); }
  return out;
}

/** Round 242: the languages asked, in order of preference: the first whose article leads with a free picture gives it. */
export const OTHER_LANGS = ["es", "ja", "de", "fr", "it", "pt", "ru", "pl", "nl", "th", "ko", "tl", "id", "uk", "hu", "cs", "sv", "tr", "ro", "ar", "fa", "zh", "vi", "ka", "hy", "kk", "uz", "az", "bg", "sr", "hr", "fi", "da", "no", "he", "ms", "sw", "lt", "lv", "be"];

/** The articles a Wikidata item links to, by language (only the Wikipedias in OTHER_LANGS). */
export async function articlesOf(qids: string[]): Promise<Map<string, Map<string, string>>> {
  const r = await api<{ entities?: Record<string, { sitelinks?: Record<string, { title: string }> }> }>("https://www.wikidata.org/w/api.php", { action: "wbgetentities", ids: qids.join("|"), props: "sitelinks" });
  const out = new Map<string, Map<string, string>>();
  for (const [q, e] of Object.entries(r.entities ?? {})) {
    const m = new Map<string, string>();
    for (const lang of OTHER_LANGS) { const t = e.sitelinks?.[`${lang.replace(/-/g, "_")}wiki`]?.title; if (t) m.set(lang, t); }
    out.set(q, m);
  }
  return out;
}

/**
 * Round 242 (option 3): the free lead picture of the fighter's article in another language, for fighters with a Wikidata item and no photo whose English article
 * (if any) has been looked at already. Many Latin American, Japanese, Thai and European fighters have a Spanish, Japanese, Thai or German article and no English
 * one, or an English one without a picture. The same licence, size and review rules as every Commons file; written at once like the English lead pictures.
 */
export async function resolveOtherWikipediaLeads(db: DatabaseSync, opts: { limit?: number; ids?: number[]; log?: (m: string) => void; articles?: typeof articlesOf; lookup?: (titles: string[], lang: string) => Promise<Map<string, string>>; image?: typeof imageFor; refused?: Map<string, string> } = {}): Promise<ResolveSummary> {
  const { limit = 5000, log = () => {} } = opts;
  const refused = opts.refused ?? refusedPhotos();
  const dropped = dropRefusedPhotos(db, refused, log);
  if (dropped) log(`${dropped} photo${dropped === 1 ? "" : "s"} refused on review taken away`);
  const rows = db.prepare(`SELECT b.id, b.name, b.wikidata_id q FROM boxers b LEFT JOIN boxer_media m ON m.boxer_id = b.id
    WHERE COALESCE(b.photo_url, '') = '' AND COALESCE(b.wikidata_id, '') <> '' AND ${opts.ids ? "b.id IN (SELECT value FROM json_each(?))" : `COALESCE(m.reason, '') NOT LIKE 'wikipedia lead (other languages)%'
      AND (COALESCE(b.wikipedia_title, '') = '' OR COALESCE(m.reason, '') LIKE 'wikipedia lead:%')`} ORDER BY b.rating DESC LIMIT ?`).all(...(opts.ids ? [JSON.stringify(opts.ids)] : []), limit) as { id: number; name: string; q: string }[];
  const articles = opts.articles ?? articlesOf, lookup = opts.lookup ?? leadImages, image = opts.image ?? imageFor;
  const save = db.prepare(`INSERT INTO boxer_media (boxer_id, status, reason, wikidata_id, file_title, thumb_url, page_url, license, license_url, credit, checked_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(boxer_id) DO UPDATE SET status=excluded.status, reason=excluded.reason, wikidata_id=excluded.wikidata_id, file_title=excluded.file_title,
    thumb_url=excluded.thumb_url, page_url=excluded.page_url, license=excluded.license, license_url=excluded.license_url, credit=excluded.credit, checked_at=excluded.checked_at`);
  const setPhoto = db.prepare("UPDATE boxers SET photo_url = ?, photo_credit = ? WHERE id = ? AND COALESCE(photo_url, '') = ''");
  const s: ResolveSummary = { checked: 0, matched: 0, noMatch: 0, errors: 0 };
  for (let i = 0; i < rows.length; i += 50) {
    const part = rows.slice(i, i + 50);
    let links: Map<string, Map<string, string>>;
    try { links = await articles(part.map((r) => r.q)); } catch (e) { s.errors += part.length; log(`! ${(e as Error).message}`); continue; }
    // one request per language for the whole part: the lead pictures of every article in it
    const leads = new Map<string, Map<string, string>>();
    for (const lang of OTHER_LANGS) {
      const titles = [...new Set(part.map((r) => links.get(r.q)?.get(lang)).filter((t): t is string => !!t))];
      if (!titles.length) continue;
      try { leads.set(lang, await lookup(titles, lang)); } catch (e) { log(`! ${lang}: ${(e as Error).message}`); }
    }
    const answers: { r: (typeof part)[number]; lang?: string; file?: string; why: string; got: Awaited<ReturnType<typeof imageFor>> | null }[] = [];
    for (const r of part) {
      const mine = links.get(r.q);
      if (!mine?.size) { answers.push({ r, why: "no article in another language", got: null }); continue; }
      let pick: { lang: string; file: string } | null = null, why = "no free picture leads any of its articles";
      for (const lang of OTHER_LANGS) {
        const t = mine.get(lang), file = t ? leads.get(lang)?.get(t) : undefined;
        if (!file) continue;
        const no = refused.get(file.replace(/_/g, " "));
        if (no) { why = `refused on review: ${no}`; continue; }
        const doubt = doubtfulLead(file); // round 245
        if (doubt) { why = doubt; continue; }
        pick = { lang, file }; break;
      }
      if (!pick) { answers.push({ r, why, got: null }); continue; }
      try { answers.push({ r, ...pick, why: "", got: await image(pick.file) }); } catch (e) { s.errors++; log(`! ${r.name}: ${(e as Error).message}`); }
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const { r, lang, file, why, got } of answers) {
        s.checked++;
        const now = new Date().toISOString();
        if (got && !("reject" in got)) {
          save.run(r.id, "matched", `wikipedia lead (other languages): the ${lang} article's own free picture`, r.q, got.fileTitle, got.thumbUrl, got.pageUrl, got.license, got.licenseUrl, got.credit, now);
          setPhoto.run(got.thumbUrl, JSON.stringify({ text: got.credit, license: got.license, licenseUrl: got.licenseUrl, pageUrl: got.pageUrl, source: "Wikimedia Commons" }), r.id);
          s.matched++; log(`✓ ${r.name} → ${got.fileTitle} (${lang}, ${got.license})`);
        } else {
          save.run(r.id, "no_match", `wikipedia lead (other languages): ${got ? (got as { reject: string }).reject : why}`, r.q, file ?? null, null, null, null, null, null, now);
          s.noMatch++;
        }
      }
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }
  return s;
}

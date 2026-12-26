import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { readHeld } from "../watch/fights";
import { heldBoxer, nameIndex } from "../watch/fixtures";
import { headshotFromCategory, type Outcome } from "../media/wikimedia";
import { aloneInName } from "../media/ranked";
import { refusedPhotos } from "../media/resolve";
import { photosDir, type Found } from "./web";

/**
 * Round 274 (the owner's option 4, 2026-12-26): free pictures from the fighter's own Wikimedia Commons category, for fighters who are not ranked. The
 * ranked ones are asked this way already (`media:resolve -- --ranked`, round 245) and every fighter's Wikidata image and Wikipedia lead pictures are asked
 * by the other media:resolve runs; what was left is the category of the many active fighters outside the top 25. Asked a few at a time inside the nightly
 * pictures run (`webPhotosSource`), highest rated first: a fighter we hold who fought in the last four years, linked to a Wikidata item, with no photo, not
 * asked in the last RECHECK_DAYS. A file is taken only when its name is about the fighter alone (`aloneInName`) and under a free licence (`imageFor`).
 * Unlike the other Commons pictures, these are not put on at once: each is saved shrunk like a promoter's picture and waits in the queue (the "Commons
 * category pictures" group), because a category holds fight photos with two people in them as often as portraits.
 */
export const COMMONS_PER_NIGHT = 40;
export const RECHECK_DAYS = 45;
export const askedFile = (dir = photosDir()) => path.join(dir, "commons-asked.json");

type Asked = Record<string, { at: string; result: string }>;
export function readAsked(file = askedFile()): Asked {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) as Asked; } catch { return {}; }
}
function writeAsked(file: string, a: Asked) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(a)}\n`);
  fs.renameSync(tmp, file);
}

export interface CommonsDeps { byCategory?: (qid: string, name: string) => Promise<Outcome>; limit?: number; today?: string; file?: string; refused?: Map<string, string>; log?: (m: string) => void; contact?: string; /** false for a dry run: nothing written down, so the same fighters are asked next time */ record?: boolean }

/** The fighters to ask tonight, in order: held and recent (as every picture proposal needs), with a Wikidata item, no photo, not asked lately. */
export function commonsPicks(main: DatabaseSync, asked: Asked, opts: { limit?: number; today?: string } = {}): { id: number; ext: string; name: string; qid: string }[] {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const cutoff = Date.parse(today) - RECHECK_DAYS * 86400000;
  const held = readHeld(main), idx = nameIndex(held);
  const rows = main.prepare("SELECT id, external_id ext, name, wikidata_id q FROM boxers WHERE COALESCE(photo_url, '') = '' AND COALESCE(wikidata_id, '') <> '' AND external_id IS NOT NULL ORDER BY rating DESC").all() as { id: number; ext: string; name: string; q: string }[];
  const out: { id: number; ext: string; name: string; qid: string }[] = [];
  for (const r of rows) {
    if (out.length >= (opts.limit ?? COMMONS_PER_NIGHT)) break;
    const a = asked[r.ext];
    if (a && Date.parse(a.at) > cutoff) continue;
    if (heldBoxer(held, r.name, today, idx)?.id !== r.id) continue; // not recent, or a name another fighter shares: photoChanges would refuse it anyway
    out.push({ id: r.id, ext: r.ext, name: r.name, qid: r.q });
  }
  return out;
}

/** Tonight's Commons category pictures, as Found for photoChanges; every fighter asked is written down (found or not) so the next nights ask others. */
export async function commonsCandidates(main: DatabaseSync, deps: CommonsDeps = {}): Promise<{ found: Found[]; asked: number; skipped?: string }> {
  const contact = deps.contact ?? process.env.WIKIMEDIA_CONTACT ?? "";
  if (!deps.byCategory && !contact.trim()) return { found: [], asked: 0, skipped: "Commons categories not asked: WIKIMEDIA_CONTACT is not set" };
  const file = deps.file ?? askedFile();
  const asked = readAsked(file);
  const picks = commonsPicks(main, asked, { limit: deps.limit, today: deps.today });
  const byCategory = deps.byCategory ?? ((q: string, n: string) => headshotFromCategory(q, n, aloneInName));
  const refused = deps.refused ?? refusedPhotos();
  const now = deps.today ? `${deps.today}T00:00:00.000Z` : new Date().toISOString();
  const found: Found[] = [];
  let n = 0;
  try {
    for (const p of picks) {
      let r: Outcome;
      try { r = await byCategory(p.qid, p.name); } catch (e) { deps.log?.(`! Commons ${p.name}: ${(e as Error).message}`); if (/WIKIMEDIA_CONTACT/.test((e as Error).message)) break; continue; }
      n++;
      if (r.status === "matched" && refused.has(r.match.fileTitle.replace(/_/g, " "))) { asked[p.ext] = { at: now, result: `${r.match.fileTitle} refused on review` }; continue; }
      if (r.status !== "matched") { asked[p.ext] = { at: now, result: r.reason.slice(0, 200) }; continue; }
      asked[p.ext] = { at: now, result: `found ${r.match.fileTitle}` };
      found.push({ name: p.name, imageUrl: r.match.thumbUrl, pageUrl: r.match.pageUrl, credit: r.match.credit, kind: "commons", license: r.match.license, licenseUrl: r.match.licenseUrl });
    }
  } finally { if (deps.record !== false) writeAsked(file, asked); }
  deps.log?.(`Commons categories: asked ${n}, ${found.length} picture(s) found`);
  return { found, asked: n };
}

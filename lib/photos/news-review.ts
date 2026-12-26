import type { DatabaseSync } from "node:sqlite";
import { CREDIT_SOURCE, WEB_PHOTOS_SOURCE_ID } from "./web";

/**
 * Round 271 (the owner, 2026-12-25: Liam Paro's page showed a picture of someone else, from a news story about Bill Haney; "any other instances need to be
 * corrected"; chose "the list first"). A news story's picture shows whoever the story is about, which need not be the one fighter its headline names, so news
 * pictures are no longer proposed (lib/photos/web.ts), and the ones already on fighters' pages are listed for the owner to keep or remove.
 */
export interface NewsPhoto { slug: string; name: string; ext: string | null; outlet: string; pageUrl: string; headline: string | null; picture: string }

const NEWS_LIKE = `%"source":"${CREDIT_SOURCE.news}"%`;

/** Every fighter whose photo came from a news story's picture, by name. */
export function listNewsPhotos(main: DatabaseSync): NewsPhoto[] {
  const rows = main.prepare("SELECT slug, name, external_id ext, photo_url, photo_credit FROM boxers WHERE photo_credit LIKE ? ORDER BY name").all(NEWS_LIKE) as { slug: string; name: string; ext: string | null; photo_url: string; photo_credit: string }[];
  let head: ReturnType<DatabaseSync["prepare"]> | null = null;
  try { head = main.prepare("SELECT title FROM news_items WHERE url = ? LIMIT 1"); } catch { /* a database without the news table */ }
  return rows.map((r) => {
    const c = JSON.parse(r.photo_credit) as { text?: string; pageUrl?: string };
    const pageUrl = c.pageUrl ?? "";
    const headline = (head && pageUrl ? (head.get(pageUrl) as { title: string } | undefined)?.title : undefined) ?? null;
    return { slug: r.slug, name: r.name, ext: r.ext, outlet: c.text ?? "", pageUrl, headline, picture: r.photo_url };
  });
}

/**
 * Takes the news picture off each fighter named (by slug), leaving them with no photo, and marks the approved proposal behind it rejected, so a reload
 * (scripts/watch.ts, replayPhotos) does not put it back and the same picture is never proposed again. A slug whose photo is not from a news story is left alone.
 */
export function removeNewsPhotos(main: DatabaseSync, acc: DatabaseSync | null, slugs: string[], now = new Date().toISOString()): { removed: string[]; notNews: string[] } {
  const out = { removed: [] as string[], notNews: [] as string[] };
  const list = new Map(listNewsPhotos(main).map((p) => [p.slug, p]));
  const clear = main.prepare("UPDATE boxers SET photo_url = NULL, photo_credit = NULL WHERE slug = ? AND photo_credit LIKE ?");
  const props = acc?.prepare("SELECT id, evidence_json FROM proposals WHERE source = ? AND kind = 'photo_found' AND status = 'approved'").all(WEB_PHOTOS_SOURCE_ID) as { id: number; evidence_json: string | null }[] | undefined;
  const reject = acc?.prepare("UPDATE proposals SET status = 'rejected', decided_at = ?, note = ? WHERE id = ?");
  for (const slug of [...new Set(slugs)]) {
    const p = list.get(slug);
    if (!p || Number(clear.run(slug, NEWS_LIKE).changes) === 0) { out.notNews.push(slug); continue; }
    out.removed.push(slug);
    for (const r of props ?? []) {
      const a = (JSON.parse(r.evidence_json ?? "{}") as { apply?: { ext?: string; kind?: string } }).apply;
      if (a?.kind === "news" && p.ext && a.ext === p.ext) reject!.run(now, "removed by photos:news (round 271): the news picture may show someone else", r.id);
    }
  }
  return out;
}

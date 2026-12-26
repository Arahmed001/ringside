import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { applyPhoto, CREDIT_SOURCE, photosDir, pictureWarnings, WEB_PHOTOS_SOURCE_ID } from "./web";

/**
 * Round 272 (the owner, options 2 and 3). The pictures that came from the web (promoters', sanctioning bodies' and, until round 271, news stories'), listed
 * for the owner to look at, with what the data says against each one first; removed the way round 271 removed news pictures (the approval marked rejected, so a
 * reload does not put the picture back); and put back again (`restoreWebPhotos`) when one was removed by mistake. The picture files stay on the volume when a
 * picture is removed, which is what makes putting one back possible.
 */
export type WebKind = keyof typeof CREDIT_SOURCE;
export const WEB_KINDS = Object.keys(CREDIT_SOURCE) as WebKind[];
const kindOfSource = (source: string | undefined): WebKind | null => (WEB_KINDS.find((k) => CREDIT_SOURCE[k] === source) ?? null);

export interface WebPhoto {
  slug: string; name: string; ext: string | null; kind: WebKind;
  /** who the credit names (Top Rank, WBA, Boxing News 24) */
  outlet: string; pageUrl: string; picture: string;
  /** from the approval behind it, when the accounts database is given: the picture's own address and the name the page gave */
  imageUrl: string | null; nameRead: string | null; headline: string | null;
  /** what the data says against the picture, for the owner to look at first; empty when nothing does */
  warnings: string[];
}

interface Approval { id: number; ext: string; file: string; kind: string; imageUrl: string | null; nameRead: string | null; headline: string | null; note: string | null; decidedAt: string | null; status: string }
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();
/** Words a picture's file name often holds that are also somebody's surname; they say nothing about whose picture it is. */
const FILE_WORDS = new Set(["boxing", "boxer", "fight", "fighter", "night", "day", "photo", "official", "press", "new", "main", "event", "card", "king", "young", "love", "white", "black", "gold", "golden", "rose", "may", "june", "march", "august", "head", "shot", "media", "team", "world", "title", "belt", "ring", "sport", "sports", "promo", "profile", "image", "picture", "web", "large", "small", "final", "edit", "copy", "png", "jpg", "jpeg", "webp", "scaled", "crop", "cropped"]);

function approvals(acc: DatabaseSync | null, statuses: string[]): Approval[] {
  if (!acc) return [];
  const rows = acc.prepare(`SELECT id, evidence_json, note, decided_at, status FROM proposals WHERE source = ? AND kind = 'photo_found' AND status IN (${statuses.map(() => "?").join(",")}) ORDER BY id`).all(WEB_PHOTOS_SOURCE_ID, ...statuses) as { id: number; evidence_json: string | null; note: string | null; decided_at: string | null; status: string }[];
  const out: Approval[] = [];
  for (const r of rows) {
    const e = JSON.parse(r.evidence_json ?? "{}") as { imageUrl?: string | null; nameRead?: string; headline?: string | null; apply?: { ext?: string; file?: string; kind?: string } };
    if (!e.apply?.ext || !e.apply.file) continue;
    out.push({ id: r.id, ext: e.apply.ext, file: e.apply.file, kind: e.apply.kind ?? "promoter", imageUrl: e.imageUrl ?? null, nameRead: e.nameRead ?? null, headline: e.headline ?? null, note: r.note, decidedAt: r.decided_at, status: r.status });
  }
  return out;
}

/** The surnames of fighters who fought in the last four years (a picture named after one of them may be theirs), less the words file names are made of. */
function recentSurnames(main: DatabaseSync, today: string): Set<string> {
  const since = `${Number(today.slice(0, 4)) - 4}${today.slice(4)}`;
  const names = main.prepare("SELECT b.name FROM boxers b WHERE EXISTS (SELECT 1 FROM bouts x JOIN events e ON e.id = x.event_id WHERE (x.red_id = b.id OR x.blue_id = b.id) AND e.date >= ?)").all(since) as { name: string }[];
  const out = new Set<string>();
  for (const { name } of names) { const w = fold(name).split(" ").filter((x) => !/^(jr|sr|ii|iii|iv)$/.test(x)).at(-1); if (w && w.length > 2 && !FILE_WORDS.has(w)) out.add(w); }
  return out;
}

/** Every fighter whose photo came from the web, those with something against them first, then by name. `kind` keeps one source. */
export function listWebPhotos(main: DatabaseSync, acc: DatabaseSync | null, opts: { kind?: WebKind; today?: string } = {}): WebPhoto[] {
  const kinds = opts.kind ? [opts.kind] : WEB_KINDS;
  const rows = main.prepare(`SELECT slug, name, external_id ext, photo_url, photo_credit FROM boxers WHERE photo_url IS NOT NULL AND (${kinds.map(() => "photo_credit LIKE ?").join(" OR ")}) ORDER BY name`)
    .all(...kinds.map((k) => `%"source":"${CREDIT_SOURCE[k]}"%`)) as { slug: string; name: string; ext: string | null; photo_url: string; photo_credit: string }[];
  const byExtFile = new Map<string, Approval>();
  for (const a of approvals(acc, ["approved"])) byExtFile.set(`${a.ext}|${a.file}`, a);
  let head: ReturnType<DatabaseSync["prepare"]> | null = null;
  try { head = main.prepare("SELECT title FROM news_items WHERE url = ? LIMIT 1"); } catch { /* a database without the news table */ }
  const surnames = recentSurnames(main, opts.today ?? new Date().toISOString().slice(0, 10));
  // the same picture on more than one fighter: at most one of them is right
  const usedBy = new Map<string, string[]>();
  const all = main.prepare("SELECT name, photo_url FROM boxers WHERE photo_url LIKE '/api/fighter-photo/%'").all() as { name: string; photo_url: string }[];
  for (const r of all) (usedBy.get(r.photo_url) ?? usedBy.set(r.photo_url, []).get(r.photo_url)!).push(r.name);
  const out: WebPhoto[] = [];
  for (const r of rows) {
    const c = JSON.parse(r.photo_credit) as { text?: string; pageUrl?: string; source?: string };
    const kind = kindOfSource(c.source);
    if (!kind) continue;
    const file = r.photo_url.split("/").pop() ?? "";
    const a = r.ext ? byExtFile.get(`${r.ext}|${file}`) : undefined;
    const pageUrl = c.pageUrl ?? "";
    const headline = a?.headline ?? (kind === "news" && head && pageUrl ? (head.get(pageUrl) as { title: string } | undefined)?.title ?? null : null);
    const warnings: string[] = [];
    if (kind === "news") warnings.push("a news story's picture: it shows whoever the story is about");
    const others = (usedBy.get(r.photo_url) ?? []).filter((n) => n !== r.name);
    if (others.length) warnings.push(`the same picture is on ${others.length === 1 ? "another fighter" : `${others.length} other fighters`} (${others.slice(0, 3).join(", ")})`);
    if (a?.nameRead && fold(a.nameRead) !== fold(r.name)) warnings.push(`the page named them "${a.nameRead}"`);
    if (/goldenboy\.com\/the-event\//.test(pageUrl)) warnings.push("from a fight card's page, where both corners' pictures sit side by side");
    warnings.push(...pictureWarnings(a?.imageUrl ?? null, r.name, surnames));
    if (acc && !a) warnings.push("no approval found for this picture (put on by hand, or its approval was changed)");
    out.push({ slug: r.slug, name: r.name, ext: r.ext, kind, outlet: c.text ?? "", pageUrl, picture: r.photo_url, imageUrl: a?.imageUrl ?? null, nameRead: a?.nameRead ?? null, headline, warnings });
  }
  return out.sort((x, y) => Number(y.warnings.length > 0) - Number(x.warnings.length > 0) || x.name.localeCompare(y.name, "en"));
}

const REMOVED_NOTE = "removed by";
/**
 * Takes the web picture off each fighter named (by slug), leaving them with no photo, and marks the approval behind it rejected, so a reload (scripts/watch.ts,
 * replayPhotos) does not put it back and the same picture is never proposed again. A slug with no web picture (or none of `kind`, when given) is left alone.
 */
export function removeWebPhotos(main: DatabaseSync, acc: DatabaseSync | null, slugs: string[], opts: { kind?: WebKind; by: string; now?: string }): { removed: string[]; notListed: string[] } {
  const now = opts.now ?? new Date().toISOString();
  const out = { removed: [] as string[], notListed: [] as string[] };
  const list = new Map(listWebPhotos(main, null, { kind: opts.kind }).map((p) => [p.slug, p]));
  const clear = main.prepare("UPDATE boxers SET photo_url = NULL, photo_credit = NULL WHERE slug = ? AND photo_url = ?");
  const open = approvals(acc, ["approved"]);
  const reject = acc?.prepare("UPDATE proposals SET status = 'rejected', decided_at = ?, note = ? WHERE id = ?");
  const log = acc?.prepare("INSERT INTO audit (at, actor, action, target, detail) VALUES (?,?,?,?,?)");
  for (const slug of [...new Set(slugs)]) {
    const p = list.get(slug);
    if (!p || Number(clear.run(slug, p.picture).changes) === 0) { out.notListed.push(slug); continue; }
    out.removed.push(slug);
    const file = p.picture.split("/").pop();
    for (const a of open) if (p.ext && a.ext === p.ext && a.file === file) reject!.run(now, `${REMOVED_NOTE} ${opts.by} (${now.slice(0, 10)}): the picture may show someone else`, a.id);
    log?.run(now, null, "photo.remove", `boxer:${slug}`, JSON.stringify({ by: opts.by, kind: p.kind, picture: p.picture }));
  }
  return out;
}

export interface RemovedPhoto { slug: string; name: string; ext: string; kind: WebKind; picture: string; removedAt: string | null; note: string; proposalId: number; fileThere: boolean; hasPhotoNow: boolean }

/** The web pictures removed from fighters by photos:news or photos:list (newest first), with whether each could go back. */
export function listRemovedPhotos(main: DatabaseSync, acc: DatabaseSync, opts: { kind?: WebKind; dir?: string } = {}): RemovedPhoto[] {
  const dir = opts.dir ?? photosDir();
  const boxer = main.prepare("SELECT slug, name, COALESCE(photo_url, '') p FROM boxers WHERE external_id = ?");
  const seen = new Set<string>();
  const out: RemovedPhoto[] = [];
  for (const a of approvals(acc, ["rejected"]).reverse()) {
    if (!a.note?.startsWith(REMOVED_NOTE) || (opts.kind && a.kind !== opts.kind) || seen.has(a.ext)) continue;
    const b = boxer.get(a.ext) as { slug: string; name: string; p: string } | undefined;
    if (!b) continue;
    seen.add(a.ext);
    out.push({ slug: b.slug, name: b.name, ext: a.ext, kind: (WEB_KINDS as string[]).includes(a.kind) ? (a.kind as WebKind) : "promoter", picture: `/api/fighter-photo/${a.file}`, removedAt: a.decidedAt, note: a.note, proposalId: a.id, fileThere: fs.existsSync(path.join(dir, a.file)), hasPhotoNow: !!b.p });
  }
  return out.sort((x, y) => (y.removedAt ?? "").localeCompare(x.removedAt ?? ""));
}

/**
 * Puts a removed web picture back on each fighter named: the approval goes back to approved (so a reload keeps it) and the picture is applied as it was. A fighter
 * who has another photo by now, or whose picture file is gone, is left as they are and said so.
 */
export function restoreWebPhotos(main: DatabaseSync, acc: DatabaseSync, slugs: string[], opts: { by: string; now?: string; dir?: string } = { by: "photos:list" }): { restored: string[]; notRemoved: string[]; hasPhoto: string[]; fileGone: string[] } {
  const now = opts.now ?? new Date().toISOString();
  const dir = opts.dir ?? photosDir();
  const out = { restored: [] as string[], notRemoved: [] as string[], hasPhoto: [] as string[], fileGone: [] as string[] };
  const removed = new Map(listRemovedPhotos(main, acc, { dir }).map((r) => [r.slug, r]));
  const evidence = acc.prepare("SELECT kind, evidence_json FROM proposals WHERE id = ?");
  const approve = acc.prepare("UPDATE proposals SET status = 'approved', decided_at = ?, note = ? WHERE id = ? AND status = 'rejected'");
  const log = acc.prepare("INSERT INTO audit (at, actor, action, target, detail) VALUES (?,?,?,?,?)");
  for (const slug of [...new Set(slugs)]) {
    const r = removed.get(slug);
    if (!r) { out.notRemoved.push(slug); continue; }
    if (r.hasPhotoNow) { out.hasPhoto.push(slug); continue; }
    if (!r.fileThere) { out.fileGone.push(slug); continue; }
    const p = evidence.get(r.proposalId) as { kind: string; evidence_json: string | null };
    const res = applyPhoto(main, { kind: p.kind, evidence: JSON.parse(p.evidence_json ?? "{}") }, dir);
    if (!res.ok) { (res.error === "stale" ? out.hasPhoto : out.fileGone).push(slug); continue; }
    approve.run(now, `put back by ${opts.by} (${now.slice(0, 10)}) after it was removed`, r.proposalId);
    log.run(now, null, "photo.restore", `boxer:${slug}`, JSON.stringify({ by: opts.by, kind: r.kind, picture: r.picture }));
    out.restored.push(slug);
  }
  return out;
}

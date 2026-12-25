import fs from "node:fs";
import { alsoIn } from "../other-wikis";
import type { DatabaseSync } from "node:sqlite";
import { aboutThisFight, fightArticleFiles } from "../rtd-check";
import { ringNamesOf } from "../fight-infobox";
import { slugify } from "../slug";
import { reconcile, refreshEvidence } from "./proposals";
import type { ApplyOutcome, Change, WatchContext, WatchResult, WatchSource } from "./types";

/**
 * Round 257 (the owner's option 5): the referee of a fight the site holds, from the fight's own Wikipedia article: the summary box's `referee` field, or a
 * sentence that links the referee by name ("referee [[Kenny Bayless]] stopped the fight"). The vendor's feed carries no officials for most fights, so a held
 * fight with no referee is proposed (an administrator approves; approving adds the person, if the site does not know them, and the referee); one whose held
 * referee is another person is listed on the Retirement rounds page. An article naming two referees (a rematch told beside it) gives none.
 */
export const REFEREE_SOURCE_ID = "wikipedia:referee";
/** Where a referee the site did not know comes from: the people of the trainers' reader use the same form ("wikipedia:<slug>"). */
const PERSON_PREFIX = "wikipedia:";

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim();
/** "Mark Nelson (boxing referee)" -> Mark Nelson; a piped link's shown words win. */
const nameOf = (target: string, shown?: string) => (shown ?? target).replace(/\s*\([^)]*\)\s*$/, "").replace(/\s+/g, " ").trim();
const LINK = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g;
/** The prose's sentences with their links kept (the shared reader turns links into plain words, and the referee is known by the link). */
const linkedSentences = (w: string) => w.replace(/<ref[^>]*\/>|<ref[^>]*>[\s\S]*?<\/ref>|<!--[\s\S]*?-->/gi, "").split("\n")
  .filter((l) => !/^\s*[|!{}=*#:;]/.test(l)).join(" ").split(/(?<=[.!?])\s+(?=[A-Z"“[])/).map((x) => x.trim()).filter((x) => x.length > 15 && x.length < 700);

/** The referee an article names, with the words it was read from: the box's field first, else the linked names after "referee" in its prose. */
export function refereeIn(wikitext: string): { name: string; article: string | null; words: string } | null {
  const box = /\|\s*referee\s*=\s*([^\n]*)/i.exec(wikitext)?.[1]?.replace(/<ref[^>]*\/>|<ref[^>]*>[\s\S]*?<\/ref>|<!--[\s\S]*?-->/gi, "").trim();
  if (box) {
    const links = [...box.matchAll(LINK)];
    if (links.length === 1) return { name: nameOf(links[0][1], links[0][2]), article: links[0][1].trim(), words: `referee: ${nameOf(links[0][1], links[0][2])}` };
    const plain = box.replace(/\{\{[^}]*\}\}|'{2,}/g, "").trim();
    if (!links.length && /^[\p{L}.'’ -]{4,60}$/u.test(plain) && !/\band\b/i.test(plain)) return { name: plain, article: null, words: `referee: ${plain}` };
    return null; // two names, or something else: not read
  }
  const found = new Map<string, { name: string; article: string; words: string }>();
  for (const s of linkedSentences(wikitext)) {
    if (/\b(?:rematch|first (?:fight|bout|meeting)|previous|earlier|amateur)\b/i.test(s)) continue;
    for (const m of s.matchAll(/\breferee\s+(?:was\s+)?\[\[([^\]|#]+)(?:\|([^\]]+))?\]\]/gi)) {
      const name = nameOf(m[1], m[2]);
      if (!found.has(fold(name))) found.set(fold(name), { name, article: m[1].trim(), words: s.replace(LINK, (_x, a: string, b?: string) => b ?? a).slice(0, 300) });
    }
  }
  return found.size === 1 ? [...found.values()][0] : null;
}

interface Row { id: number; date: string; red: string; blue: string; nth: number; held: string | null }
const NTH = `(SELECT COUNT(*) FROM bouts p JOIN events pe ON pe.id = p.event_id WHERE ((p.red_id = b.red_id AND p.blue_id = b.blue_id) OR (p.red_id = b.blue_id AND p.blue_id = b.red_id)) AND COALESCE(p.status, '') <> 'cancelled' AND (pe.date < e.date OR (pe.date = e.date AND p.id <= b.id)))`;

export interface RefereeFinding { boutId: number; date: string; red: string; blue: string; held: string; says: string; name: string; personArticle: string | null; sentence: string; article: string; url: string; /** round 265 (option 2): the other Wikipedias' fight articles naming a referee */ others?: import("../other-wikis").OtherVote[] }
export interface RefereeRun { missing: RefereeFinding[]; agree: RefereeFinding[]; differ: RefereeFinding[] }

/** Reads every finished fight the site holds that has an article about it in the cache. */
export function readReferees(main: DatabaseSync, cacheDir: string): RefereeRun {
  const out: RefereeRun = { missing: [], agree: [], differ: [] };
  const rows = main.prepare(`SELECT b.id, e.date, r.name red, u.name blue, ${NTH} nth,
      (SELECT pp.name FROM officials o JOIN people pp ON pp.id = o.person_id WHERE o.bout_id = b.id AND o.role = 'referee' LIMIT 1) held
    FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id
    WHERE b.method IS NOT NULL AND COALESCE(b.status, '') <> 'cancelled' AND (r.wikipedia_title IS NOT NULL OR u.wikipedia_title IS NOT NULL) ORDER BY e.date`).all() as unknown as Row[];
  const texts = new Map<string, string | null>();
  const text = (file: string) => { if (!texts.has(file)) { try { texts.set(file, (JSON.parse(fs.readFileSync(file, "utf8")) as { wikitext: string }).wikitext); } catch { texts.set(file, null); } } return texts.get(file)!; };
  for (const b of rows) {
    let hit: { ref: NonNullable<ReturnType<typeof refereeIn>>; article: string } | null = null;
    for (const { file, article } of fightArticleFiles(cacheDir, b.red, b.blue, b.nth)) {
      const w = text(file);
      if (!w || !aboutThisFight(w, b.date, b.red, b.blue, ringNamesOf(main))) continue;
      const ref = refereeIn(w);
      if (ref) { hit = { ref, article }; break; }
    }
    if (!hit) continue;
    const f: RefereeFinding = { boutId: b.id, date: b.date, red: b.red, blue: b.blue, held: b.held ?? "—", says: hit.ref.name, name: hit.ref.name, personArticle: hit.ref.article, sentence: hit.ref.words, article: hit.article, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(hit.article)}` };
    if (!b.held) out.missing.push(f);
    else if (fold(b.held) === fold(hit.ref.name)) out.agree.push(f);
    else out.differ.push(f);
  }
  return out;
}

export function refereeChanges(run: RefereeRun): { changes: Change[]; scope: string[] } {
  const changes = run.missing.map((f): Change => ({
    kind: "referee_added",
    targetKey: `referee|${f.boutId}`,
    label: `${f.red} v ${f.blue}, ${f.date}: referee ${f.name}`,
    old: null,
    new: { referee: f.name },
    evidence: { page: f.article, url: f.url, quote: f.sentence, ...alsoIn(f.others), apply: { boutId: f.boutId, name: f.name, personArticle: f.personArticle } },
  }));
  return { changes, scope: changes.map((c) => c.targetKey) };
}

/** The person of that name the site knows (one only), else a new one from Wikipedia; their id. */
function personFor(main: DatabaseSync, name: string): number {
  const same = main.prepare("SELECT id, name FROM people").all() as { id: number; name: string }[];
  const hits = same.filter((p) => fold(p.name) === fold(name));
  if (hits.length === 1) return hits[0].id;
  const base = slugify(name) || "referee";
  let slug = base;
  for (let i = 2; main.prepare("SELECT 1 x FROM people WHERE slug = ? OR external_id = ?").get(slug, PERSON_PREFIX + slug); i++) slug = `${base}-${i}`;
  return Number((main.prepare("INSERT INTO people (external_id, slug, name) VALUES (?, ?, ?) RETURNING id").get(PERSON_PREFIX + slug, slug, name) as { id: number }).id);
}

/** Adds an approved referee where the fight still has none; refuses (stale) a fight that has gone or has a referee now. */
export function applyReferee(main: DatabaseSync, p: { kind: string; evidence: unknown }): ApplyOutcome {
  const a = (p.evidence as { apply?: { boutId?: number; name?: string } } | null)?.apply;
  if (p.kind !== "referee_added" || !a?.boutId || typeof a.name !== "string" || a.name.trim().length < 3 || a.name.length > 80) return { ok: false, error: "bad_proposal" };
  if (!main.prepare("SELECT 1 x FROM bouts WHERE id = ?").get(a.boutId)) return { ok: false, error: "stale" };
  const held = main.prepare("SELECT pp.name FROM officials o JOIN people pp ON pp.id = o.person_id WHERE o.bout_id = ? AND o.role = 'referee'").get(a.boutId) as { name: string } | undefined;
  if (held) return fold(held.name) === fold(a.name) ? { ok: true, changed: false } : { ok: false, error: "stale" };
  main.prepare("INSERT INTO officials (bout_id, role, person_id, seat) VALUES (?, 'referee', ?, NULL)").run(a.boutId, personFor(main, a.name.trim()));
  return { ok: true, changed: true };
}

/** After a load: approved referees put back where the fight has none (a load replaces a fight's officials when the vendor sends some). */
export function replayReferees(main: DatabaseSync, acc: DatabaseSync): number {
  const rows = acc.prepare("SELECT kind, evidence_json FROM proposals WHERE source = ? AND status = 'approved'").all(REFEREE_SOURCE_ID) as { kind: string; evidence_json: string | null }[];
  let n = 0;
  for (const r of rows) { const x = applyReferee(main, { kind: r.kind, evidence: JSON.parse(r.evidence_json ?? "null") }); if (x.ok && x.changed) n++; }
  return n;
}

export function proposeReferees(acc: DatabaseSync, run: RefereeRun) {
  const { changes } = refereeChanges(run);
  const r = reconcile(acc, REFEREE_SOURCE_ID, changes, () => true);
  refreshEvidence(acc, REFEREE_SOURCE_ID, changes); // round 265: the other Wikipedias' agreement reaches proposals already waiting
  return r;
}

export const refereeSource: WatchSource = {
  id: REFEREE_SOURCE_ID,
  label: "Wikipedia fight articles (the referee of fights we hold without one)",
  kind: "details",
  terms: "Text CC BY-SA 4.0 (credit Wikipedia, link the article); read from the articles the Monday retirement check has cached. A single unofficial source: shown to the approver as such.",
  enabled: true,
  async run(ctx: WatchContext): Promise<WatchResult> {
    const run = readReferees(ctx.main, ctx.fetch.cacheDir ?? "data/wikipedia-cache");
    const { changes, scope } = refereeChanges(run);
    return { changes, scope, refused: [], compared: run.missing.length + run.agree.length + run.differ.length };
  },
  apply: (main, p) => applyReferee(main, p),
};

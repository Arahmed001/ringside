import fs from "node:fs";
import { alsoIn } from "../other-wikis";
import type { DatabaseSync } from "node:sqlite";
import { aboutThisFight, fightArticleFiles } from "../rtd-check";
import { ringNamesOf } from "../fight-infobox";
import { foldName, personFor } from "../people";
import { reconcile, refreshEvidence } from "./proposals";
import type { ApplyOutcome, Change, WatchContext, WatchResult, WatchSource } from "./types";

/**
 * Round 257 (the owner's option 5): the referee of a fight the site holds, from the fight's own Wikipedia article: the summary box's `referee` field, or a
 * sentence that links the referee by name ("referee [[Kenny Bayless]] stopped the fight"). The vendor's feed carries no officials for most fights, so a held
 * fight with no referee is proposed (an administrator approves; approving adds the person, if the site does not know them, and the referee); one whose held
 * referee is another person is listed on the Retirement rounds page. An article naming two referees (a rematch told beside it) gives none.
 */
export const REFEREE_SOURCE_ID = "wikipedia:referee";
const fold = foldName;
/** "Mark Nelson (boxing referee)" -> Mark Nelson; a piped link's shown words win. */
const nameOf = (target: string, shown?: string) => (shown ?? target).replace(/\s*\([^)]*\)\s*$/, "").replace(/\s+/g, " ").trim();
const LINK = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g;
/** The prose's sentences with their links kept (the shared reader turns links into plain words, and the referee is known by the link). */
const linkedSentences = (w: string) => w.replace(/<ref[^>]*\/>|<ref[^>]*>[\s\S]*?<\/ref>|<!--[\s\S]*?-->/gi, "").split("\n")
  .filter((l) => !/^\s*[|!{}=*#:;]/.test(l)).join(" ").split(/(?<=[.!?])\s+(?=[A-Z"“[])/).map((x) => x.trim()).filter((x) => x.length > 15 && x.length < 700);

const SUFFIX = /\b(jr|sr|ii|iii|iv)\b/;
/** One person's name written with or without "Jr." or "Sr."; two different ones (Arthur Mercante Sr. and Jr.) are two people. */
const samePerson = (a: string, b: string) => {
  const [x, y] = [fold(a), fold(b)], [i, j] = [SUFFIX.exec(x)?.[1], SUFFIX.exec(y)?.[1]];
  const bare = (v: string) => v.replace(SUFFIX, "").replace(/\s+/g, " ").trim();
  return bare(x) === bare(y) && (!i || !j || i === j);
};
/** Round 347: the referee Wikipedia files the fight under ("Category:Boxing matches refereed by Mills Lane"); null when there is none, or two. */
export function refereeCategory(wikitext: string): { name: string; article: string } | null {
  const found = new Set([...wikitext.matchAll(/\[\[\s*Category\s*:\s*Boxing matches refereed by ([^\]|]+)/gi)].map((m) => m[1].trim()));
  if (found.size !== 1) return null;
  const article = [...found][0];
  return { name: nameOf(article), article };
}
const lastName = (n: string) => fold(n).split(" ").filter((w) => !/^(jr|sr|ii|iii|iv)$/.test(w)).pop() ?? "";
/** Round 347: the article without the parts under a heading that names another fight (an undercard's "Chávez vs. Aguilar"), down to the next heading of its level. */
export function withoutOtherFights(wikitext: string, names: string[]): string {
  let skip = 0;
  return wikitext.split("\n").filter((line) => {
    const h = /^(={2,6})\s*(.+?)\s*\1\s*$/.exec(line);
    if (h) {
      const level = h[1].length;
      if (skip && level <= skip) skip = 0;
      if (!skip && /\bvs?\b\.?\s/i.test(h[2])) { const t = ` ${fold(h[2])} `; if (!names.some((n) => t.includes(` ${lastName(n)} `))) skip = level; }
    }
    return !skip;
  }).join("\n");
}

/**
 * The referee an article names, with the words it was read from: the box's field first, then the category it is filed under (round 347), else the linked
 * names after "referee" in its prose. `names` are the two fighters: a part of the article about another fight is then not read.
 *
 * Round 347: eight of the 127 referees approved on production were another fight's: the sentence told of the undercard (Nunn v Córdoba's Mills Lane for
 * Camacho v Chávez) or of a fighter's earlier fight (Mike Weaver's Joey Curtis for Dokes v Coetzee). The category is about this fight alone.
 */
export function refereeIn(wikitext: string, names: string[] = []): { name: string; article: string | null; words: string } | null {
  const box = /\|\s*referee\s*=\s*([^\n]*)/i.exec(wikitext)?.[1]?.replace(/<ref[^>]*\/>|<ref[^>]*>[\s\S]*?<\/ref>|<!--[\s\S]*?-->/gi, "").trim();
  if (box) {
    const links = [...box.matchAll(LINK)];
    if (links.length === 1) return { name: nameOf(links[0][1], links[0][2]), article: links[0][1].trim(), words: `referee: ${nameOf(links[0][1], links[0][2])}` };
    const plain = box.replace(/\{\{[^}]*\}\}|'{2,}/g, "").trim();
    if (!links.length && /^[\p{L}.'’ -]{4,60}$/u.test(plain) && !/\band\b/i.test(plain)) return { name: plain, article: null, words: `referee: ${plain}` };
    return null; // two names, or something else: not read
  }
  const filed = refereeCategory(wikitext);
  const found = new Map<string, { name: string; article: string; words: string }>();
  for (const s of linkedSentences(names.length ? withoutOtherFights(wikitext, names) : wikitext)) {
    if (/\b(?:rematch|first (?:fight|bout|meeting)|previous|earlier|amateur)\b/i.test(s)) continue;
    for (const m of s.matchAll(/\breferee\s+(?:was\s+)?\[\[([^\]|#]+)(?:\|([^\]]+))?\]\]/gi)) {
      const name = nameOf(m[1], m[2]);
      if (!found.has(fold(name))) found.set(fold(name), { name, article: m[1].trim(), words: s.replace(LINK, (_x, a: string, b?: string) => b ?? a).slice(0, 300) });
    }
  }
  if (filed) return [...found.values()].find((f) => samePerson(f.name, filed.name)) ?? { ...filed, words: `Category: Boxing matches refereed by ${filed.article}` };
  return found.size === 1 ? [...found.values()][0] : null;
}

interface Row { id: number; date: string; red: string; blue: string; ext: string | null; nth: number; held: string | null }
const NTH = `(SELECT COUNT(*) FROM bouts p JOIN events pe ON pe.id = p.event_id WHERE ((p.red_id = b.red_id AND p.blue_id = b.blue_id) OR (p.red_id = b.blue_id AND p.blue_id = b.red_id)) AND COALESCE(p.status, '') <> 'cancelled' AND (pe.date < e.date OR (pe.date = e.date AND p.id <= b.id)))`;

export interface RefereeFinding { boutId: number; /** round 347: the fight's own id, which a load from scratch keeps */ ext?: string | null; date: string; red: string; blue: string; held: string; says: string; name: string; personArticle: string | null; sentence: string; article: string; url: string; /** round 265 (option 2): the other Wikipedias' fight articles naming a referee */ others?: import("../other-wikis").OtherVote[] }
export interface RefereeRun { missing: RefereeFinding[]; agree: RefereeFinding[]; differ: RefereeFinding[] }

/** Reads every finished fight the site holds that has an article about it in the cache. */
export function readReferees(main: DatabaseSync, cacheDir: string): RefereeRun {
  const out: RefereeRun = { missing: [], agree: [], differ: [] };
  const rows = main.prepare(`SELECT b.id, b.external_id ext, e.date, r.name red, u.name blue, ${NTH} nth,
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
      const ref = refereeIn(w, [b.red, b.blue]);
      if (ref) { hit = { ref, article }; break; }
    }
    if (!hit) continue;
    const f: RefereeFinding = { boutId: b.id, ext: b.ext, date: b.date, red: b.red, blue: b.blue, held: b.held ?? "—", says: hit.ref.name, name: hit.ref.name, personArticle: hit.ref.article, sentence: hit.ref.words, article: hit.article, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(hit.article)}` };
    if (!b.held) out.missing.push(f);
    else if (samePerson(b.held, hit.ref.name)) out.agree.push(f);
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
    evidence: { page: f.article, url: f.url, quote: f.sentence, ...alsoIn(f.others), apply: { boutId: f.boutId, ...(f.ext ? { ext: f.ext } : {}), name: f.name, personArticle: f.personArticle } },
  }));
  return { changes, scope: changes.map((c) => c.targetKey) };
}

/**
 * Adds an approved referee where the fight still has none; refuses (stale) a fight that has gone or has a referee now. Round 347: the fight is found by its own
 * id where the proposal keeps it; an older one has only the row's number, which a load from scratch may give to another fight, so both surnames must stand in its label.
 */
export function applyReferee(main: DatabaseSync, p: { kind: string; label?: string; evidence: unknown }): ApplyOutcome {
  const a = (p.evidence as { apply?: { boutId?: number; ext?: string; name?: string } } | null)?.apply;
  if (p.kind !== "referee_added" || !a?.boutId || typeof a.name !== "string" || a.name.trim().length < 3 || a.name.length > 80) return { ok: false, error: "bad_proposal" };
  const b = main.prepare(`SELECT b.id, r.name red, u.name blue FROM bouts b JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id WHERE ${a.ext ? "b.external_id" : "b.id"} = ?`).get(a.ext ?? a.boutId) as { id: number; red: string; blue: string } | undefined;
  if (!b) return { ok: false, error: "stale" };
  if (!a.ext && p.label) { const l = ` ${fold(p.label)} `; if (![b.red, b.blue].every((n) => l.includes(` ${lastName(n)} `))) return { ok: false, error: "stale" }; }
  const held = main.prepare("SELECT pp.name FROM officials o JOIN people pp ON pp.id = o.person_id WHERE o.bout_id = ? AND o.role = 'referee'").get(b.id) as { name: string } | undefined;
  if (held) return fold(held.name) === fold(a.name) ? { ok: true, changed: false } : { ok: false, error: "stale" };
  main.prepare("INSERT INTO officials (bout_id, role, person_id, seat) VALUES (?, 'referee', ?, NULL)").run(b.id, personFor(main, a.name.trim()));
  return { ok: true, changed: true };
}

/** After a load: approved referees put back where the fight has none (a load replaces a fight's officials when the vendor sends some). */
export function replayReferees(main: DatabaseSync, acc: DatabaseSync): number {
  const rows = acc.prepare("SELECT kind, label, evidence_json FROM proposals WHERE source = ? AND status = 'approved'").all(REFEREE_SOURCE_ID) as { kind: string; label: string; evidence_json: string | null }[];
  let n = 0;
  for (const r of rows) { const x = applyReferee(main, { kind: r.kind, label: r.label, evidence: JSON.parse(r.evidence_json ?? "null") }); if (x.ok && x.changed) n++; }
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

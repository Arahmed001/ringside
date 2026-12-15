import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { nameKey } from "../research/check";
import { PoliteFetcher } from "../research/fetcher";
import { loadOverrides, overrideLogger } from "../research/robots-overrides";
import { cornerChanges } from "../scrape/corners";
import { parseSitemap } from "../scrape/sitemap";
import { NOT_BOXING_URL, SITES } from "../scrape/sites";
import { publishedDate } from "../scrape/weighins";
import { slugify } from "../slug";
import type { ApplyOutcome, Change, WatchContext, WatchResult, WatchSource } from "./types";

/**
 * Trainer changes with dates, from boxing news (scraped under the owner's decision of 2026-12-14, docs/scraping.md). A story that a boxer we hold
 * hired or split with a trainer proposes a stint starting (team_dated) or ending (team_ended) on the story's date. Undated corners claim no fights; a dated
 * one lets Trainer impact count the fights inside it. Every change is a proposal an admin approves with the sentence and the link in front of them.
 */
export const NEWS_TEAM_SOURCE_ID = "news:team";

/** An article address about a trainer change. */
export const CORNER_URL = /trainer|coach|hires|hired|splits?-with|parts?-ways|parted|teams?-up|links?-up|new-team|reunit|camp-change|corner/i;

/** Every run of two to four capitalised words in a passage, as name keys: the candidates for a boxer's full name. */
function nameSpans(words: string): string[] {
  const toks = words.split(/[\s,;:()]+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < toks.length; i++) for (let n = 2; n <= 4 && i + n <= toks.length; n++) {
    const span = toks.slice(i, i + n);
    if (span.every((w) => /^[A-Z\p{Lu}][\p{L}'’.-]*$/u.test(w) || /^(de|del|la|van|von|dos|da|jr\.?)$/i.test(w))) out.push(nameKey(span.join(" ").replace(/[’']s$/, "")));
  }
  return out;
}

/** Boxers who fought within two years either side of the date, by the key of their full name; a name two of them share is nobody. */
export function activeBoxers(main: DatabaseSync, date: string): Map<string, { ext: string; name: string } | null> {
  const y = Number(date.slice(0, 4));
  const rows = main.prepare(`SELECT DISTINCT x.external_id ext, x.name name FROM boxers x JOIN bouts b ON b.red_id = x.id OR b.blue_id = x.id JOIN events e ON e.id = b.event_id
    WHERE e.date BETWEEN ? AND ?`).all(`${y - 2}-01-01`, `${y + 2}-12-31`) as { ext: string; name: string }[];
  const m = new Map<string, { ext: string; name: string } | null>();
  for (const r of rows) { const k = nameKey(r.name); m.set(k, m.has(k) && m.get(k)?.ext !== r.ext ? null : r); }
  return m;
}

export const newsTeamSource: WatchSource = {
  id: NEWS_TEAM_SOURCE_ID,
  label: "Boxing news stories of trainer changes (hired, split), dated by the story",
  kind: "details",
  terms: "Scraped under the owner's decision of 2026-12-14 (docs/scraping.md): honest User-Agent, 3 s between requests, robots.txt obeyed unless the owner overrode it for the site, stops at a refusal. Facts only (who trains whom, from when); the sentence is quoted to the approver and linked.",
  enabled: true,
  async run(ctx: WatchContext): Promise<WatchResult> {
    const res: WatchResult = { changes: [], scope: [], refused: [], compared: 0 };
    const contact = process.env.RESEARCH_CONTACT;
    if (!contact) { res.refused.push({ scope: "all", reason: "RESEARCH_CONTACT is not set (it goes in the scraper's User-Agent)" }); return res; }
    const dir = path.join(process.cwd(), "data", "research");
    const f = new PoliteFetcher({ contact, cacheDir: path.join(dir, "cache"), delayMs: Number(process.env.RESEARCH_DELAY_MS ?? 3000), robotsOverride: loadOverrides(dir).map((o) => o.host), onOverride: overrideLogger(dir, "watch news:team") });
    const byYear = new Map<number, Map<string, { ext: string; name: string } | null>>();
    const found = new Map<string, Change>();
    const keys = (process.env.SCRAPE_SITES ?? "fightmag,thering,boxing247,boxingnews").split(",").filter((k) => SITES[k]);
    await Promise.all(keys.map(async (key) => {
      const site = SITES[key];
      const idx = await f.get(site.index, { raw: true });
      if (!idx.ok) { res.refused.push({ scope: site.name, reason: idx.detail }); return; }
      const pages: string[] = [];
      for (const c of parseSitemap(idx.raw ?? "").entries.filter((e) => site.child.test(e.loc))) {
        const sm = await f.get(c.loc, { raw: true });
        if (!sm.ok) { if (sm.reason === "blocked") { res.refused.push({ scope: site.name, reason: sm.detail }); return; } continue; }
        for (const e of parseSitemap(sm.raw ?? "").entries) { const p = new URL(e.loc).pathname; if (CORNER_URL.test(p) && !NOT_BOXING_URL.test(p)) pages.push(e.loc); }
      }
      const todo = [...new Set(pages)].slice(0, ctx.limit ?? Infinity);
      ctx.log(`${site.name}: ${todo.length} trainer stories`);
      for (const url of todo) {
        const r = await f.get(url, { raw: true });
        if (!r.ok) { if (r.reason === "blocked") { res.refused.push({ scope: site.name, reason: r.detail }); break; } continue; }
        const date = publishedDate(r.raw ?? "");
        if (!date) continue;
        const y = Number(date.slice(0, 4));
        if (!byYear.has(y)) byYear.set(y, activeBoxers(ctx.main, date));
        const active = byYear.get(y)!;
        const isBoxer = (words: string) => { const hits = new Set(nameSpans(words).map((k) => active.get(k)).filter((x): x is { ext: string; name: string } => !!x).map((x) => x.ext)); return hits.size === 1 ? [...hits][0] : null; };
        for (const c of cornerChanges(r.text, isBoxer)) {
          res.compared++;
          const boxer = ctx.main.prepare("SELECT name FROM boxers WHERE external_id = ?").get(c.fighter) as { name: string };
          const targetKey = `teamdate|${c.fighter}|head_trainer|${nameKey(c.trainer)}|${c.action}`;
          if (found.has(targetKey)) continue; // the first story found wins; the queue shows one change per stint end
          found.set(targetKey, {
            kind: c.action === "start" ? "team_dated" : "team_ended", targetKey,
            label: `${boxer.name}: ${c.action === "start" ? "trains with" : "no longer trains with"} ${c.trainer} from about ${date} (${site.name})`,
            old: null, new: { role: "head_trainer", name: c.trainer, date },
            evidence: { url, quote: c.quote, site: site.name, published: date, apply: { boxerExternalId: c.fighter, trainer: c.trainer, action: c.action, date, url, site: site.name } },
          });
        }
      }
    }));
    res.changes = [...found.values()];
    res.scope = res.changes.map((c) => c.targetKey);
    return res;
  },
  apply: (main, p) => applyDatedTeam(main, p),
};

/**
 * Writes one approved trainer change. A start fills the start date of a stint with that trainer that has none, or adds the stint; an end fills the end date
 * of the stint with that trainer that has none, or adds a stint that only ends. A date already there is never overwritten.
 */
export function applyDatedTeam(main: DatabaseSync, p: { kind: string; targetKey: string; old: unknown; new: unknown; evidence: unknown }): ApplyOutcome {
  const ev = (p.evidence ?? {}) as { quote?: string; apply?: { boxerExternalId?: string; trainer?: string; action?: string; date?: string; url?: string; site?: string } };
  const a = ev.apply;
  if (!/^team_(dated|ended)$/.test(p.kind) || !a?.boxerExternalId || !a.trainer || !a.date || !/^\d{4}-\d{2}-\d{2}$/.test(a.date) || !["start", "end"].includes(a.action ?? "")) return { ok: false, error: "bad_proposal" };
  const boxer = main.prepare("SELECT id FROM boxers WHERE external_id = ?").get(a.boxerExternalId) as { id: number } | undefined;
  if (!boxer) return { ok: false, error: "gone" };
  const key = nameKey(a.trainer);
  let person = (main.prepare("SELECT id, name FROM people").all() as { id: number; name: string }[]).find((x) => nameKey(x.name) === key)?.id;
  const col = a.action === "start" ? "start_date" : "end_date";
  const stint = person ? (main.prepare(`SELECT id, start_date s, end_date e FROM team_stints WHERE boxer_id = ? AND person_id = ? AND role = 'head_trainer' ORDER BY id`).all(boxer.id, person) as { id: number; s: string | null; e: string | null }[]) : [];
  if (stint.some((x) => (a.action === "start" ? x.s : x.e) === a.date)) return { ok: true, changed: false };
  const open = stint.find((x) => (a.action === "start" ? !x.s : !x.e) && (a.action === "start" ? !x.e || x.e >= a.date! : !x.s || x.s <= a.date!));
  const note = `${a.action === "start" ? "Start" : "End"} dated by a news story of ${a.date} (${a.site}): "${(ev.quote ?? "").slice(0, 280)}"`;
  if (open) { main.prepare(`UPDATE team_stints SET ${col} = ?, note = COALESCE(note || ' | ', '') || ? WHERE id = ?`).run(a.date, note, open.id); return { ok: true, changed: true }; }
  if (!person) {
    let slug = slugify(a.trainer) || "x", n = 2; const base = slug;
    while (main.prepare("SELECT 1 x FROM people WHERE slug = ?").get(slug)) slug = `${base}-${n++}`;
    person = (main.prepare("INSERT INTO people (external_id, slug, name) VALUES (?, ?, ?) RETURNING id").get(`news:${key}`, slug, a.trainer) as { id: number }).id;
  }
  main.prepare(`INSERT INTO team_stints (boxer_id, role, person_id, org_id, start_date, end_date, source, source_url, note) VALUES (?, 'head_trainer', ?, NULL, ?, ?, ?, ?, ?)`)
    .run(boxer.id, person, a.action === "start" ? a.date : null, a.action === "end" ? a.date : null, a.site ?? "news", a.url ?? null, note);
  return { ok: true, changed: true };
}

/** Puts every approved dated trainer change back after the database was loaded again. Safe to run twice. */
export function replayDatedTeam(main: DatabaseSync, acc: DatabaseSync): { applied: number; alreadyThere: number; skipped: number } {
  const rows = acc.prepare("SELECT kind, target_key, evidence_json FROM proposals WHERE source = ? AND status = 'approved' AND kind IN ('team_dated', 'team_ended') ORDER BY id").all(NEWS_TEAM_SOURCE_ID) as { kind: string; target_key: string; evidence_json: string | null }[];
  const out = { applied: 0, alreadyThere: 0, skipped: 0 };
  for (const r of rows) {
    const res = applyDatedTeam(main, { kind: r.kind, targetKey: r.target_key, old: null, new: null, evidence: JSON.parse(r.evidence_json ?? "{}") });
    if (res.ok && res.changed) out.applied++; else if (res.ok) out.alreadyThere++; else out.skipped++;
  }
  return out;
}

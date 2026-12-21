import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { PoliteFetcher } from "../research/fetcher";
import { loadOverrides, overrideLogger } from "../research/robots-overrides";
import { sameBoxer } from "../research/match";
import { parseSitemap } from "../scrape/sitemap";
import { NOT_BOXING_URL, SITES } from "../scrape/sites";
import { publishedDate } from "../scrape/weighins";
import { parseResultLines, type ResultLine } from "../scrape/results";
import { applyResult, vendorAgrees } from "./results";
import type { Change, WatchContext, WatchResult, WatchSource } from "./types";

/**
 * Results of fights we hold with no result, from the card-results pages boxing sites publish ("Filip Hrgovic def. Moses Itauma by TKO (R9, 2:27)").
 * Scraped under the owner's decision of 2026-12-14 (docs/scraping.md). Like the Wikipedia records, a news page is not the commission: every result is a
 * proposal an admin approves, with the page's line as the quote, the sites that say the same named, and the vendor's own word where it has one.
 * Two sites that tell one fight differently are believed by neither.
 */
export const NEWS_RESULTS_SOURCE_ID = "news:results";
/** The sites read by default; round 234 added the four read for weigh-ins in rounds 232-233 (a dry run of 150 pages each gave 21 results, all read right once "technical unanimous decision" was read as TD). */
export const DEFAULT_RESULT_SITES = "fightmag,thering,boxing247,boxingnews,boxingnews24,badlefthook,boxinginsider,secondsout";

/** An article address that is a card's results. */
export const RESULTS_URL = /results|recap|-def-|defeats|outpoints|-stops-|knocks-out|-beats-/i;

interface OpenBout { extId: string; date: string; rounds: number | null; red: string; blue: string; redExt: string; blueExt: string }

export function openBoutsNear(main: DatabaseSync, published: string): OpenBout[] {
  const day = (n: number) => new Date(Date.parse(published + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  return main.prepare(`SELECT b.external_id extId, e.date date, b.rounds rounds, r.name red, u.name blue, r.external_id redExt, u.external_id blueExt
    FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id
    WHERE e.date BETWEEN ? AND ? AND (b.method IS NULL OR b.method = '') AND b.winner_id IS NULL AND COALESCE(b.status, '') <> 'cancelled' AND e.date < date('now')`).all(day(-3), day(2)) as unknown as OpenBout[];
}

export interface Found { bout: OpenBout; winnerExt: string | null; winner: string | null; method: string; endRound: number | null; line: string; url: string; site: string }

/** The open bout a result line is about (both names, within days of the page), with the winner as we spell them; null when not exactly one. */
export function matchLine(bouts: OpenBout[], r: ResultLine): Omit<Found, "url" | "site"> | null {
  const [a, b] = r.draw ?? [r.winner!, r.loser!];
  const hits = bouts.filter((x) => (sameBoxer(x.red, a) && sameBoxer(x.blue, b)) || (sameBoxer(x.red, b) && sameBoxer(x.blue, a)));
  if (hits.length !== 1) return null;
  const bout = hits[0];
  const redWon = !r.draw && sameBoxer(bout.red, r.winner!);
  const decision = ["UD", "SD", "MD", "DRAW"].includes(r.method);
  // a decision ends at the scheduled distance, which only we hold; a stoppage at the round the page gives
  return { bout, winnerExt: r.draw ? null : redWon ? bout.redExt : bout.blueExt, winner: r.draw ? null : redWon ? bout.red : bout.blue, method: r.method, endRound: decision ? bout.rounds ?? null : r.round, line: r.line };
}

/** Turns what was found into proposals: one per fight, only when every site that has it agrees. */
export function proposalsFrom(found: Found[], vendorCheck?: WatchContext["vendorCheck"]): { changes: Change[]; refused: WatchResult["refused"] } {
  const byBout = new Map<string, Found[]>();
  for (const f of found) (byBout.get(f.bout.extId) ?? byBout.set(f.bout.extId, []).get(f.bout.extId)!).push(f);
  const changes: Change[] = [], refused: WatchResult["refused"] = [];
  for (const [ext, fs] of byBout) {
    const b = fs[0].bout;
    // a line that leaves the round out does not disagree with one that gives it
    const rounds = new Set(fs.map((f) => f.endRound).filter((r) => r != null));
    const says = new Set(fs.map((f) => `${f.winnerExt}|${f.method}`));
    if (says.size > 1 || rounds.size > 1) { refused.push({ scope: `${b.red} v ${b.blue}, ${b.date}`, reason: `the sites disagree: ${fs.map((f) => `${f.site}: ${f.line}`).join(" / ")}` }); continue; }
    const f = fs.find((x) => x.endRound != null) ?? fs[0];
    const sites = [...new Set(fs.map((x) => x.site))];
    const said = vendorCheck?.(ext);
    const kind = said?.outcome ? (vendorAgrees(said.outcome, f.method) ? "result_set" : "result_set_conflict") : "result_set_alone";
    changes.push({
      kind, targetKey: `result|${ext}|`,
      label: `${b.red} v ${b.blue}, ${b.date}: ${f.winner ? `${f.winner} won` : "draw"} by ${f.method}${f.endRound ? `, round ${f.endRound}` : ""} (${sites.join(", ")})`,
      old: { method: null, winner: null, endRound: null },
      new: { method: f.method, winner: f.winner, endRound: f.endRound },
      evidence: {
        url: f.url, quote: f.line, sources: fs.map((x) => ({ site: x.site, url: x.url, quote: x.line })),
        corroboration: sites.length > 1 ? `${sites.length} news sites agree` : "single unofficial source (a news site's results page)",
        ...(said?.outcome ? { vendor: { outcome: said.outcome, status: said.status } } : {}),
        apply: { boutExternalId: ext, winnerExternalId: f.winnerExt, method: f.method, endRound: f.endRound },
      },
    });
  }
  return { changes, refused };
}

export const newsResultsSource: WatchSource = {
  id: NEWS_RESULTS_SOURCE_ID,
  label: "Boxing sites' card-results pages (Fight Mag, The Ring, Boxing247, Boxing News, Boxing News 24, Bad Left Hook, Boxing Insider, Seconds Out), for fights held with no result",
  kind: "results",
  terms: "Scraped under the owner's decision of 2026-12-14 (docs/scraping.md): honest User-Agent, 3 s between requests, robots.txt obeyed unless the owner overrode it for the site, stops at a refusal. Facts only (who won, how, which round); each line is quoted to the approver and linked. A single unofficial source unless two sites agree.",
  enabled: true,
  async run(ctx: WatchContext): Promise<WatchResult> {
    const res: WatchResult = { changes: [], scope: [], refused: [], compared: 0 };
    const contact = process.env.RESEARCH_CONTACT;
    if (!contact) { res.refused.push({ scope: "all", reason: "RESEARCH_CONTACT is not set (it goes in the scraper's User-Agent)" }); return res; }
    const dir = path.join(process.cwd(), "data", "research");
    const f = new PoliteFetcher({ contact, cacheDir: path.join(dir, "cache"), delayMs: Number(process.env.RESEARCH_DELAY_MS ?? 3000), robotsOverride: loadOverrides(dir).map((o) => o.host), onOverride: overrideLogger(dir, "watch news:results") });
    const found: Found[] = [];
    const keys = (process.env.SCRAPE_SITES ?? DEFAULT_RESULT_SITES).split(",").filter((k) => SITES[k]);
    // each site on its own: the fetcher keeps its gap per site, so reading four at once asks no site any faster
    await Promise.all(keys.map(async (key) => {
      const site = SITES[key];
      const idx = await f.get(site.index, { raw: true });
      if (!idx.ok) { res.refused.push({ scope: site.name, reason: idx.detail }); return; }
      const pages: { loc: string; at: string }[] = [];
      for (const c of parseSitemap(idx.raw ?? "").entries.filter((e) => site.child.test(e.loc))) {
        const sm = await f.get(c.loc, { raw: true });
        if (!sm.ok) { if (sm.reason === "blocked") { res.refused.push({ scope: site.name, reason: sm.detail }); return; } continue; }
        for (const e of parseSitemap(sm.raw ?? "").entries) { const p = new URL(e.loc).pathname; if (RESULTS_URL.test(p) && !NOT_BOXING_URL.test(p)) pages.push({ loc: e.loc, at: e.lastmod ?? "" }); }
      }
      // newest first: the fights we hold with no result are nearly all from the last two years
      const todo = [...new Set(pages.sort((x, y) => y.at.localeCompare(x.at)).map((x) => x.loc))].slice(0, ctx.limit ?? Infinity);
      ctx.log(`${site.name}: ${todo.length} results pages`);
      let n = 0;
      for (const url of todo) {
        const r = await f.get(url, { raw: true });
        if (!r.ok) { if (r.reason === "blocked") { res.refused.push({ scope: site.name, reason: r.detail }); break; } continue; }
        const published = publishedDate(r.raw ?? "");
        if (!published) continue;
        const lines = parseResultLines(r.text);
        if (!lines.length) continue;
        const open = openBoutsNear(ctx.main, published);
        res.compared += lines.length;
        for (const l of lines) { const m = matchLine(open, l); if (m) found.push({ ...m, url, site: site.name }); }
        if (++n % 100 === 0) ctx.log(`${site.name}: ${n}/${todo.length} pages, ${found.length} results found so far`);
      }
    }));
    const { changes, refused } = proposalsFrom(found, ctx.vendorCheck);
    res.changes = changes;
    res.refused.push(...refused);
    // only the fights proposed for are in scope: a run never retires a pending proposal for a fight it did not find
    res.scope = changes.map((c) => c.targetKey);
    const state = ctx.main.prepare("SELECT method, winner_id, status FROM bouts WHERE external_id = ?");
    res.retire = (key) => { const row = state.get(key.split("|")[1] ?? "") as { method: string | null; winner_id: number | null; status: string | null } | undefined; return !row || !!(row.method && row.method !== "") || row.winner_id !== null || row.status === "cancelled"; };
    return res;
  },
  apply: (main, p) => applyResult(main, p),
};

import fs from "node:fs";
import path from "node:path";
import { NEVER_FETCH } from "./fetcher";

/**
 * The owner's list of sites whose robots.txt is not obeyed (data/research/robots-overrides.json). The owner decided on 2026-12-14 that named sites
 * may be read even where robots.txt or the terms say no; that is a decision per site, written here, never a default. An entry changes only the
 * robots.txt answer: the fetcher still says who it is, keeps its gap between requests, and stops at the first refusal. A site on the never-fetch
 * list, or one that refuses us at the server (403, a challenge page), is not read whatever this file says.
 */
export interface RobotsOverride { host: string; approvedOn: string; by: string; why: string }

export function overrideProblems(list: unknown): string[] {
  if (!Array.isArray(list)) return ["robots-overrides.json must be a list"];
  const out: string[] = [];
  list.forEach((e, i) => {
    const o = e as Partial<RobotsOverride>;
    if (!o || typeof o.host !== "string" || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(o.host)) out.push(`entry ${i + 1}: host must be a bare site name such as example.com`);
    else if (NEVER_FETCH.some((b) => o.host === b || o.host!.endsWith("." + b))) out.push(`entry ${i + 1}: ${o.host} is on the never-fetch list and cannot be overridden`);
    if (typeof o.approvedOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(o.approvedOn)) out.push(`entry ${i + 1}: approvedOn must be a date (YYYY-MM-DD)`);
    if (typeof o.by !== "string" || !o.by.trim()) out.push(`entry ${i + 1}: by (who approved it) is required`);
    if (typeof o.why !== "string" || !o.why.trim()) out.push(`entry ${i + 1}: why is required`);
  });
  return out;
}

export function loadOverrides(dir: string): RobotsOverride[] {
  const f = path.join(dir, "robots-overrides.json");
  if (!fs.existsSync(f)) return [];
  const list = JSON.parse(fs.readFileSync(f, "utf8")) as unknown;
  const bad = overrideProblems(list);
  if (bad.length) throw new Error(`${f}:\n  ${bad.join("\n  ")}`);
  return list as RobotsOverride[];
}

/** One line per site per run, the first time its robots.txt was overridden: data/research/override-log.jsonl (kept locally, not committed). */
export function overrideLogger(dir: string, run: string) {
  const f = path.join(dir, "override-log.jsonl");
  return (host: string, url: string) => {
    console.log(`robots.txt overridden on ${host} (owner-approved; see robots-overrides.json): ${url}`);
    fs.appendFileSync(f, JSON.stringify({ at: new Date().toISOString(), run, host, firstUrl: url }) + "\n");
  };
}

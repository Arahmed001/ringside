/**
 * Round 230: checks the quotes of one claims file the way `npm run research -- check` does (the page fetched again by the research fetcher, the quote on it
 * word for word, every number stated in the quote, the broadcaster named), without writing checked.jsonl. For people and agents who are still writing a file.
 *
 *   npm run research:try -- data/research/inbox/FILE.jsonl
 */
import fs from "node:fs";
import path from "node:path";
import { checkFacts } from "../lib/research/check";
import { PoliteFetcher } from "../lib/research/fetcher";
import { loadOverrides } from "../lib/research/robots-overrides";
import { parseInbox } from "../lib/scrape/inbox";
import { loadEnv } from "../lib/i18n/translate";

(async () => {
  loadEnv();
  const file = process.argv[2];
  if (!file || !fs.existsSync(file)) { console.error("usage: npm run research:try -- FILE.jsonl"); process.exit(1); }
  if (!process.env.RESEARCH_CONTACT) { console.error("Set RESEARCH_CONTACT."); process.exit(1); }
  const DIR = process.env.RESEARCH_DIR ?? path.join(process.cwd(), "data", "research");
  const f = new PoliteFetcher({ contact: process.env.RESEARCH_CONTACT, cacheDir: path.join(DIR, "cache"), delayMs: Number(process.env.RESEARCH_DELAY_MS ?? 3000), robotsOverride: loadOverrides(DIR).map((o) => o.host) });
  const facts = parseInbox(fs.readFileSync(file, "utf8"));
  const out = await checkFacts(facts, { getPage: (u) => f.get(u) });
  for (const c of out) console.log(`${c.status === "single_source" || c.status === "verified" ? "QUOTE OK " : "PROBLEM  "} ${c.id} ${c.kind} ${c.event?.name ?? c.fighter ?? ""} ${c.host} ${c.reasons.join("; ")}`);
  const bad = out.filter((c) => !["single_source", "verified", "conflict"].includes(c.status)).length;
  console.log(`${out.length - bad} of ${out.length} quotes hold`);
})();

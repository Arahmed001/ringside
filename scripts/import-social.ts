/**
 * npm run social:import [-- --limit N]
 * Round 234: the Instagram, X, TikTok, YouTube and Facebook accounts Wikidata records for fighters already linked to it (lib/importers/social.ts).
 * Asks Wikidata's query service only (150 fighters a query, one query at a time); nothing is fetched from the networks. Needs WIKIMEDIA_CONTACT.
 * A fighter is looked at again after 30 days. Also the "social" step of vendor:enrich, so the nightly enrichment keeps it current.
 */
import { getDb } from "../lib/db";
import path from "node:path";
import { accountsPath } from "../lib/accounts/store";
import { holdLock, lowerPriority } from "../lib/jobs";
import { importSocial } from "../lib/importers/social";

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > -1 ? process.argv[i + 1] : undefined; };

(async () => {
  lowerPriority(); // round 236: behind the site's own requests, one run at a time
  const lock = holdLock("social", path.dirname(accountsPath()));
  if (!lock.ok) { console.error(`another ${"social"} run (process ${lock.pid}, since ${lock.since}) is still going`); process.exit(4); }
  if (!(process.env.WIKIMEDIA_CONTACT ?? "").trim()) throw new Error("Set WIKIMEDIA_CONTACT (an email address or web page): Wikimedia asks automated clients to identify themselves.");
  const db = await getDb();
  const limit = arg("limit") ? Number(arg("limit")) : Infinity;
  const s = await importSocial(db, { limit, log: (m) => console.log(`[social] ${m}`) });
  console.log(`social accounts: ${s.checked} fighters checked, ${s.withLinks} with accounts, ${s.links} links`);
})().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });

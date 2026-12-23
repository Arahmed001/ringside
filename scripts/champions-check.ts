/**
 * npm run champions:check        the world champions as the WBA, WBC and WBO pages name them, checked against the reigns we hold, and the WBC's
 *                                  ratings against the divisions we give the fighters (round 247)
 *
 * Reads three pages (an honest User-Agent, a second between them), compares, prints the differences and saves the report beside the accounts database
 * (champions-check.json), which /review/titles/check shows. It writes nothing else: a body's page has no dates to make a reign from.
 */
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { accountsPath } from "../lib/accounts/store";
import { checkPath, compareChampions, compareRatings, readBodyChampions, readWbcRatings, saveReport } from "../lib/titles/bodies-check";

const UA = `RingsideTitles/0.1 (+${process.env.RESEARCH_CONTACT || "https://ringsidedb.app"})`;
const get = async (u: string) => {
  const r = await fetch(u, { headers: { "user-agent": UA, accept: "text/html" }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${u} answered ${r.status}`);
  const t = await r.text();
  await new Promise((x) => setTimeout(x, 1000));
  return t;
};

async function main() {
  const db = new DatabaseSync(process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "ringside.db"), { readOnly: true });
  const { found, failed } = await readBodyChampions(get, console.log);
  const report = compareChampions(db, found, failed);
  for (const r of report.rows.filter((x) => !x.agree))
    console.log(`  ${r.org} ${r.division}: the body names ${r.body.map((b) => b.name ?? "nobody (vacant)").join(" and ")}; we hold ${r.ours.map((o) => `${o.name}${o.since ? ` (since ${o.since})` : ""}`).join(" and ") || "no current reign"}`);
  // option 4: the WBC's ratings, every men's division, against the division we give each fighter we hold
  const w = await readWbcRatings(get);
  report.ratings = compareRatings(db, w.ratings);
  report.failed.push(...w.failed);
  console.log(`WBC ratings: ${report.ratings.read} rated, ${report.ratings.held} of them held, ${report.ratings.elsewhere.length} in another division than ours`);
  for (const x of report.ratings.elsewhere.slice(0, 30)) console.log(`  ${x.name}: WBC no. ${x.wbcRank} at ${x.wbcDivision}; ours ${x.ours ?? "not known"}`);
  const file = checkPath(accountsPath());
  saveReport(file, report);
  console.log(`\n${report.agree} divisions agree, ${report.differ} differ${failed.length ? `; not read: ${failed.join("; ")}` : ""}. Saved to ${file}; see /review/titles/check.`);
  process.exit(failed.length === 3 ? 1 : 0); // the WBC ratings failing alone is reported, not a failed run
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });

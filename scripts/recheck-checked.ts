/**
 * npm run checked:recheck   look again at the waiting rows an administrator checked and found no trustworthy source for (round 251, option 3)
 *
 * For each disputed fight marked "Checked: no source", reads the fight's own English article and the two fighters' articles in Spanish, French, Italian,
 * German, Portuguese, and from round 252 Russian and Polish; a row they settle (one or more tell the fight exactly as one of the two versions, and none
 * tells it as the other) is put back among the ones to decide, with that source attached. Sources on opposite sides settle nothing. Nothing is approved; the live data is not touched. The nightly job runs it on Mondays (UTC) as part of the watch. Needs WIKIMEDIA_CONTACT.
 */
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { accountsDb } from "../lib/accounts/store";
import { recheckChecked } from "../lib/watch/recheck";

if (!process.env.WIKIMEDIA_CONTACT) { console.error("Set WIKIMEDIA_CONTACT (an email or web page Wikimedia can reach)."); process.exit(2); }
const main = new DatabaseSync(process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "ringside.db"), { readOnly: true });
void recheckChecked(accountsDb(), main, undefined, (m) => console.log(m)).then((r) => {
  console.log(`proposals: ${r.looked} checked rows looked at again; ${r.found} settled by a source now, back among the ones to decide${r.split?.length ? `; ${r.split.length} where the sources disagree, left checked` : ""}`);
}, (e: Error) => { console.error(`the re-check stopped: ${e.message}`); process.exit(1); });

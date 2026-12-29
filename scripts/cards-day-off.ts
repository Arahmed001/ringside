/**
 * npm run cards:day-off                 cards every fighter's Wikipedia record that has the fight puts a day off the held date: the totals, by country and
 *                                       weekday, then each card
 * npm run cards:day-off -- --limit 50   at most this many cards listed in each part (default 200)
 * npm run cards:day-off -- --entries    instead, one short line per card two records or more put a day late (--min-records N to change that; --early
 *                                       adds the cards held a day early, which need a report of the time each: round 305's sample found one), for the
 *                                       round that turns them into fights.json cardDate entries: card id, held date, records' date, records, a page
 *
 * Round 304 (the owner's option 1). Read from the Wikipedia page cache only (lib/day-off-cards.ts): nothing is fetched, and nothing in the database or
 * the correction files is changed. A card listed here is a question: the owner decides each one (a fights.json cardDate, a dateChecked, or left).
 * Options: --database FILE (default DATABASE_PATH), --cache-dir DIR (default data/wikipedia-cache).
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dayOffCards, type DayOffCard } from "../lib/day-off-cards";
import { wikiCacheDir } from "../lib/wiki-record";
import { checkedCardDates, loadFightCorrections } from "../lib/fight-corrections";

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? "" : null; };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const weekday = (d: string) => WEEKDAYS[new Date(`${d}T12:00:00Z`).getUTCDay()];
const line = (x: DayOffCard) => `  ${x.date} (${weekday(x.date).slice(0, 3)}) ${x.name}, ${[x.city, x.country].filter(Boolean).join(", ") || "place not held"} [${x.ext ?? `event ${x.eventId}`}]: `
  + `${plural(x.votes, "record")} ${x.votes === 1 ? "says" : "say"} ${x.recordDate} (${weekday(x.recordDate).slice(0, 3)}), ${x.fights} of ${plural(x.cardFights, "fight")} (${x.pages.join("; ")})`;
const tally = (list: DayOffCard[], key: (x: DayOffCard) => string) => [...list.reduce((m, x) => m.set(key(x), (m.get(key(x)) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

function main() {
  const file = path.resolve(arg("--database") ?? process.env.DATABASE_PATH ?? path.join(os.homedir(), "ringside-real", "real.db"));
  if (!fs.existsSync(file)) { console.error(`${file} does not exist.`); process.exit(1); }
  const limit = Number(arg("--limit") ?? 200);
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000) { console.error("--limit takes a number from 1 to 5000."); process.exit(1); }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const left = { checked: 0 };
    const all = dayOffCards(db, arg("--cache-dir") ? path.resolve(arg("--cache-dir")!) : wikiCacheDir(), undefined, checkedCardDates(loadFightCorrections()), left);
    if (process.argv.includes("--entries")) {
      const min = Number(arg("--min-records") ?? 2);
      if (!Number.isInteger(min) || min < 1 || min > 50) { console.error("--min-records takes a number from 1 to 50."); process.exit(1); }
      const list = all.filter((x) => x.votes >= min && x.ext && (x.way === "late" || process.argv.includes("--early"))).sort((a, b) => a.date.localeCompare(b.date));
      console.log(`cards:day-off --entries  (reads only: nothing is changed)\n${plural(list.length, "card")} on ${min} record(s) or more${process.argv.includes("--early") ? "" : ", held a day late"}; each line: card, held date, records' date, records, one page`);
      for (const x of list) console.log(`entry ${x.ext} ${x.date} ${x.recordDate} ${x.votes} ${x.pages[0].replace(/ /g, "_")}`);
      return;
    }
    const late = all.filter((x) => x.way === "late"), early = all.filter((x) => x.way === "early");
    console.log(`cards:day-off  (reads only: nothing is changed)\n\n${plural(all.length, "card")} whose fighters' Wikipedia records put the fight a day off the held date (none has the held day):`);
    console.log(`  ${plural(late.length, "card")} held a day late (the records say the day before), ${late.filter((x) => x.votes > 1).length} of them on two records or more`);
    console.log(`  ${plural(early.length, "card")} held a day early (the records say the day after), ${early.filter((x) => x.votes > 1).length} of them on two records or more`);
    console.log(`  (left out: ${plural(left.checked, "card")} whose held date a source confirms, fights.json dateChecked)`);
    for (const [title, list] of [["Held a day late", late], ["Held a day early", early]] as const) {
      if (!list.length) continue;
      console.log(`\n${title}, by country: ${tally(list, (x) => x.country ?? "no country").map(([k, n]) => `${k} ${n}`).join(", ")}`);
      console.log(`${title}, by held weekday: ${tally(list, (x) => weekday(x.date)).map(([k, n]) => `${k} ${n}`).join(", ")}`);
      const sorted = [...list].sort((a, b) => b.votes - a.votes || a.date.localeCompare(b.date));
      for (const x of sorted.slice(0, limit)) console.log(line(x));
      if (list.length > limit) console.log(`  ... and ${list.length - limit} more (--limit)`);
    }
  } finally { db.close(); }
}
if (require.main === module) main();

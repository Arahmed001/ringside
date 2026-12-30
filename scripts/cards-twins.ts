/**
 * npm run cards:twins                  cards held twice: two cards on the same date with a fighter in common, in the same city, or the same country under a
 *                                      like name (the same night held as two cards), then a count of the pairs elsewhere
 * npm run cards:twins -- --elsewhere   also list the other pairs (one fighter on two cards in two places on one day: a fight on the wrong date)
 * npm run cards:twins -- --like        also list the cards with no fighter in common but a fighter's name in both cards' names, one night, one city (an
 *                                      undercard on one card and the main event on the other); one line each: date, ids, names, venues when they differ
 *
 * Round 314 (the owner's options 1-3). Reads only (lib/card-twins.ts): nothing in the database or the correction files is changed. A pair listed here
 * is a question: the owner decides each one (a fights.json moveCard, a drop/keep, or left). Options: --database FILE (default DATABASE_PATH).
 */
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { cardTwins, likeCards, type CardTwins, type TwinCard } from "../lib/card-twins";

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? "" : null; };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const card = (c: TwinCard) => `${c.name}, ${[c.city, c.country].filter(Boolean).join(", ") || "place not held"} [${c.ext ?? `event ${c.id}`}], ${plural(c.fights, "fight")}`;
const line = (x: CardTwins) => `  ${x.date} (${x.place})\n    ${card(x.a)}\n    ${card(x.b)}\n    both: ${x.shared.map((s) => `${s.name}${s.copy ? " (the same fight on both)" : ""}`).join("; ")}`;

function main() {
  const file = path.resolve(arg("--database") ?? process.env.DATABASE_PATH ?? path.join(os.homedir(), "ringside-real", "real.db"));
  if (!fs.existsSync(file)) { console.error(`${file} does not exist.`); process.exit(1); }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const all = cardTwins(db), near = all.filter((x) => x.place !== "elsewhere"), far = all.filter((x) => x.place === "elsewhere");
    console.log(`cards:twins  (reads only: nothing is changed)\n\n${plural(all.length, "pair")} of cards on the same date with a fighter in common:`);
    console.log(`  ${near.length} in the same city or under a like name in one country (the same night held as two cards), ${near.filter((x) => x.shared.some((s) => s.copy)).length} of them with the same fight on both`);
    console.log(`  ${far.length} elsewhere (one fighter on two cards in two places in a day${process.argv.includes("--elsewhere") ? "" : "; --elsewhere lists them"})`);
    const like = likeCards(db), listLike = process.argv.includes("--like");
    console.log(`\n${plural(like.length, "pair")} with no fighter in common but a like name, in the same city on the same date${listLike ? "" : " (--like lists them)"}: ${like.filter((x) => x.sameVenue).length} at the same venue, ${like.filter((x) => !x.sameVenue).length} with the venue written differently`);
    if (near.length) { console.log("\nThe same city, or a like name:"); for (const x of near) console.log(line(x)); }
    if (far.length && process.argv.includes("--elsewhere")) { console.log("\nElsewhere:"); for (const x of far) console.log(line(x)); }
    if (listLike) for (const x of like) console.log(`like ${x.date} ${x.a.ext ?? x.a.id} ${x.b.ext ?? x.b.id} ${x.a.fights}/${x.b.fights} ${x.a.name} | ${x.b.name} (${x.city}${x.sameVenue ? "" : `; ${x.a.venue ?? "no venue"} | ${x.b.venue ?? "no venue"}`})`);
  } finally { db.close(); }
}
if (require.main === module) main();

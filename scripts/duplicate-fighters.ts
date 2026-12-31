/**
 * One person under two fighter profiles.
 *   npm run duplicate-fighters [-- --database PATH] [--json]   read-only: profiles that share a name and a full birth date, then a name, birth year,
 *                                                               country and height, with what speaks against (they met, both fought on one night)
 * Decisions go in data/corrections/fighters.json ({ merge, into } or { different }); `npm run fight-corrections` applies them to a loaded database,
 * and every load and update applies them by itself. The database is DATABASE_PATH (or data/ringside.db) unless --database is given.
 */
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { borrowedNicknames, copiedHeights, copiedReaches, doubtfulWikidataLinks, findDuplicateFighters, loadFighterCorrections, longGaps, sameNightOpponents, sharedIdentifiers, tooEarlyFights, twoBirthYears } from "../lib/fighter-merge";

const argv = process.argv.slice(2);
const flag = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const dbPath = (flag("database") ?? process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "ringside.db")).replace(/^~(?=\/)/, os.homedir());

try {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const found = findDuplicateFighters(db, loadFighterCorrections()), shared = sharedIdentifiers(db), doubtful = doubtfulWikidataLinks(db), heights = copiedHeights(db), reaches = copiedReaches(db), nicknames = borrowedNicknames(db);
  if (argv.includes("--json")) { console.log(JSON.stringify({ candidates: found, sharedIdentifiers: shared, doubtfulWikidataLinks: doubtful, copiedHeights: heights, copiedReaches: reaches, borrowedNicknames: nicknames, twoBirthYears: twoBirthYears(db), tooEarlyFights: tooEarlyFights(db) }, null, 1)); process.exit(0); }
  const open = found.filter((c) => !c.decided);
  console.log(`${open.length} group(s) of profiles that may be one person (${dbPath}); ${found.length - open.length} already marked different.`);
  for (const level of ["same birth date", "same year, country and height", "same country and nickname"] as const) {
    const g = open.filter((c) => c.level === level);
    if (!g.length) continue;
    console.log(`\n== ${level} (${g.length})`);
    for (const c of g) {
      console.log(`\n${c.name}${c.against.length ? `   against: ${c.against.join("; ")}` : ""}`);
      for (const p of c.profiles) console.log(`  ${p.ext}  /boxers/${p.slug}  ${p.country ?? "?"}, ${p.birthDate ?? "no date"}, ${p.birthPlace ?? "?"}, ${p.heightCm ?? "?"} cm, ${p.weightClass ?? "?"}; supplier record ${p.record}; ${p.fights} fight(s) here ${p.first ?? ""}..${p.last ?? ""}`);
    }
  }
  const night = sameNightOpponents(db);
  console.log(`\n== one boxer, two opponents on one date with the same outcome (${night.length}): one fight held twice, so the two opponents are one person`);
  for (const n of night) console.log(`  ${n.date} ${n.boxer}: ${n.profiles.map((p) => `${p.name} (${p.ext}, born ${p.born ?? "?"})`).join(" and ")}`);
  console.log(`\n== an outside identifier on two profiles (${shared.length}): someone else's details, or one person`);
  for (const g of shared) {
    console.log(`\n${g.field} ${g.value}`);
    for (const p of g.profiles) console.log(`  ${p.ext}  ${p.name}, born ${p.birthDate ?? "?"}; supplier record ${p.record}; fights here ${p.first ?? ""}..${p.last ?? ""}`);
  }
  console.log(`\n== Wikidata links made on a name alone that Wikidata's own facts argue against (${doubtful.length})`);
  for (const d of doubtful) console.log(`  ${d.name} (${d.ext}) -> ${d.qid} [${d.method}]: ${d.why.join("; ")}`);
  console.log(`\n== a namesake's height that fits no division this fighter fought at (${heights.length})`);
  for (const h of heights) console.log(`  ${h.name} (${h.ext}): ${h.heightCm} cm, fought at ${h.fought.join(", ")} (${h.range}); the same as ${h.from.ext} (${h.from.weightClass})`);
  console.log(`\n== a namesake's reach that does not suit this fighter's height (${reaches.length})`);
  for (const r of reaches) console.log(`  ${r.name} (${r.ext}): ${r.reachCm} cm reach at ${r.heightCm} cm tall; the same as ${r.from.ext} (${r.from.heightCm ?? "?"} cm tall)`);
  console.log(`\n== a nickname that belongs to the namesake linked to Wikidata (${nicknames.length})`);
  for (const n of nicknames) console.log(`  ${n.name} "${n.nickname}": ${n.owner.ext} (${n.owner.wikidata}); also on ${n.others.join(", ")}`);
  const years = twoBirthYears(db);
  console.log(`\n== a birth date of another year than the birth year (${years.length}): check which is right, then { born, to, source }`);
  for (const y of years) console.log(`  ${y.name} (${y.ext}): ${y.date}, year ${y.year}${y.wikidata ? `; https://www.wikidata.org/wiki/${y.wikidata}` : ""}`);
  const early = tooEarlyFights(db);
  console.log(`\n== a fight before the year they turned 15, or before the year they turned professional (${early.length}): a namesake's fight (split) or a wrong year (debut when the first fight is known, else clear)`);
  for (const e of early) console.log(`  ${e.name} (${e.ext}): born ${e.born ?? "?"}, professional from ${e.pro ?? "?"}; ${e.first} v ${e.opponent}${e.early > 1 ? ` and ${e.early - 1} more` : ""}`);
  const gaps = longGaps(db);
  console.log(`\n== fights 25 or more years apart on one profile (${gaps.length}): namesakes (split), or one long career (checked)`);
  for (const x of gaps) console.log(`  ${x.name} (${x.ext}): ${x.before} v ${x.opponent}, then nothing until ${x.after}`);
  if (shared.length || doubtful.length || heights.length || reaches.length || nicknames.length) console.log("\nFix in data/corrections/fighters.json: { unlink, wikidata } for a wrong Wikidata link, { clear, fields } for a wrong detail.");
} catch (e) { console.error(e instanceof Error ? e.message : e); process.exit(1); }

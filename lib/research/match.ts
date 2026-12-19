import type { DatabaseSync } from "node:sqlite";
import type { MoneyRows } from "../validate-money";
import type { CheckedFact } from "./types";
import { isOfficialHost, nameKey } from "./check";

export interface Unmatched { fact: CheckedFact; reason: string }

const addDays = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);

/** Same boxer under two spellings: identical once folded, or same surname and same first initial ("Floyd Mayweather Jr." / "F. Mayweather"). */
/**
 * Short forms of a first name that are the same person ("Dave Allen" in the database, "David Allen" on the page). Only the first name is folded, and a match
 * still needs the same surname (and, wherever a bout is matched, the right opponent within days). Round 214.
 */
const SHORT: Record<string, string> = Object.fromEntries(([
  ["david", "dave"], ["michael", "mike"], ["joseph", "joe"], ["alexander", "alex"], ["anthony", "tony"], ["christopher", "chris"], ["nicholas", "nick"],
  ["matthew", "matt"], ["daniel", "danny", "dan"], ["james", "jim", "jimmy", "jamie"], ["robert", "rob", "robbie", "bob", "bobby"], ["samuel", "sam", "sammy"],
  ["benjamin", "ben"], ["thomas", "tom", "tommy"], ["william", "will", "billy", "bill", "willy"], ["jacob", "jake"], ["joshua", "josh"], ["zachary", "zach", "zack"],
  ["abraham", "abe"], ["edward", "eddie", "ed"], ["steven", "steve"], ["stephen", "steve"], ["andrew", "andy"], ["peter", "pete"], ["richard", "rick", "ricky", "rich"],
  ["frederick", "fred", "freddie"], ["jonathan", "jon", "jonny"], ["kenneth", "ken", "kenny"], ["timothy", "tim"], ["patrick", "pat", "paddy"],
  ["gregory", "greg"], ["jeffrey", "jeff"], ["lawrence", "larry"], ["leonard", "len", "lenny"], ["raymond", "ray"], ["ronald", "ron", "ronnie"], ["donald", "don", "donnie"],
  ["gerald", "gerry", "jerry"], ["charles", "charlie", "chuck"],
] as string[][]).flatMap(([full, ...shorts]) => shorts.map((sh) => [sh, full])));
const firstOf = (w: string) => SHORT[w] ?? w;

export function sameBoxer(a: string, b: string): boolean {
  const x = nameKey(a), y = nameKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const xp = x.split(" "), yp = y.split(" ");
  if (xp[xp.length - 1] !== yp[yp.length - 1]) return false;
  if (xp.length === yp.length && firstOf(xp[0]) === firstOf(yp[0]) && xp.slice(1).join(" ") === yp.slice(1).join(" ")) return true;
  return xp[0][0] === yp[0][0] && (xp[0].length === 1 || yp[0].length === 1 || xp[0].startsWith(yp[0]) || yp[0].startsWith(xp[0]));
}

/** One letter apart: a single letter added, dropped or changed. */
function oneLetterApart(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return a === b;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/**
 * Looser than sameBoxer, for a bout only (the date and the other fighter already agree): the same surname and first names one letter apart
 * once both have five letters or more, the way a name is transliterated ("Gennady" / "Gennadiy"), or the full name with a second surname
 * added ("Juan Manuel Marquez" / "Juan Manuel Márquez Méndez"). Never used to pick a fighter on his own:
 * brothers are often one letter apart (Jermall / Jermell Charlo).
 */
export function nearBoxer(a: string, b: string): boolean {
  if (sameBoxer(a, b)) return true;
  const x = nameKey(a).split(" "), y = nameKey(b).split(" ");
  if (x.length < 2 || y.length < 2) return false;
  // a second (mother's) surname one side leaves off: "Juan Manuel Marquez" / "Juan Manuel Márquez Méndez"
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  if (long.length === short.length + 1 && short.every((w, i) => w === long[i])) return true;
  return x[x.length - 1] === y[y.length - 1] && x[0].length >= 5 && y[0].length >= 5 && oneLetterApart(x[0], y[0]);
}

interface BoutRef { bout: string; event: string; date: string; red: { ext: string; name: string }; blue: { ext: string; name: string } }

/**
 * Turns checked facts into money rows that point at the fighters, cards and bouts already in the database. A fact is matched by
 * date (a day either side: cards straddle time zones) and the two fighters' names. Anything that cannot be matched to exactly one
 * bout or fighter is returned, not guessed.
 */
export function matchFacts(db: DatabaseSync, facts: CheckedFact[], opts: { allowSingleSource?: boolean; officialHosts?: string[]; today?: string } = {}): { rows: MoneyRows; used: CheckedFact[]; unmatched: Unmatched[]; held: CheckedFact[] } {
  const rows: MoneyRows & { weighIns: NonNullable<MoneyRows["weighIns"]> } = { financials: [], purses: [], broadcasts: [], earnings: [], weighIns: [] };
  const used: CheckedFact[] = [], unmatched: Unmatched[] = [], held: CheckedFact[] = [];
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const boutsNear = db.prepare(`SELECT b.external_id bout, e.external_id event, e.date date, COALESCE(b.status, '') status, r.external_id re, r.name rn, u.external_id ue, u.name un
    FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers r ON r.id = b.red_id JOIN boxers u ON u.id = b.blue_id WHERE e.date BETWEEN ? AND ?`);
  const boxers = db.prepare("SELECT external_id ext, name FROM boxers");
  let allBoxers: { ext: string; name: string }[] | undefined;

  const findBout = (f: CheckedFact): BoutRef | string => {
    const ev = f.event!;
    const near = boutsNear.all(addDays(ev.date, -1), addDays(ev.date, 1)) as { bout: string; event: string; date: string; status: string; re: string; rn: string; ue: string; un: string }[];
    const pair = (same: (a: string, b: string) => boolean) => near.filter((b) => (same(b.rn, ev.fighters[0]) && same(b.un, ev.fighters[1])) || (same(b.rn, ev.fighters[1]) && same(b.un, ev.fighters[0])));
    // the usual spelling rule first; the one-letter rule only when that finds nothing
    const strict = pair(sameBoxer);
    let found = strict.length ? strict : pair(nearBoxer);
    // a fight rebooked a day apart (2025: Bakole vs Ajagba, cancelled on 2 May, fought on 3 May): the cancelled booking gives way to the real one,
    // and of two real ones the one on the fact's own date is taken
    if (found.length > 1 && found.some((b) => b.status !== "cancelled")) found = found.filter((b) => b.status !== "cancelled");
    if (found.length > 1 && found.filter((b) => b.date === ev.date).length === 1) found = found.filter((b) => b.date === ev.date);
    const hits = found
      .map((b): BoutRef => ({ bout: b.bout, event: b.event, date: b.date, red: { ext: b.re, name: b.rn }, blue: { ext: b.ue, name: b.un } }));
    return hits.length === 1 ? hits[0] : hits.length ? "more than one bout matches" : "no bout in the database between those fighters on that date";
  };

  // which corner of a matched bout the fact is about: the usual rule, else the one-letter rule when it points at one side only
  const sideOf = (b: BoutRef, name: string) => {
    if (sameBoxer(b.red.name, name)) return b.red;
    if (sameBoxer(b.blue.name, name)) return b.blue;
    const r = nearBoxer(b.red.name, name), u = nearBoxer(b.blue.name, name);
    return r !== u ? (r ? b.red : b.blue) : null;
  };

  // earnings from one list are one row however many outlets repeat the list: first claim wins, later ones only fill gaps
  const earningRow = new Map<string, MoneyRows["earnings"][number]>();
  // the same goes for a card's figures, a purse and a broadcast: one row for each (card or fight, source), whatever number of the source's articles gave a figure (the database holds one row
  // per card and source, and ESPN's gate and ESPN's pay-per-view buys are two claims). The first claim of a figure wins; a later one only fills a gap.
  const finRow = new Map<string, MoneyRows["financials"][number]>(), purseRow = new Map<string, MoneyRows["purses"][number]>(), castRow = new Map<string, MoneyRows["broadcasts"][number]>();
  const weighRow = new Map<string, NonNullable<MoneyRows["weighIns"]>[number]>();
  const fill = <T extends object>(have: T, row: T) => { for (const k of Object.keys(row) as (keyof T)[]) if (have[k] === undefined || have[k] === null) have[k] = row[k]; };

  for (const f of facts) {
    const strong = f.status === "verified" || (!!opts.allowSingleSource && f.status === "single_source");
    // each value stands on its own status, so one disputed value does not hold back the others; older files without per-value status use the claim's
    const valueKeys = Object.keys(f.fields ?? {});
    const says = (k: string) => f.fields?.[k];
    const ok = (k: string) => { const s = says(k); return s ? s === "verified" || (!!opts.allowSingleSource && s === "single_source") : strong; };
    if (valueKeys.length ? !valueKeys.some(ok) : !strong) { held.push(f); continue; }
    const lone = valueKeys.length ? valueKeys.some((k) => ok(k) && says(k) === "single_source") : f.status === "single_source";
    // "disclosed" is only honoured from an official host; anyone else claiming it is reported
    const basis = f.basis === "disclosed" && !(f.doc ? f.doc.official : isOfficialHost(f.host, opts.officialHosts)) ? "reported" : f.basis;
    const note = [f.note, lone ? "single source" : undefined, basis !== f.basis ? (f.doc ? "from a document that is not an official record" : "published by a non-official site") : undefined, f.doc ? `document ${f.doc.file} (sha256 ${f.doc.sha256.slice(0, 12)}), ${f.doc.issuer}, received ${f.doc.receivedAt}${f.doc.form === "transcription" ? ", transcribed" : ""}` : undefined].filter(Boolean).join("; ") || undefined;
    const common = { basis, source: f.source, sourceUrl: f.sourceUrl, retrievedAt: f.accessedAt ?? today, note } as const;
    const num = (k: string) => (typeof f.values[k] === "number" && ok(k) ? (f.values[k] as number) : undefined);

    if (f.kind === "earning") {
      allBoxers ??= boxers.all() as { ext: string; name: string }[];
      const hit = allBoxers.filter((b) => sameBoxer(b.name, f.fighter!));
      if (hit.length !== 1) { unmatched.push({ fact: f, reason: hit.length ? "more than one fighter has that name" : "no such fighter in the database" }); continue; }
      const row = { boxerExternalId: hit[0].ext, year: f.year!, totalUsd: num("totalUsd")!, ringUsd: num("ringUsd"), offRingUsd: num("offRingUsd"), ...common, ...(f.list ? { source: f.list } : {}) };
      const key = f.list ? `${row.boxerExternalId}|${row.year}|${row.source}` : "";
      const have = key ? earningRow.get(key) : undefined;
      if (have) { have.totalUsd ??= row.totalUsd; have.ringUsd ??= row.ringUsd; have.offRingUsd ??= row.offRingUsd; }
      else { rows.earnings.push(row); if (key) earningRow.set(key, row); }
      used.push(f); continue;
    }
    const b = findBout(f);
    if (typeof b === "string") { unmatched.push({ fact: f, reason: b }); continue; }
    if (f.kind === "event_financials") { const row = { eventExternalId: b.event, gateUsd: num("gateUsd"), ticketsSold: num("ticketsSold"), capacity: num("capacity"), siteFeeUsd: num("siteFeeUsd"), ppvBuys: num("ppvBuys"), ppvPriceUsd: num("ppvPriceUsd"), ppvRevenueUsd: num("ppvRevenueUsd"), sponsorshipUsd: num("sponsorshipUsd"), ...common }; const k = `${row.eventExternalId}|${row.source}`, have = finRow.get(k); if (have) fill(have, row); else { rows.financials.push(row); finRow.set(k, row); } }
    else if (f.kind === "purse") {
      const who = sideOf(b, f.fighter!);
      if (!who) { unmatched.push({ fact: f, reason: "the fighter was not in that bout" }); continue; }
      const row = { boutExternalId: b.bout, boxerExternalId: who.ext, guaranteedUsd: num("guaranteedUsd"), bonusUsd: num("bonusUsd"), totalUsd: num("totalUsd"), ...common };
      const k = `${row.boutExternalId}|${row.boxerExternalId}|${row.source}`, have = purseRow.get(k);
      if (have) fill(have, row); else { rows.purses.push(row); purseRow.set(k, row); }
    } else if (f.kind === "weigh_in") {
      const who = sideOf(b, f.fighter!);
      if (!who) { unmatched.push({ fact: f, reason: "the fighter was not in that bout" }); continue; }
      const row = { boutExternalId: b.bout, boxerExternalId: who.ext, officialLb: num("officialLb"), limitLb: num("limitLb"), fightNightLb: num("fightNightLb"), source: common.source, sourceUrl: common.sourceUrl, basis: common.basis, retrievedAt: common.retrievedAt, note: common.note };
      const k = `${row.boutExternalId}|${row.boxerExternalId}|${row.source}`, have = weighRow.get(k);
      if (have) fill(have, row); else { rows.weighIns.push(row); weighRow.set(k, row); }
    } else if (f.kind === "broadcast") { const row = { eventExternalId: b.event, broadcaster: String(f.values.broadcaster), platform: String(f.values.platform) as never, region: f.values.region ? String(f.values.region) : undefined, viewersAvg: num("viewersAvg"), viewersPeak: num("viewersPeak"), ...common }; const k = `${row.eventExternalId}|${row.broadcaster}|${row.region ?? ""}|${row.source}`, have = castRow.get(k); if (have) fill(have, row); else { rows.broadcasts.push(row); castRow.set(k, row); } }
    used.push(f);
  }
  return { rows, used, unmatched, held };
}

/**
 * The smoke check: every kind of page, in both languages, rendered by a real production server and inspected.
 * A build passing proves the code compiles, not that a page renders; this catches the pages that throw, show a raw
 * placeholder or "undefined", lose their heading or come back in the wrong language or direction. Pure helpers here
 * (route list, page inspection) so they are tested without a server; scripts/smoke.ts drives the server.
 */
import fs from "node:fs";
import path from "node:path";
import { countOn, shiftDay } from "./on-this-day";
import { careerView, recordStr, type World } from "./world";
import { careerStrip } from "./career-strip";
import { countsInRecord } from "./methods";
import { NAV_GROUPS, OFF_NAV } from "./nav";
import { DIVISIONS, slugifyDivision } from "./divisions";
import { rankedBoxers, rankingDepth } from "./rankings";
import { LISTS } from "./records";
import { belts } from "./lineage";
import { fightYears } from "./fight-score";
import { mulberry32 } from "./prng";
import { orgsRanking, trainerLeaderboard } from "./team";
import { judgeStats } from "./officials";
import { ORGS_PAGE, PEOPLE_PAGE } from "./people-list";
import { countryList } from "./countries";

export type Locale = "en" | "ar";
const shows = (r: { mustShow?: string; alsoShow?: string[] }): string[] => [...(r.mustShow ? [r.mustShow] : []), ...(r.alsoShow ?? [])];
export interface SmokeRoute { path: string; kind: "page" | "api" | "svg" | "png" | "ics" | "embed" | "missing"; label: string; /** text the page must show (a search that has to find someone) */ mustShow?: string; /** more text it must show, when two routes to the same page each ask for something */ alsoShow?: string[]; /** not requested on the Arabic site: the path carries English the person typed, which the page rightly echoes */ englishOnly?: boolean }

/** Directories under app/[locale] whose URL has a parameter: every one must have a sampler below, or a new page escapes the check. */
export const DYNAMIC_PAGES = ["all-time/[list]", "bouts/[id]", "boxers/[slug]", "countries/[slug]", "events/[id]", "fight-of-the-year/[year]", "forum/[id]", "orgs/[slug]", "people/[slug]", "previews/[id]", "rankings/[division]", "titles/[slug]"] as const;

const first = <T,>(xs: T[]): T | undefined => xs[0];
const q = (s: string) => encodeURIComponent(s);

/** Representative paths. Everything with a distinct code path is sampled (retired, women's, upcoming, cancelled, draw, title fight...). */
export function smokeRoutes(w: World): SmokeRoute[] {
  const out: SmokeRoute[] = [];
  const page = (path: string, label: string) => out.push({ path, kind: "page", label });
  page("/", "home");
  for (const g of NAV_GROUPS) for (const i of g.items) page(i.href, `nav: ${i.label}`);
  for (const p of OFF_NAV) page(p, `off-nav: ${p}`);
  out.push({ path: "/developers", kind: "page", label: "developers: the API and the embed builder", mustShow: "Public API", alsoShow: ["Embeds", "What to embed"] }); // reached from the account menu, not the rail

  const boxers = [...w.boxers].sort((a, b) => b.rating - a.rating);
  const star = boxers[0], retired = boxers.find((b) => !b.active && b.bouts > 5 && b !== star), woman = boxers.find((b) => b.sex === "female"), debut = w.boxers.find((b) => b.bouts <= 1);
  for (const [b, label] of [[star, "top-rated fighter"], [retired, "retired fighter"], [woman, "women's fighter"], [debut, "fighter with almost no fights"]] as const) if (b) page(`/boxers/${b.slug}`, label);
  // a fighter whose history Ringside holds only in part: the page shows the supplier's career total, and says so (a partial load; none in the demo league)
  const partial = boxers.find((b) => careerView(b).source === "supplier");
  if (partial) out.push({ path: `/boxers/${partial.slug}`, kind: "page", label: "fighter with a partial history (the supplier's career total shown)", mustShow: recordStr(partial) });
  // the strip is drawn only for a career held in part with at least one fight counted (a fighter with a supplier total and nothing held, or more held than the total, has none to draw)
  const stripped = boxers.find((b) => { const c = careerView(b); return c.source !== "loaded" && careerStrip({ dates: (w.boutsByBoxer.get(b.id) ?? []).filter((x) => !x.upcoming && countsInRecord(x.method)).map((x) => x.date), total: c.total, turnedPro: b.turnedPro, debutDate: b.debutDate }) !== null; });
  if (stripped) out.push({ path: `/boxers/${stripped.slug}`, kind: "page", label: "fighter with a partial history: the years held are drawn on the career strip", mustShow: "Fights held by year" });
  // a fighter the load kept although the supplier's own fight list contradicts its career total: the page shows the total and says the two disagree
  const disputed = boxers.find((b) => careerView(b).source === "disputed");
  if (disputed) out.push({ path: `/boxers/${disputed.slug}`, kind: "page", label: "fighter whose record the supplier's own fight list contradicts", mustShow: "disagree", englishOnly: true });
  // a league loaded in part: the rankings need five fights each, so divisions can be empty, and the pages must say why
  if (rankingDepth(w).partialShare > 0.5) {
    out.push({ path: "/rankings", kind: "page", label: "rankings of a league loaded in part (says why divisions are thin)", mustShow: "count only the fights Ringside holds" });
    const bare = DIVISIONS.find((d) => rankedBoxers(w, d.name, "male").length === 0);
    if (bare) out.push({ path: `/rankings/${slugifyDivision(bare.name)}`, kind: "page", label: "an empty division of a league loaded in part", mustShow: "has the five fights on record" });
  }
  // country pages: the country with the most fighters, the one with the fewest, and one nobody is from (a 404)
  const countries = countryList(w);
  if (countries.length) { page(`/countries/${countries[0].slug}`, "country with the most fighters"); if (countries.length > 1) page(`/countries/${countries[countries.length - 1].slug}`, "country with the fewest fighters"); }
  out.push({ path: "/countries/atlantis", kind: "missing", label: "a country nobody is from" });
  // a decision whose scores the supplier gave without the judges: the bout page shows them as given, and says what they do not say
  const scoredBout = w.bouts.find((b) => b.vendorScores?.length && !(w.scorecardsByBout.get(b.id)?.length));
  if (scoredBout) page(`/bouts/${scoredBout.id}`, "bout with the supplier's scores (no judges named)");
  const reported = w.bouts.find((b) => b.reportScores?.length && !(w.scorecardsByBout.get(b.id)?.length)); // round 344
  if (reported) page(`/bouts/${reported.id}`, "bout with the scores a report gives");
  const fromWiki = w.bouts.find((b) => b.wikiScores && !b.vendorScores?.length && !b.reportScores && !(w.scorecardsByBout.get(b.id)?.length)); // round 346
  if (fromWiki) page(`/bouts/${fromWiki.id}`, "bout with the scores its Wikipedia article gives");
  // the sanctioning bodies' official lists, when the league has them: a division's list for a body, and a fighter who is on one (badge on the fighter page)
  const firstList = [...w.official.byDivision.values()].flat()[0];
  if (firstList) page(`/rankings/${slugifyDivision(firstList.division)}?list=${firstList.body.toLowerCase()}`, `official ${firstList.body} list`);
  const listed = boxers.find((b) => w.official.byBoxer.has(b.id));
  if (listed) page(`/boxers/${listed.slug}`, "fighter on an official list (badge)");
  if (star && woman) page(`/compare?a=${star.slug}&b=${boxers[1].slug}`, "matchup");
  page(`/boxers?q=${q("southpaw welterweights with 10+ KOs")}`, "plain-English search");
  page("/boxers?sex=female", "women's fighter list");
  // a name with a letter missing must still find the fighter (the nearest spellings are offered instead of an empty page): the best-rated fighter with a surname long enough to lose a letter
  const longName = boxers.find((b) => b.name.split(" ").slice(-1)[0].length >= 6);
  if (longName) {
    const p = longName.name.split(" "), last = p[p.length - 1];
    out.push({ path: `/boxers?q=${q(`${p.slice(0, -1).join(" ")} ${last.slice(0, 2)}${last.slice(3)}`)}`, kind: "page", label: "fighter search with a letter missing", mustShow: longName.name, englishOnly: true });
  }
  page("/boxers?page=2", "second page of the fighter list");
  for (const [qs, label] of [["sort=ko", "fighters ordered by knockout rate"], ["sort=recent&status=active", "active fighters, latest fight first"], ["sort=wins&stance=Southpaw&status=retired", "retired southpaws by wins"], ["sort=nonsense&status=both&country=Atlantis", "unknown control values and a country nobody is from"]] as const) page(`/boxers?${qs}`, label);
  page("/boxers?page=9999", "page number beyond the end");
  const yr = [...new Set(w.events.filter((e) => !e.upcoming && e.status !== "cancelled").map((e) => e.date.slice(0, 4)))].sort()[0];
  if (yr) { page(`/events?year=${yr}`, "events of one year"); page(`/events?year=${yr}&page=2`, "second page of a year's events"); }

  const upcoming = w.bouts.filter((b) => b.upcoming && b.status !== "cancelled");
  const bouts: [string, ((b: (typeof w.bouts)[number]) => boolean)][] = [
    ["decision", (b) => b.method === "UD" && !b.title], ["knockout", (b) => b.method === "KO"], ["title fight", (b) => !!b.title && !!b.winnerId],
    ["draw", (b) => b.method === "DRAW"], ["cancelled bout", (b) => b.status === "cancelled"], ["no result yet", (b) => !b.upcoming && !b.method && b.status !== "cancelled"],
  ];
  const pool = w.bouts.filter((b) => !b.upcoming || b.status === "cancelled");
  for (const [label, test] of bouts) { const b = pool.find(test); if (b) page(`/bouts/${b.id}`, `bout: ${label}`); }
  const up = first(upcoming);
  if (up) { page(`/bouts/${up.id}`, "bout: upcoming"); page(`/previews/${up.id}`, "fight preview"); }

  const events: [string, (e: (typeof w.events)[number]) => boolean][] = [
    ["completed card", (e) => !e.upcoming && e.status !== "cancelled"], ["upcoming card", (e) => e.upcoming && e.status !== "cancelled" && e.status !== "postponed"],
    ["postponed card", (e) => e.status === "postponed"], ["cancelled card", (e) => e.status === "cancelled"],
  ];
  for (const [label, test] of events) { const e = [...w.events].reverse().find(test); if (e) page(`/events/${e.id}`, `event: ${label}`); }

  const roles = (r: string) => [...w.people.values()].find((p) => w.roles.get(p.id)?.has(r));
  for (const r of ["trainer", "manager", "judge", "referee"]) { const p = roles(r); if (p) page(`/people/${p.slug}`, `person: ${r}`); }
  // the leaderboards are paged and have a name filter: a trainer below the first page must be on the second, and a judge spelt with a letter missing must still be found
  const trainers = trainerLeaderboard(w, 4);
  if (trainers.length > PEOPLE_PAGE) out.push({ path: "/people?role=trainer&page=2", kind: "page", label: "second page of the trainer leaderboard", mustShow: trainers[PEOPLE_PAGE].person.name });
  const judge = judgeStats(w).judges.find((j) => j.person.name.split(" ").slice(-1)[0].length >= 6);
  if (judge) {
    const p = judge.person.name.split(" "), last = p[p.length - 1];
    out.push({ path: `/people?role=judge&q=${q(`${p.slice(0, -1).join(" ")} ${last.slice(0, 2)}${last.slice(3)}`)}`, kind: "page", label: "judge search with a letter missing", mustShow: judge.person.name, englishOnly: true });
  }
  page("/people?role=trainer&page=9999", "trainer leaderboard page beyond the end");
  for (const q of ["role=trainer&sort=win", "role=trainer&sort=name&dir=desc", "role=manager&sort=titles", "role=judge&sort=majority&dir=asc", "role=judge&sort=home", "role=referee&sort=rate", "role=referee&sort=avg&dir=asc&q=a", "role=trainer&sort=nonsense&dir=sideways"]) page(`/people?${q}`, `corners and officials sorted (${q})`);
  // gyms and promotions are paged and filterable too: a gym below the first page must be on the second, and a promotion spelt with a letter missing must be found
  const { gyms: rankedGyms, promos: rankedPromos } = orgsRanking(w);
  if (rankedGyms.length > ORGS_PAGE) out.push({ path: "/orgs?kind=gym&page=2", kind: "page", label: "second page of the gyms", mustShow: rankedGyms[ORGS_PAGE].o.name });
  const promo = rankedPromos.find((x) => x.o.name.split(" ").slice(-1)[0].length >= 6);
  if (promo) {
    const p = promo.o.name.split(" "), last = p[p.length - 1];
    out.push({ path: `/orgs?kind=promotion&q=${q(`${p.slice(0, -1).join(" ")} ${last.slice(0, 2)}${last.slice(3)}`.trim())}`, kind: "page", label: "promotion search with a letter missing", mustShow: promo.o.name, englishOnly: true });
  }
  page("/orgs?kind=gym&page=9999", "gym list page beyond the end");
  // the long lists on an organisation's or a person's page are paged, each with its own key: page 2 of the mostBy promotion's events must show the 13th event
  const mostBy = <T,>(items: T[], n: (x: T) => number) => items.reduce<T | undefined>((m, x) => (m === undefined || n(x) > n(m) ? x : m), undefined);
  const eventsOf = (id: number) => w.events.filter((e) => e.promoterOrgId === id).sort((x, y) => y.date.localeCompare(x.date));
  const promoter = mostBy([...w.orgs.values()].filter((o) => o.kind === "promotion"), (o) => eventsOf(o.id).length);
  if (promoter && eventsOf(promoter.id).length > 12) {
    const evs = eventsOf(promoter.id), firstPage = new Set(evs.slice(0, 12).map((e) => e.name));
    const next = evs.slice(12).find((e) => !firstPage.has(e.name));
    out.push({ path: `/orgs/${promoter.slug}?events=2`, kind: "page", label: "second page of a promotion's events", ...(next ? { mustShow: next.name } : {}) });
    page(`/orgs/${promoter.slug}?events=9999`, "a promotion's events beyond the end");
  }
  const body = mostBy([...w.orgs.values()].filter((o) => o.kind === "sanctioning_body"), (o) => w.bouts.filter((b) => b.titleOrgId === o.id && !b.upcoming && b.method).length);
  if (body && w.bouts.filter((b) => b.titleOrgId === body.id && !b.upcoming && b.method).length > 15) page(`/orgs/${body.slug}?fights=2`, "second page of a sanctioning body's title fights");
  for (const role of ["judge", "referee"] as const) {
    const who = mostBy([...w.people.values()].filter((p) => w.roles.get(p.id)?.has(role)), (p) => (w.officialsByPerson.get(p.id) ?? []).filter((o) => o.role === role).length);
    if (who && (w.officialsByPerson.get(who.id) ?? []).filter((o) => o.role === role).length > 12) page(`/people/${who.slug}?${role === "judge" ? "judged" : "refereed"}=2`, `second page of the bouts a ${role} officiated`);
  }
  const stabler = mostBy([...w.people.values()].filter((p) => w.roles.get(p.id)?.has("trainer")), (p) => (w.stintsByPerson.get(p.id) ?? []).length);
  if (stabler) page(`/people/${stabler.slug}?stable=2`, "a trainer's stable, page 2 (the last page when it has just one)");
  page("/rankings/welterweight?page=9999", "division ranking page beyond the end");
  page("/rankings/welterweight?q=zzzq", "division ranking filter that finds no one");
  const org = (kind: string) => [...w.orgs.values()].find((o) => o.kind === kind);
  for (const k of ["gym", "promotion", "sanctioning_body"]) { const o = org(k); if (o) page(`/orgs/${o.slug}`, `org: ${k}`); }
  for (const b of belts(w).slice(0, 2)) page(`/titles/${b.slug}`, `belt: ${b.title}`);

  const div = boxers.find((b) => b.sex === "male")?.weightClass;
  page("/forum", "the forum board (empty, until someone writes)");
  page("/forum/rules", "the forum rules");
  page("/review/forum", "the forum moderation page, signed out");
  page("/review/updates", "the source updates page, signed out");
  if (div) page(`/rankings/${slugifyDivision(div)}`, "division ranking");
  if (div) { for (const q of ["sort=ko&dir=desc", "sort=name", "sort=rank&dir=desc", "sort=last&dir=asc&q=a", "sort=nonsense&dir=sideways"]) page(`/rankings/${slugifyDivision(div)}?${q}`, `division ranking sorted (${q})`); }
  if (woman) page(`/rankings/${slugifyDivision(woman.weightClass)}?sex=female`, "women's division ranking");
  for (const l of [LISTS.find((x) => x.subject === "boxer"), LISTS.find((x) => x.subject === "bout"), LISTS.find((x) => x.subject === "reign")]) if (l) page(`/all-time/${l.id}`, `all-time: ${l.id}`);
  const y = fightYears(w)[0];
  if (y !== undefined) page(`/fight-of-the-year/${y}`, "fight of the year");

  // on this day: the busiest date, one with nothing on it, the leap day, and a date that does not exist (a 404, not a quietly different page)
  const days = Array.from({ length: 366 }, (_, i) => shiftDay("01-01", i)).map((k) => ({ k, n: countOn(w, k).fights + countOn(w, k).births }));
  const busiest = days.reduce((a, b) => (b.n > a.n ? b : a)), quiet = days.find((d) => d.n === 0);
  if (busiest.n > 0) page(`/on-this-day?d=${busiest.k}`, "on this day: busiest date");
  if (quiet) page(`/on-this-day?d=${quiet.k}`, "on this day: a date with nothing on it");
  page("/on-this-day?d=02-29", "on this day: leap day");
  out.push({ path: "/on-this-day?d=02-30", kind: "missing", label: "on this day: a date that does not exist" });

  if (star) {
    out.push({ path: `/api/fighters?q=${q(star.name.slice(0, 4))}`, kind: "api", label: "api: fighter search" });
    out.push({ path: `/api/search?q=${q(star.name.slice(0, 4))}`, kind: "api", label: "api: search" });
    out.push({ path: `/api/watch?slugs=${star.slug}`, kind: "api", label: "api: watchlist" });
    out.push({ path: `/api/fighter-card/${star.slug}?lang=ar`, kind: "api", label: "api: fighter hover card, in Arabic" });
    out.push({ path: `/api/watch/digest?slugs=${star.slug}&since=2000-01-01&lang=ar`, kind: "api", label: "api: watchlist digest, in Arabic" });
    const topDivision = slugifyDivision(star.weightClass);
    out.push({ path: "/api/v1/divisions", kind: "api", label: "public api: divisions" });
    out.push({ path: "/api/v1/fighters?limit=5", kind: "api", label: "public api: fighters" });
    out.push({ path: `/api/v1/fighters/${star.slug}?lang=ar`, kind: "api", label: "public api: one fighter, in Arabic" });
    out.push({ path: `/api/v1/rankings/${topDivision}?limit=5`, kind: "api", label: "public api: a ranking" });
    out.push({ path: "/api/v1/events?when=recent&limit=3", kind: "api", label: "public api: recent events" });
    out.push({ path: "/api/v1/openapi.json", kind: "api", label: "public api: the OpenAPI description" });
    out.push({ path: `/embed/en/fighter/${star.slug}`, kind: "embed", label: "embed: a fighter card", mustShow: star.name });
    out.push({ path: `/embed/ar/fighter/${star.slug}?theme=light`, kind: "embed", label: "embed: a fighter card, in Arabic, light" });
    out.push({ path: `/embed/en/rankings/${topDivision}?limit=5`, kind: "embed", label: "embed: a ranking" });
    out.push({ path: `/embed/ar/rankings/${topDivision}?limit=3&theme=light`, kind: "embed", label: "embed: a ranking, in Arabic, light" });
    out.push({ path: `/api/watch/digest?slugs=${star.slug}`, kind: "api", label: "api: watchlist digest, a first visit" });
    const card = [...w.events].reverse().find((e) => e.upcoming) ?? w.events[w.events.length - 1], fight = w.bouts[w.bouts.length - 1];
    out.push({ path: "/feeds/calendar.ics", kind: "ics", label: "calendar: the next cards" });
    out.push({ path: `/feeds/calendar.ics?slugs=${star.slug}&days=365&lang=ar`, kind: "ics", label: "calendar: a watchlist, in Arabic" });
    if (card) out.push({ path: `/feeds/calendar.ics?event=${card.id}`, kind: "ics", label: "calendar: one card" });
    if (fight) out.push({ path: `/feeds/calendar.ics?bout=${fight.id}&lang=ar`, kind: "ics", label: "calendar: one fight, in Arabic" });
    out.push({ path: `/api/scout/${star.slug}`, kind: "api", label: "api: scouting report" });
    out.push({ path: `/api/art/portrait/${star.slug}.svg`, kind: "svg", label: "portrait image" });
  }
  if (up) out.push({ path: `/api/preview/${up.id}`, kind: "api", label: "api: preview article" });
  // share cards: a real PNG for each kind of page that has one, in both languages (the Arabic card loads its own font)
  const png = (path: string, label: string) => out.push({ path, kind: "png", label: `share card: ${label}` });
  if (star) png(`/boxers/${star.slug}/opengraph-image`, "fighter");
  const anyBout = w.bouts.find((b) => !b.upcoming && b.status !== "cancelled");
  if (anyBout) png(`/bouts/${anyBout.id}/opengraph-image`, "bout");
  const anyEvent = w.events[0];
  if (anyEvent) png(`/events/${anyEvent.id}/opengraph-image`, "event");
  const anyDivision = DIVISIONS.find((d) => rankedBoxers(w, d.name, "male").length > 0) ?? DIVISIONS[0];
  png(`/rankings/${slugifyDivision(anyDivision.name)}/opengraph-image`, "division ranking");
  const anyBelt = belts(w)[0];
  if (anyBelt) png(`/titles/${anyBelt.slug}/opengraph-image`, "belt");
  const topCountry = countryList(w)[0];
  if (topCountry) png(`/countries/${topCountry.slug}/opengraph-image`, "country");
  const [m1, m2] = boxers.filter((b) => b.bouts >= 5);
  if (m1 && m2) { png(`/api/og/compare?a=${m1.slug}&b=${m2.slug}&lang=en`, "matchup"); png(`/api/og/compare?a=${m1.slug}&b=${m2.slug}&lang=ar`, "matchup (Arabic)"); }
  out.push({ path: "/this-page-does-not-exist", kind: "missing", label: "unknown page" });
  out.push({ path: "/forum/99999", kind: "missing", label: "a forum thread that does not exist (the sample of forum/[id]: a thread needs an account database, which a smoke league has none of)" });
  // an old or mistyped fighter link: a real 404 that offers the fighter they meant (English only: the Arabic page offers the name in Arabic)
  // the mistyped address must not be another fighter's real one: in a league of numbered names (fighter-1414 and fighter-14144) cutting one letter can land on a fighter
  const mistyped = mistypeTarget(boxers);
  if (mistyped) out.push({ path: `/boxers/${mistyped.slug.slice(0, -1)}`, kind: "missing", label: "mistyped fighter link (offers the fighter they meant)", ...(mistyped.name.length <= 60 && /^[\p{L}\p{N} .'’-]+$/u.test(mistyped.name) ? { mustShow: mistyped.name } : {}) }); // a name of 60 letters or more is not a mistype anyone makes (the hostile league's 300-letter name, whose address is cut at 100), and a name with markup characters reaches the page JSON-escaped twice: the route is still checked to be a real 404, and the hostile run checks the markup is not on the page
  // one request per path, but a later route's "must show" is not lost when an earlier one (the nav) took the path first
  const seen = new Map<string, SmokeRoute>();
  return out.filter((r) => { const first = seen.get(r.path); if (!first) { seen.set(r.path, r); return true; } if (r.mustShow) { if (!first.mustShow) first.mustShow = r.mustShow; else if (!shows(first).includes(r.mustShow)) (first.alsoShow ??= []).push(r.mustShow); first.label = `${first.label}; ${r.label}`; } return false; });
}

/** `n` of the items, the same ones every time for a seed, in no particular order (all of them when `n` is as many as there are). */
function sample<T>(items: T[], n: number, seed: number): T[] {
  if (n >= items.length) return items;
  const r = mulberry32(seed);
  return items.map((x) => ({ x, k: r() })).sort((a, b) => a.k - b.k).slice(0, n).map((e) => e.x);
}

/**
 * Many more pages than `smokeRoutes`, for hunting what only some records trip: up to `perKind` of every kind of page with a parameter (fighters, bouts, events,
 * people, organisations, previews, belts), plus every division's ranking for both sexes, every all-time list, every fight-of-the-year and a head to head for the
 * fighters of each sampled bout. Fighters are chosen to include the extremes (the most and the fewest fights, the oldest and youngest, no facts at all) before
 * the random ones. The same league and seed always give the same pages.
 */
export function crawlRoutes(w: World, perKind: number, seed = 5): SmokeRoute[] {
  const out: SmokeRoute[] = [];
  const page = (path: string, label: string) => out.push({ path, kind: "page", label });
  const byBouts = [...w.boxers].sort((a, b) => b.bouts - a.bouts || a.id - b.id);
  const unknown = w.boxers.filter((b) => b.reachCm === null || b.heightCm === null || b.birthYear === null || b.stance === null);
  const extremes = [...byBouts.slice(0, 5), ...byBouts.slice(-5), ...unknown.slice(0, 5), ...[...w.boxers].filter((b) => b.age !== null).sort((a, b) => (b.age ?? 0) - (a.age ?? 0)).slice(0, 3)];
  const fighters = [...new Map([...extremes, ...sample(w.boxers, perKind, seed)].map((b) => [b.id, b])).values()];
  for (const b of fighters) page(`/boxers/${b.slug}`, "crawl: fighter");
  const bouts = sample(w.bouts, perKind, seed + 1);
  for (const b of bouts) page(`/bouts/${b.id}`, "crawl: bout");
  for (const b of bouts.slice(0, Math.ceil(perKind / 2))) { const red = w.byId.get(b.redId), blue = w.byId.get(b.blueId); if (red && blue) page(`/compare?a=${red.slug}&b=${blue.slug}`, "crawl: head to head"); }
  for (const b of sample(w.bouts.filter((x) => x.upcoming && x.status !== "cancelled"), perKind, seed + 2)) page(`/previews/${b.id}`, "crawl: preview");
  for (const e of sample(w.events, perKind, seed + 3)) page(`/events/${e.id}`, "crawl: event");
  for (const p of sample([...w.people.values()], perKind, seed + 4)) page(`/people/${p.slug}`, "crawl: person");
  for (const o of sample([...w.orgs.values()], perKind, seed + 5)) page(`/orgs/${o.slug}`, "crawl: organisation");
  for (const c of sample(countryList(w), perKind, seed + 6)) page(`/countries/${c.slug}`, "crawl: country");
  for (const b of belts(w)) page(`/titles/${b.slug}`, "crawl: belt");
  for (const d of new Set(w.boxers.map((b) => `${b.sex}|${b.weightClass}`))) { const [sex, name] = d.split("|"); page(`/rankings/${slugifyDivision(name)}${sex === "female" ? "?sex=female" : ""}`, "crawl: division ranking"); }
  for (const l of LISTS) page(`/all-time/${l.id}`, "crawl: all-time list");
  for (const y of fightYears(w)) page(`/fight-of-the-year/${y}`, "crawl: fight of the year");
  const seen = new Set<string>();
  return out.filter((r) => (seen.has(r.path) ? false : (seen.add(r.path), true)));
}

const strip = (html: string) => html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");

/** What the reader would see, with no markup, scripts or styles. */
export const visibleText = (html: string): string => strip(html);

/**
 * Everything wrong with one response, as short messages (empty = fine). Page checks: a 200, a language and direction that
 * match the URL, exactly one-or-more h1, and no sign of a rendering slip in the text a reader sees (undefined, NaN,
 * [object Object], Infinity, an unfilled {placeholder}, a stack trace or Next's error page).
 */
export function problemsIn(route: SmokeRoute, locale: Locale, status: number, contentType: string, body: string, known?: Set<string>): string[] {
  const bad: string[] = [];
  if (route.kind === "missing") {
    // Next streams a not-found page's content as flight data that the browser renders (a visitor with JavaScript sees the page;
    // one without sees nothing, PLAN.md §29), so the heading is looked for in the markup or the payload, and a real 404 plus noindex are required
    if (status !== 404) bad.push(`expected 404, got ${status}`);
    if (!/noindex/.test(body)) bad.push("the 404 page is not marked noindex");
    if (!/<h1|\\?"h1\\?"/i.test(body)) bad.push("the 404 page has no heading anywhere in its response");
    if (locale === "en") for (const m of shows(route)) if (!body.includes(m)) bad.push(`the 404 page does not offer "${m}"`);
    return bad;
  }
  if (status !== 200) return [`status ${status}`];
  if (route.kind === "api") {
    if (!/json/.test(contentType)) bad.push(`not JSON (${contentType})`);
    else { try { JSON.parse(body); } catch { bad.push("invalid JSON"); } }
    return bad;
  }
  if (route.kind === "ics") { // a calendar a calendar app will read: the right type, whole, CRLF lines, none over 75 octets
    if (!/text\/calendar/.test(contentType)) bad.push(`not a calendar (${contentType})`);
    if (!body.startsWith("BEGIN:VCALENDAR\r\n") || !body.endsWith("END:VCALENDAR\r\n")) bad.push("not a whole VCALENDAR");
    if (/[^\r]\n/.test(body)) bad.push("a line break that is not CRLF");
    const long = body.split("\r\n").find((l) => new TextEncoder().encode(l).length > 75);
    if (long) bad.push(`a line over 75 octets: ${long.slice(0, 40)}…`);
    if ((body.match(/BEGIN:VEVENT/g) ?? []).length !== (body.match(/END:VEVENT/g) ?? []).length) bad.push("an event that does not end");
    return bad;
  }
  if (route.kind === "embed") { // a widget for another site's frame: bare HTML, a link back that opens in a new tab, and never something a search engine may list
    if (!/html/.test(contentType)) bad.push(`not HTML (${contentType})`);
    if (!/target="_blank"[^>]*rel="noopener"/.test(body)) bad.push("no link back to Ringside that opens in a new tab");
    if (/<nav\b|<header\b|id="side-nav"|class="skip-link"/.test(body)) bad.push("site chrome inside an embed");
    if (!/name="robots" content="noindex/.test(body)) bad.push("an embed that search engines may list");
    if (!/<title>[^<]+<\/title>/.test(body)) bad.push("an embed with no title for its frame");
    if (!/<main\b/.test(body)) bad.push("an embed with no main landmark");
    if (route.mustShow && locale === "en" && !decode(body.replace(/<[^>]*>/g, " ")).includes(route.mustShow)) bad.push(`the embed does not show "${route.mustShow}"`);
    return bad;
  }
  if (route.kind === "png") { // a share card: a real image, not an error page that happens to be 200
    if (!/image\/png/.test(contentType)) bad.push(`not a PNG (${contentType})`);
    return bad;
  }
  if (route.kind === "svg") {
    if (!/image\/svg\+xml/.test(contentType)) bad.push(`not an SVG (${contentType})`);
    if (!body.startsWith("<svg")) bad.push("body is not an SVG document");
    return bad;
  }
  if (!/html/.test(contentType)) bad.push(`not HTML (${contentType})`);
  const dir = locale === "ar" ? "rtl" : "ltr";
  if (!new RegExp(`<html[^>]*lang="${locale}"`).test(body)) bad.push(`<html lang> is not "${locale}"`);
  if (!new RegExp(`<html[^>]*dir="${dir}"`).test(body)) bad.push(`<html dir> is not "${dir}"`);
  if (!/<h1[\s>]/i.test(body)) bad.push("no <h1>");
  // the picture the fighter page waits on is fetched first, not lazily (a lazy hero image is the slowest way to paint the page)
  // a fighter with no licensed photo has a name plate (no picture to fetch first): only a page that has a portrait picture must mark it
  if (route.label === "top-rated fighter" && !/<img[^>]*fetchpriority="high"/i.test(body) && !/font-extrabold uppercase leading-none tracking-wide text-ink\/90/.test(body)) bad.push("the fighter page's portrait is not marked fetchpriority=high");
  if (route.label === "home") {
    // the home page's two commitments: one heading (the next fight, or the brand line between seasons) and a question box that goes to /ask
    if ((body.match(/<h1[\s>]/gi) ?? []).length !== 1) bad.push("the home page should have exactly one <h1>");
    if (!/<h2[^>]*\sid="ask"/.test(body)) bad.push("the home page has no ask-the-data section");
    if (!new RegExp(`<form[^>]*\\saction="${locale === "ar" ? "/ar" : ""}/ask"`).test(body)) bad.push("the home page's question box does not go to /ask");
  }
  const text = visibleText(body);
  if (locale === "en") for (const m of shows(route)) if (!text.includes(m)) bad.push(`the page does not show "${m}"`);
  const slips: [RegExp, string][] = [
    [/\bundefined\b/, "the word 'undefined'"], [/\bNaN\b/, "NaN"], [/\[object Object\]/, "[object Object]"], [/(?<![A-Za-z])-?Infinity\b/, "Infinity"],
    [/\{[a-zA-Z]+\}/, "an unfilled {placeholder}"], [/Application error|Internal Server Error|This page couldn.t load|digest:/i, "an error page"],
    [/\bnull\b(?! of)/, "the word 'null'"],
  ];
  // on a real league a name can contain a word the slips look for (an event called "Infinity Sun-Rise Boxing"): the names the league carries are blanked first
  const slipText = known ? blankKnown(text, known) : text;
  for (const [re, what] of slips) { const m = slipText.match(re); if (m) bad.push(`${what} in the page text: "…${slipText.slice(Math.max(0, (m.index ?? 0) - 40), (m.index ?? 0) + 40).trim()}…"`); }
  return bad;
}

/**
 * English left behind on an Arabic page. Looked for in the page's own HTML (client components are rendered into it too):
 *  - any Latin word of three or more letters in the text a reader sees, in the title or in the description, one block of text at a time,
 *  - any attribute a reader's tools announce (aria-label, title, placeholder, alt) that has Latin words and no Arabic.
 * Not counted: brand and technical terms (`LATIN_OK`), text inside an element marked `lang="en"` (words that are English by nature, such as a
 * data source's name or a validator message, which a screen reader should say in English anyway), and ALL-CAPS abbreviations of five letters or fewer.
 * Only meaningful for the demo league, whose names are all transliterated; a real feed's untransliterated names would be flagged.
 */
export const LATIN_OK = [/\bRingside\b/g, /\bElo\b/g, /\bPCA\b/g, /\bClaude\b/g, /\bEnglish\b/g /* the language switch names the other language in itself */, /\bnpm run [\w:-]+/g, /\bhttps?\b/g /* a protocol name, written as it is in Arabic prose too */, /\bsample\.json\b/g, /\bdata:check\b/g, /Demo earnings list \(simulated\)/g /* the demo provider's own source label */,
  /\b(?:Olympedia|BoxRec|CompuBox|Wikidata|Wikimedia|Commons|Forbes|Sportico|ESPN|BoxingScene|Boxing Data API)\b/g /* other organisations' names */, /\blib\/providers\b/g, /\bPLAN\.md\b/g, /\bdemo\b/g /* the demo provider's name, shown as a data source */,
  /\blog-loss\b/g, /\bBrier\b/g /* statistics terms the Data page keeps in Latin until a native reviewer decides on an Arabic wording */];
const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
/** Removes every element that matches `open` (an opening tag, tag name in group 1), with whatever is inside it (nested elements of the same name included). */
function withoutElements(html: string, open: RegExp): string {
  let out = html;
  for (let guard = 0; guard < 5000; guard++) {
    const m = open.exec(out);
    if (!m) return out;
    const tag = m[1].toLowerCase(), re = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
    re.lastIndex = m.index + m[0].length;
    let depth = 1, end = -1, x: RegExpExecArray | null;
    while ((x = re.exec(out))) { depth += x[1] ? -1 : /\/>$/.test(x[0]) ? 0 : 1; if (depth === 0) { end = x.index + x[0].length; break; } }
    out = out.slice(0, m.index) + " " + (end < 0 ? "" : out.slice(end));
  }
  return out;
}
/** Removes every element marked lang="en": words that are English by nature, which are not part of the Arabic text around them. */
export const withoutEnglishIslands = (html: string): string => withoutElements(html, /<([a-z][a-z0-9]*)\b[^>]*\slang="en"[^>]*>/i);
/** Removes every element that keeps its own left-to-right order: `<bdi>`, `dir="ltr"`, the `ltr-fixed` class. */
const withoutIsolates = (html: string): string => withoutElements(withoutElements(html, /<(bdi)\b[^>]*>/i), /<([a-z][a-z0-9]*)\b[^>]*(?:\sdir="ltr"|\sclass="[^"]*\bltr-fixed\b[^"]*")[^>]*>/i);

/**
 * A record ("23-4-1") that an Arabic sentence would show backwards. After an Arabic letter the digits count as Arabic numbers and the hyphens between them no longer
 * hold them together, so the right-to-left order flips the record to "1-4-23": a fighter with 23 wins is shown with 1. The browser does this to any run of text in one
 * block; the cure is to isolate the record (`<bdi dir="ltr">`, or `isolateNumeric` for a value put into a translated sentence). Looked for in the page's HTML, one block of
 * text at a time (an element that starts a new line ends a block; an inline one does not): an Arabic letter, a space or a symbol, then a record, with nothing isolating the record.
 * A record on its own in a cell, or after only digits and symbols, reads correctly and is not flagged.
 */
export function flippedRecords(html: string): string[] {
  const body = withoutIsolates(withoutEnglishIslands(html.replace(/<head[\s\S]*?<\/head>/i, "").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " "))).replace(/\u2066[^\u2069]*\u2069/g, " ");
  const blocks = body.replace(/<\/?(?:div|p|li|ul|ol|td|th|tr|table|thead|tbody|section|article|header|footer|main|nav|h[1-6]|details|summary|form|label|br|option|select|figure|figcaption|dl|dt|dd|svg)\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, "").split("\n");
  const out: string[] = [];
  for (const raw of blocks) {
    const text = decode(raw).replace(/\s+/g, " ").trim();
    const m = text.match(/[\u0600-\u06ff][^\d]*?[\s·:(،,.]\(?(\d+(?:-\d+){2,})/) ?? text.match(/[\u0600-\u06ff][^\d]*?[\s(]([+−]\d[\d.,]*)/) ?? text.match(/[\u0600-\u06ff][^\d]*?[\s(](\d[\d.,]*\+)(?=[\s)،.]|$)/); // (or a signed number, or "20+": the right-to-left order draws the sign on the wrong side of the digits) // (or a signed number, which the right-to-left order draws with the sign after the digits) // a separator between them: with none the two are separate boxes of a flex row, not one run of text
    if (m) out.push(`"${text.slice(0, 90)}" (${m[1]})`);
  }
  return [...new Set(out)];
}

/**
 * The proper nouns a real league carries in the supplier's spelling (fighters, nicknames, events, venues, cities, belts, people, organisations), lower-cased. On a real
 * league there is no Arabic form of most of them until the enrichment step finds one, so a Latin-script name on an Arabic page is expected there, and listing every one
 * would bury the text that really is untranslated. The demo league has an Arabic form for every name, so its check stays strict (no names are passed).
 */
/** The first fighter (best first) whose address with its last letter cut is nobody's real address and still ends in a letter or digit (a league of numbered names may have none: then there is no such check). */
export function mistypeTarget<B extends { slug: string }>(boxersBestFirst: B[]): B | undefined {
  const slugs = new Set(boxersBestFirst.map((b) => b.slug));
  return boxersBestFirst.find((b) => { const cut = b.slug.slice(0, -1); return /[a-z0-9]$/i.test(cut) && !slugs.has(cut); });
}

/** Quote marks, straight and curly: a name with a nickname in quotes is the same name however the page quotes it. */
const unquote = (s: string) => s.replace(/["“”„«»]/g, "");

/** The words the site's own interface is made of (the English keys of the Arabic dictionary), three letters or more, lower-case: an untranslated sentence could only be made of these. */
let uiWords: Set<string> | null = null;
function uiVocabulary(): Set<string> {
  if (uiWords) return uiWords;
  const out = new Set<string>();
  try {
    const keys = Object.keys(JSON.parse(fs.readFileSync(path.join(process.cwd(), "i18n", "ar.json"), "utf8")) as Record<string, unknown>);
    for (const k of keys) for (const m of k.toLowerCase().matchAll(/[a-z][a-z'’-]{2,}/g)) out.add(m[0]);
  } catch { /* no dictionary beside this process: three-letter parts are then never taken as names */ }
  return (uiWords = out);
}

export function knownNames(w: World): Set<string> {
  const out = new Set<string>();
  const add = (v: string | null | undefined) => { if (v && v.trim()) out.add(unquote(v.trim().toLowerCase())); };
  const ui = uiVocabulary();
  for (const b of w.boxers) {
    add(b.name); add(b.nickname); add(b.birthPlace); add(b.residence); for (const a of b.aliases ?? []) add(a); add(b.photoCredit?.text);
    // a page that is short of room shows a surname (or a first name) on its own; a three-letter part ("Cao", "Tun") counts too unless it is one of the interface's own words, because an
    // untranslated interface string is made only of those (found on the first real-sized league: two surnames were reported as English)
    for (const part of b.name.split(/[\s]+/)) if (part.length >= 4 || (part.length === 3 && ui.size > 0 && !ui.has(part.toLowerCase()))) add(part);
  }
  for (const e of w.events) { add(e.name); add(e.venue); add(e.city); add(e.broadcaster); }
  for (const b of w.bouts) add(b.title);
  for (const p of w.people.values()) add(p.name);
  // the supplier's and Wikidata's own words that a page prints as they are: a honour's name, a venue picture's credit
  for (const hs of w.honoursByBoxer?.values() ?? []) for (const h of hs) add(h.label);
  for (const pic of w.pictureList ?? []) add(pic.credit.text);
  for (const o of w.orgs.values()) add(o.name);
  // a body's list names fighters who are not in the league (shown without a link, as the supplier spells them)
  for (const lists of w.official.byDivision.values()) for (const l of lists) for (const e of [...l.champions, ...l.contenders]) add(e.name);
  return out;
}

/**
 * Blanks every run of up to 14 words that is one of the known names, however the sentence around it is punctuated: a trailing full stop or Arabic comma ("Colorado."),
 * a closing bracket that belongs to the name ("(Postponed)"), the separators a title is set between, and an Arabic prefix letter glued to a Latin name ("وHi-Tech Satoford").
 */
/** Every run of three or more words that starts a longer known name ("Return of the Legends: Barrera vs."): a page description is cut at a length, and the name at its end goes with it. */
const prefixCache = new WeakMap<Set<string>, Set<string>>();
function knownPrefixes(known: Set<string>): Set<string> {
  let p = prefixCache.get(known);
  if (p) return p;
  p = new Set<string>();
  for (const name of known) {
    const w = name.split(/\s+/);
    if (w.length < 4) continue;
    for (let k = 3; k < w.length; k++) { const s = w.slice(0, k).join(" "); if (s.length >= 12) p.add(s); }
  }
  prefixCache.set(known, p);
  return p;
}

/** The known names in order, so "does some name start with this" is a binary search (used only where the text says it was cut: "…"). */
const sortedCache = new WeakMap<Set<string>, string[]>();
function startsSomeName(known: Set<string>, start: string): boolean {
  let a = sortedCache.get(known);
  if (!a) { a = [...known].sort(); sortedCache.set(known, a); }
  let lo = 0, hi = a.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid] < start) lo = mid + 1; else hi = mid; }
  return lo < a.length && a[lo].startsWith(start);
}

export function blankKnown(text: string, known: Set<string>): string {
  const words = [...text.matchAll(/\S+/g)].map((m) => ({ w: m[0], at: m.index ?? 0 }));
  const edge = (s: string) => unquote(s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}.]+$/gu, "").toLowerCase());
  const outer = (s: string) => unquote(s.replace(/^[\s·،,;:|—–"“”«»]+|[\s·،,;:|—–"“”«»]+$/g, "").toLowerCase());
  const prefixless = (s: string) => s.replace(/^[\u0600-\u06ff]{1,2}(?=[A-Za-z\u00c0-\u017f])/, "");
  const keep = new Array<boolean>(words.length).fill(true);
  // the end of the text first: a known name cut off where the page cut it (before its own words are taken as shorter names)
  const prefixes = knownPrefixes(known);
  for (let n = Math.min(24, words.length); n >= 3; n--) {
    const phrase = edge(words.slice(words.length - n).map((x) => x.w).join(" ").replace(/[…]+$/u, ""));
    if (prefixes.has(phrase)) { for (let k = words.length - n; k < words.length; k++) keep[k] = false; break; }
  }
  // a cut made in the middle of a word ("Auditorio Inam…"): the text says it was cut, and what is left starts a known name
  if (/…\s*$/u.test(text)) {
    for (let n = Math.min(24, words.length); n >= 1; n--) {
      const phrase = edge(words.slice(words.length - n).map((x) => x.w).join(" ").replace(/[…]+$/u, ""));
      if (phrase.length >= 6 && startsSomeName(known, phrase)) { for (let k = words.length - n; k < words.length; k++) keep[k] = false; break; }
    }
  }
  for (let i = 0; i < words.length; i++) {
    if (!keep[i]) continue;
    for (let n = Math.min(40, words.length - i); n >= 1; n--) {
      const phrase = prefixless(words.slice(i, i + n).map((x) => x.w).join(" "));
      const hit = [outer(phrase), edge(phrase), edge(phrase).replace(/\.+$/, "")].some((c) => c && known.has(c));
      if (hit) { for (let k = i; k < i + n; k++) keep[k] = false; i += n - 1; break; }
    }
  }
  return words.map((x, i) => (keep[i] ? x.w : " ")).join(" ");
}

export function arabicLeaks(html: string, known?: Set<string>): string[] {
  const out: string[] = [];
  const clean = (s: string) => LATIN_OK.reduce((t, re) => t.replace(re, " "), (known ? blankKnown(decode(s), known) : decode(s)).replace(/\bR\s+Ring\s*side\b/g, " ")).replace(/\b[A-Z]{2,5}\b/g, " ");
  const head = [...html.matchAll(/<title[^>]*>([^<]*)<\/title>/gi), ...html.matchAll(/<meta[^>]+(?:name|property)="(?:description|og:title|og:description|twitter:title|twitter:description)"[^>]+content="([^"]*)"/gi)].map((m) => m[1]);
  const body = withoutEnglishIslands(html.replace(/<head[\s\S]*?<\/head>/i, "")).replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
  const blocks = [...head.map((h) => ["head", h] as const), ...body.split(/<[^>]+>/).map((t) => ["text", t] as const)];
  for (const [where, text] of blocks) {
    const words = clean(text).match(/[A-Za-z][A-Za-z'’-]{2,}/g);
    if (words) out.push(`${where}: "${decode(text).trim().replace(/\s+/g, " ").slice(0, 80)}"`);
  }
  const attrs = withoutEnglishIslands(html);
  for (const m of attrs.matchAll(/\s(aria-label|title|placeholder|alt)="([^"]*)"/g)) {
    const v = clean(m[2]).trim();
    if (v && !/[\u0600-\u06ff]/.test(v) && /[A-Za-z]{3,}/.test(v)) out.push(`${m[1]}: "${decode(m[2]).slice(0, 80)}"`);
  }
  return [...new Set(out)];
}

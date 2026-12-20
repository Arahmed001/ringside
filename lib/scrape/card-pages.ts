/**
 * Round 229: pages about one held bout, for a second source of its weigh-in. The weigh-in scraper reads pages whose address says "weigh-in"; many
 * results, preview and live pages also print the official weights. `npm run scrape -- weigh-ins --cards` reads a site's pages whose address names
 * both boxers of a bout whose weights are not yet verified, from a site that did not already give them, of a card-like kind, dated within three
 * days of the fight. The same reader and checks decide what is a claim; the address only decides what is fetched.
 */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** The last word of a name, without "Jr." and the like, as it is written in an address ("Ortiz Jr." -> "ortiz"). */
export function slugSurname(name: string): string {
  const w = fold(name).replace(/[.,]/g, "").split(/\s+/).filter((x) => !/^(?:jr|sr|ii|iii|iv)$/.test(x));
  return (w.pop() ?? "").replace(/[^a-z-]/g, "");
}

export interface WantedBout { date: string; a: string; b: string; hosts: Set<string> }
const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };

/** Bouts with weigh-in claims (checked.jsonl) whose two boxers are not both verified, with the sites their claims came from. */
export function boutsWanting(checked: string): WantedBout[] {
  const want = new Map<string, WantedBout>(), verified = new Set<string>();
  for (const l of checked.split("\n")) {
    if (!l.trim()) continue;
    const d = JSON.parse(l);
    if (d.kind !== "weigh_in" || d.event?.fighters?.length !== 2) continue;
    const k = `${d.event.date}|${d.event.fighters.join("|")}`;
    if (d.status === "verified") verified.add(`${k}|${d.fighter}`);
    const w = want.get(k) ?? { date: d.event.date, a: d.event.fighters[0], b: d.event.fighters[1], hosts: new Set<string>() };
    if (d.sourceUrl) w.hosts.add(host(d.sourceUrl));
    want.set(k, w);
  }
  return [...want.entries()].filter(([k, w]) => !(verified.has(`${k}|${w.a}`) && verified.has(`${k}|${w.b}`))).map(([, w]) => w)
    .filter((w) => slugSurname(w.a).length >= 3 && slugSurname(w.b).length >= 3 && slugSurname(w.a) !== slugSurname(w.b));
}

/** An address of the kind that prints a card's weights: results, live, preview, card, start time, weights, running order, picks. */
export const CARD_URL = /results?|live|preview|card|start-time|weights?|tonight|ring-?walk|running-order|undercard|prediction|picks|how-to-watch/;
const day = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);

/** The bout a sitemap entry is about, or null: both surnames as words of the address, a card-like address, a site other than the bout's sources, and the
 * page's date (from the address, "/2019/3/16/", else the sitemap's lastmod) within three days of the fight. */
export function cardPageBout(url: string, lastmod: string | undefined, byWord: Map<string, WantedBout[]>): WantedBout | null {
  let p: string;
  try { p = fold(decodeURIComponent(new URL(url).pathname)); } catch { return null; }
  if (!CARD_URL.test(p)) return null;
  const words = new Set(p.split(/[/-]/));
  const m = p.match(/\/((?:19|20)\d\d)\/(\d{1,2})\/(\d{1,2})\//);
  const d = m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : lastmod?.slice(0, 10);
  if (!d) return null;
  for (const w of words) for (const b of byWord.get(w) ?? [])
    if (words.has(slugSurname(b.b)) && d >= day(b.date, -3) && d <= day(b.date, 3) && !b.hosts.has(host(url))) return b;
  return null;
}

/** Bouts by each boxer's address surname, for cardPageBout. */
export function indexBouts(bouts: WantedBout[]): Map<string, WantedBout[]> {
  const by = new Map<string, WantedBout[]>();
  for (const b of bouts) for (const [x, y] of [[b.a, b.b], [b.b, b.a]]) { const k = slugSurname(x); (by.get(k) ?? by.set(k, []).get(k)!).push({ ...b, a: x, b: y }); }
  return by;
}

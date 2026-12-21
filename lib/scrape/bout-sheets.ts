/**
 * Round 231: Golden Boy's weigh-in posts ("… Official Weights", "… Official Weigh-In") carry no weights in their text: they link to a PDF bout sheet
 * ("Click HERE for PDF of Bout Sheet") through an e-mail click counter (r20.rs6.net) that leads to a Dropbox share page. The sheet is read from
 * Dropbox's own download address for that share (`dl=1`).
 */

/** The bout-sheet link on a weigh-in post: the link on the "Click HERE for PDF of Bout Sheet" line, or null. */
export function sheetLink(html: string): string | null {
  const m = html.match(/<a\b[^>]*\bhref="([^"]+)"[^>]*>\s*(?:<[^>]+>\s*)*HERE\s*(?:<[^>]+>\s*)*<\/a>\s*(?:<[^>]+>\s*)*(?:&nbsp;|\s)*for\s+(?:the\s+)?PDF\s+of\s+(?:the\s+)?Bout\s+Sheet/i);
  return m ? m[1].replace(/&amp;/g, "&") : null;
}

/** A Dropbox share page's download address (`dl=1`); other addresses unchanged. */
export function directDownload(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { return url; }
  if (!/(^|\.)dropbox\.com$/i.test(u.hostname)) return url;
  u.searchParams.set("dl", "1");
  return u.href;
}

/** Follows a click counter's redirects (no page is read) to the address it leads to: at most five hops, http and https only. */
export async function followRedirects(url: string, contact: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  let at = url;
  for (let hop = 0; hop < 5; hop++) {
    if (/(^|\.)dropbox\.com$/i.test(new URL(at).hostname) || /\.pdf(?:$|[?#])/i.test(new URL(at).pathname)) return at;
    let res: Response;
    try { res = await fetchImpl(at, { method: "HEAD", redirect: "manual", headers: { "user-agent": `RingsideResearch/0.1 (+${contact})` }, signal: AbortSignal.timeout(20000) }); } catch { return null; }
    const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!loc) return null;
    let next: URL;
    try { next = new URL(loc, at); } catch { return null; }
    if (!/^https?:$/.test(next.protocol)) return null;
    at = next.href;
  }
  return null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** The card's own date as a weigh-in post states it near its top ("Friday, Feb. 14, 2020", "Saturday, March 7, 2020"): Golden Boy posted some of
 * these weeks after the fight, so the post's date is not the card's. Null when the first lines have no such date. */
export function cardDateOf(text: string): string | null {
  const head = text.split("\n").slice(0, 15).join("\n");
  const m = head.match(/\b(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/i);
  if (!m) return null;
  const mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, d = Number(m[2]);
  if (mo < 1 || d < 1 || d > 31) return null;
  return `${m[3]}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Plain text from an HTML page: scripts, styles and page furniture removed, entities decoded, whitespace collapsed. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/(p|div|li|tr|h[1-6]|br|section|article|table)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;|&rsquo;|&lsquo;/g, "'")
    .replace(/&ndash;|&mdash;/g, "-").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/[ \t\f\v]+/g, " ").replace(/\s*\n\s*/g, "\n").trim()
    .replace(FRACTION_ENTITY, (e) => FRACTION_TEXT[e]);
}

/**
 * Fractions written as entities, decoded last so a page that escaped its ampersand too ("&amp;frac12;", which shows as "&frac12;") reads ½ as well:
 * Bad Left Hook writes its weights "153&frac12; pounds", read as 153 until round 217. Also applied to page text the cache kept from before.
 */
// round 220: curly quotes, dashes and an ellipsis too: "&ldquo;Dynamite's&rdquo;" was left as written, and its ";" split a sentence, so the reader gave
// Parker's 267 to Bakole. A page's text and the checker's copy of it both come through here, so a quote still matches its page word for word.
const FRACTION_TEXT: Record<string, string> = { "&frac12;": "½", "&frac14;": "¼", "&frac34;": "¾", "&ldquo;": "“", "&rdquo;": "”", "&lsquo;": "‘", "&rsquo;": "’", "&hellip;": "…", "&mdash;": "—", "&ndash;": "–", "&pound;": "£", "&euro;": "€" };
const FRACTION_ENTITY = /&(?:frac(?:12|14|34)|[lr][ds]quo|hellip|[mn]dash|pound|euro);/g; // round 230: "&pound;" too (GiveMeSport's figures in pounds)
export const decodeFractions = (text: string) => text.replace(FRACTION_ENTITY, (e) => FRACTION_TEXT[e]);

/** For comparing a quote with a page: case, quote marks, dashes, thousands commas inside numbers and runs of space are all ignored. */
export function squash(s: string): string {
  return s.normalize("NFKC").toLowerCase()
    .replace(/[‘’‚‛`´]/g, "'").replace(/[“”„‟]/g, '"').replace(/[‐-―−]/g, "-")
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .replace(/[^\p{L}\p{N}$%.\-'" ]+/gu, " ").replace(/\s+/g, " ").trim();
}

const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, mm: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 };

const FRACTIONS: Record<string, number> = { "¼": 0.25, "½": 0.5, "¾": 0.75, "1/4": 0.25, "1/2": 0.5, "3/4": 0.75 };

/**
 * Every number a passage states, as a plain value: "$72.2 million" -> 72200000 (and 72.2), "16,219" -> 16219, "4.6M" -> 4600000; a weight written
 * against its unit or with a fraction too: "146lbs" -> 146, "69.3kg" -> 69.3, "121½" -> 121.5 (and 121), "236 ¼" and "236 1/4" -> 236.25, "117lbs 8oz" -> 117.5 (round 213: "146lbs" was not read).
 */
export function numbersIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/(\d[\d,]*(?:\.\d+)?)(?:\s*([¼½¾])|\s+([13]\/4|1\/2)(?![\d/]))?\s*(million|billion|thousand|mn|bn|mm|m|b|k)?(?:\b|(?<=[¼½¾])|(?=lbs?\b|kgs?\b))/gi)) {
    const base = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(base)) continue;
    out.push(base);
    if (m[2] ?? m[3]) out.push(base + FRACTIONS[(m[2] ?? m[3])!]);
    const unit = m[4]?.toLowerCase();
    if (unit && SCALE[unit]) out.push(base * SCALE[unit]);
  }
  // round 229: kilograms also state their pounds ("106.4 kg" states 234.57 lb), for weights read from a kilogram-only page
  for (const m of text.matchAll(/(\d{2,3}(?:[.,]\d{1,2})?)\s?(?:kg|kgs|kilos|kilograms)\b/gi)) out.push(Number(m[1].replace(",", ".")) * 2.20462262);
  // pounds and ounces: "117lbs 8oz" -> 117.5 (round 214)
  for (const m of text.matchAll(/(\d{2,3})\s*(?:lbs?\.?|pounds)\s*(\d{1,2})\s*oz\b/gi)) if (Number(m[2]) < 16) out.push(Number(m[1]) + Number(m[2]) / 16);
  // stones, pounds and ounces: "11st 12lbs 4oz" -> 166.25, "9st 14oz" -> 126.875 (round 230, the British promoters' weigh-in lists)
  for (const m of text.matchAll(/\b(\d{1,2})\s?st(?:\s+(\d{1,2}(?:\.\d+)?)\s?lbs?)?(?:\s+(\d{1,2})\s?oz)?\b/gi)) {
    const lb = Number(m[2] ?? 0), oz = Number(m[3] ?? 0);
    if (lb < 14 && oz < 16) out.push(Number(m[1]) * 14 + lb + oz / 16);
  }
  return out;
}

/**
 * True when `value` is one of the numbers in `text`, allowing for the rounding a headline does ("$72.2 million" for 72,198,500). A weight is written as
 * weighed, so the weigh-in check passes WEIGHT_TOLERANCE: with the default, "146" in "Benn came in at 146lbs while Garcia was 145.5lbs" stood for Garcia's 145.5.
 */
export const WEIGHT_TOLERANCE = 0.0005;
export function numberStated(value: number, text: string, tolerance = 0.006): boolean {
  return numbersIn(text).some((n) => (value === 0 ? n === 0 : Math.abs(n - value) / Math.abs(value) <= tolerance));
}

/** Registrable-ish domain: "www.espn.com" -> "espn.com", "news.bbc.co.uk" -> "bbc.co.uk". */
export function hostOf(url: string): string {
  try {
    const h = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    const parts = h.split(".");
    if (parts.length <= 2) return h;
    const two = parts.slice(-2).join(".");
    return /^(co|com|org|gov|ac|net)\.[a-z]{2}$/.test(two) ? parts.slice(-3).join(".") : two;
  } catch { return ""; }
}

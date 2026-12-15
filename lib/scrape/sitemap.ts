/** The entries of a sitemap or sitemap index: each <loc> with its <lastmod> when given. Read with a plain scan, not an XML parser: only these two tags matter. */
export interface SitemapEntry { loc: string; lastmod?: string }

export function parseSitemap(xml: string): { index: boolean; entries: SitemapEntry[] } {
  const index = /<sitemapindex[\s>]/i.test(xml);
  const entries: SitemapEntry[] = [];
  for (const m of xml.matchAll(/<(url|sitemap)>([\s\S]*?)<\/\1>/gi)) {
    const loc = m[2].match(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/i)?.[1];
    if (!loc) continue;
    const lastmod = m[2].match(/<lastmod>\s*([^<\s]+)/i)?.[1];
    entries.push({ loc: loc.replace(/&amp;/g, "&"), ...(lastmod ? { lastmod } : {}) });
  }
  return { index, entries };
}

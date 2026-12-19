/**
 * The site's own address is SITE_URL (https://ringsidedb.app). Fly also serves it at APP.fly.dev; a page asked for there is sent, with a permanent redirect,
 * to the same path on the real address, so visitors, bookmarks and search engines end up at one place. Only *.fly.dev hosts are redirected: localhost
 * (scripts, the nightly job, tests), the real address and any other host are left alone, and so is everything the proxy does not see (the API, Fly's
 * health check at /api/health, sitemaps, robots.txt, files). Returns the address to send the visitor to, or null.
 */
export function canonicalRedirect(siteUrl: string | undefined, host: string | null | undefined, pathAndQuery: string): string | null {
  if (!siteUrl || !host || !pathAndQuery.startsWith("/")) return null;
  let site: URL;
  try { site = new URL(siteUrl); } catch { return null; }
  if (site.protocol !== "https:" && site.protocol !== "http:") return null;
  const h = host.trim().toLowerCase().replace(/:\d+$/, "");
  if (!h.endsWith(".fly.dev") || h === site.hostname.toLowerCase()) return null; // before a domain is set, SITE_URL is the fly.dev address itself: nothing to do
  return site.origin + pathAndQuery;
}

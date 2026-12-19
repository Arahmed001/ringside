/**
 * A WordPress site's own list of its posts (/wp-json/wp/v2/posts), for articles published after its sitemaps stopped being updated.
 * One page of the list holds up to 100 posts, newest first; only each post's address and date are asked for.
 */
export const POSTS_PER_PAGE = 100;
/** At most this many pages of the list in one run (10,000 posts): a site's whole history is in its sitemaps. */
export const MAX_POST_PAGES = 100;

/** The address of one page of the list: posts published after `after` (a date, YYYY-MM-DD), newest first. */
export const postsPageUrl = (base: string, after: string, page: number): string =>
  `${base}?after=${after}T00:00:00&per_page=${POSTS_PER_PAGE}&page=${page}&orderby=date&order=desc&_fields=link,date`;

/** The posts on one page of the list; anything that is not a list of {link, date} gives none. */
export function parsePosts(raw: string): { link: string; date: string }[] {
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(j)) return [];
  return j.filter((p): p is { link: string; date: string } => !!p && typeof p.link === "string" && /^https?:\/\//.test(p.link) && typeof p.date === "string");
}

/** The day the list is read from: the later of `since` and the newest date the sitemap index gives the article sitemaps (what the sitemaps already cover). */
export const postsFrom = (since: string, lastmods: (string | undefined)[]): string =>
  [since, ...lastmods.filter((d): d is string => !!d).map((d) => d.slice(0, 10))].reduce((a, b) => (b > a ? b : a));

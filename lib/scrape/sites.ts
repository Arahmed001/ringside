/** Where each site lists its articles, and which of its sitemaps hold articles. */
/**
 * `posts`: the site's WordPress list of posts (/wp-json/wp/v2/posts), read for what was published after its sitemaps stopped: the WBC's post sitemaps have
 * not changed since July 2026 (round 211), while the site still publishes. Its news feed answers 403, which is not worked around; the posts list is public.
 * The WBC's list at /wp-json/ holds its Spanish posts; the English ones, which the weigh-in reader reads, are listed under /en/wp-json/.
 */
/**
 * Round 230: four promoters' own sites, for their official weigh-in results.
 * - `flat`: the index is itself the list of articles (Top Rank has one sitemap).
 * - `undated`: the page's publication date is not the article's (Queensberry's posts all carry 22 October 2024, when its blog moved to a new shop);
 *   such a page's card is dated by its bouts instead (lib/scrape/weighins.ts).
 * - `sheets` (round 231): the weights are in a PDF bout sheet the post links to (Golden Boy; lib/scrape/bout-sheets.ts). Its posts' pictures are not read.
 */
export const SITES: Record<string, { name: string; index: string; child: RegExp; posts?: string; flat?: boolean; undated?: boolean; sheets?: boolean }> = {
  fightmag: { name: "Fight Mag", index: "https://www.fightmag.com/sitemap_index.xml", child: /post-sitemap/ },
  thering: { name: "The Ring", index: "https://www.ringmagazine.com/sitemap.xml", child: /sitemap-articles/ },
  boxing247: { name: "Boxing247", index: "https://www.boxing247.com/wp-sitemap.xml", child: /posts-post/ },
  boxingnews: { name: "Boxing News", index: "https://boxingnewsonline.net/sitemap_index.xml", child: /post-sitemap/ },
  // SB Nation's boxing site: weigh-in results and commission purses for most big cards since 2008 (round 217). Monthly sitemaps, no .xml ending.
  badlefthook: { name: "Bad Left Hook", index: "https://www.badlefthook.com/sitemaps", child: /\/sitemaps\/entries\/\d{4}\/\d{1,2}$/ },
  matchroom: { name: "Matchroom Boxing", index: "https://www.matchroomboxing.com/sitemap_index.xml", child: /news-sitemap/ },
  queensberry: { name: "Queensberry", index: "https://queensberry.co.uk/sitemap.xml", child: /sitemap_articles_/, undated: true },
  toprank: { name: "Top Rank", index: "https://toprank.com/sitemap.xml", child: /$^/, flat: true },
  goldenboy: { name: "Golden Boy", index: "https://www.goldenboy.com/sitemap.xml", child: /post-sitemap/, sheets: true },
  // round 232: two more news sites that let an honest bot read them (robots allow it); Premier Boxing Champions answers with a Cloudflare challenge, so it is not read
  boxingnews24: { name: "Boxing News 24", index: "https://www.boxingnews24.com/wp-sitemap.xml", child: /posts-post/ },
  boxinginsider: { name: "Boxing Insider", index: "https://www.boxinginsider.com/sitemap_index.xml", child: /post-sitemap/ },
  // round 233: Seconds Out copies Queensberry's reports; the check counts the two as one publisher (lib/research/check.ts SAME_PUBLISHER)
  secondsout: { name: "Seconds Out", index: "https://www.secondsout.com/sitemap_index.xml", child: /post-sitemap/ },
  wbc: { name: "WBC", index: "https://wbcboxing.com/sitemap_index.xml", child: /post-sitemap/, posts: "https://wbcboxing.com/en/wp-json/wp/v2/posts" },
};

/** An article address that is about a weigh-in. */
export const WEIGH_IN_URL = /weigh-?ins?\b|weigh-?in-|make-weight|made-weight|makes-weight|on-weight|official-for|-weights\b|weights-|scales?\b|lighter-than|heavier-than|weighs-|weighed-|(make|made|miss|misses|missed)-weight|career-(heaviest|lightest)/i;

/** Addresses about other combat sports (several boxing sites cover them too): not read at all. */
export const NOT_BOXING_URL = /\b(ufc|bellator|bkfc|bare-?knuckle|pfl|one-championship|one-fc|mma|kickboxing|glory-\d|power-slap|lfa-\d|cage)/i;

/** An article address about what boxers are paid (not a purse bid, which is a promoter's offer for the rights, not anyone's purse). */
export const PURSE_URL = /^(?!.*bid).*(purse|payday|payout|paid|earn|salar|guarantee)/i;

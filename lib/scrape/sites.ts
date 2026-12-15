/** Where each site lists its articles, and which of its sitemaps hold articles. */
export const SITES: Record<string, { name: string; index: string; child: RegExp }> = {
  fightmag: { name: "Fight Mag", index: "https://www.fightmag.com/sitemap_index.xml", child: /post-sitemap/ },
  thering: { name: "The Ring", index: "https://www.ringmagazine.com/sitemap.xml", child: /sitemap-articles/ },
  boxing247: { name: "Boxing247", index: "https://www.boxing247.com/wp-sitemap.xml", child: /posts-post/ },
  boxingnews: { name: "Boxing News", index: "https://boxingnewsonline.net/sitemap_index.xml", child: /post-sitemap/ },
  wbc: { name: "WBC", index: "https://wbcboxing.com/sitemap_index.xml", child: /post-sitemap/ },
};

/** An article address that is about a weigh-in. */
export const WEIGH_IN_URL = /weigh-?ins?\b|weigh-?in-|make-weight|made-weight|makes-weight|on-weight|official-for|-weights\b|weights-|scales?\b|lighter-than|heavier-than|weighs-|weighed-|(make|made|miss|misses|missed)-weight|career-(heaviest|lightest)/i;

/** Addresses about other combat sports (several boxing sites cover them too): not read at all. */
export const NOT_BOXING_URL = /\b(ufc|bellator|bkfc|bare-?knuckle|pfl|one-championship|one-fc|mma|kickboxing|glory-\d|power-slap|lfa-\d|cage)/i;

/** An article address about what boxers are paid (not a purse bid, which is a promoter's offer for the rights, not anyone's purse). */
export const PURSE_URL = /^(?!.*bid).*(purse|payday|payout|paid|earn|salar|guarantee)/i;

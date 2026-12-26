# Pictures: where they come from, and what is never taken

Ringside shows a picture only when its licence allows it and the credit travels with it. Nothing is copied: the database keeps the address of Wikimedia Commons' own thumbnail, the licence and the author, and the visitor's browser loads the image from Commons.

| What | Where from | Command | Shown on |
|---|---|---|---|
| Fighter headshot | Wikidata image (P18) of the fighter, once the fighter is identified (name, "is a boxer", birth year; or a Wikidata link already made) | `npm run media:resolve` | Fighter page, cards |
| Belt photo | Wikidata image (P18) of WBA, WBC, IBF or WBO: four items checked by hand (`BODIES` in `lib/media/entities.ts`), refused if the item is no longer labelled as that body | `npm run media:resolve -- --entities` | Title pages, the body's page |
| Organisation logo | Wikidata logo (P154) of an organisation in the organisations table, once linked: its name must be the item's label or an alias exactly, the item must be about boxing, and there must be only one | `-- --entities` | The organisation's page |
| Venue photo | Wikidata image (P18) of a venue already matched to Wikidata (`npm run venues:resolve`) | `-- --entities` | Event page, under the poster |
| Social media links (round 234) | Wikidata's Instagram (P2003), X (P2002), TikTok (P7085), YouTube channel (P2397) and Facebook (P2013) values of a fighter already linked to Wikidata. Only the handle is kept, and only when it is well formed for that network; the address is built when shown. Nothing is fetched from the networks: their profiles are behind sign-in walls and robots.txt refusals, and their pictures are the fighters' and photographers'. A YouTube channel and a Facebook page also get the platform's own embed, opened only when the visitor presses the button (lib/privacy.ts `CLICK_TO_LOAD`). Looked at again after 30 days | `npm run social:import` (also the `social` step of `vendor:enrich`) | Fighter page: the Social media row, and a "From the fighter's own accounts" section |
| Event poster | Only what the data feed supplies; otherwise the site draws one | (feed) | Event page |

`--entities` takes `--kind belt,org_logo,venue` and `--limit N` (per kind). Run it with `WIKIMEDIA_CONTACT` set, as for headshots. A "no match" is looked at again after 45 days, since Wikidata changes.

## The rules every file passes

A Commons file is accepted only if its licence is free (CC0, CC BY, CC BY-SA, public domain, with an optional port such as "CC BY 3.0 DE"), it is not marked non-free, it is a real image (a photo must be a raster; a logo may be SVG, served as Commons' PNG thumbnail) and a photo is not tiny. Anything non-commercial, no-derivatives or fair-use is refused outright; an unknown licence string is refused by default. A file Commons marks as a **trademark** keeps "(trademark of its owner)" on its credit.

## What the first live look found (2026-10-03)

- **Belts:** WBA, WBC, IBF and WBO each have a belt photo on Wikidata, all CC BY-SA (2.0 or 3.0), so the four bodies get a photo with credit.
- **Promotion logos: none.** Top Rank, Matchroom, Golden Boy, Queensberry, MVP and Zuffa Boxing have no logo on Wikidata (no P154 on any of the items found). A promotion's logo is a trademark and not free, so Commons does not hold it. They get the name in text. Do not fill the gap by copying logos from their websites; the right routes are the promoter's own press kit with their permission (their email to answer), or nothing.
- "Top Rank" alone is also a British record label, a Finnish band and a Game Boy game: that is why an organisation is linked only on an exact name **and** a boxing item **and** a single candidate.
- Matchroom Boxing and Queensberry Promotions did not come up in Wikidata's search at all.

## Photos refused on review (round 235)

The first big lookup (2026-12-21) matched 427 new headshots. 73 looked doubtful (a group, a poster, a stamp, a small face) and were looked at one by one: **20 refused** and listed in `data/media/refused-photos.json` (file, Wikidata item, fighter, why: group pictures, posters and stamps, a face too small to know, and one file that shows someone else, Hughie Fury on Fred Kassi's item). 53 were kept. A refused file is never shown: every `media:resolve` run (and so the weekly enrichment) first takes refused files off any fighter that has one, and a new match on a refused file is stored as "no match" with the reason. The refused fighter then has no photo; Wikidata gives one image (P18) per person and no other is tried. To refuse another, add an entry with the reason; to take one back, delete its entry and the fighter is looked up again after 45 days (or clear its `boxer_media` row).

**Round 240.** The first production run of `--wikipedia` (2026-12-22) wrote 450 lead pictures. 42 looked doubtful by file name (fights, two or more people,
a stamp, a sign, magazine covers) and were looked at one by one: **23 refused** (fights, group and two-person shots, a stamp, a road sign, a face too small) and
added to the list; 19 kept (single-person shots, and the magazine covers, which show the fighter). Marco Verde's file is named after another boxer but shows Verde,
so it stays. The `--wikipedia` run now takes refused pictures away first, as the Wikidata run does, and records them so they are not written again.

**Round 241.** The owner (2026-12-22): "use scraped images for fighters we do not have an image for". The promoters' pictures now go on by themselves: the
photos run applies each one it proposes (still only for a fighter with no photo, never over one) and marks it approved with the note "applied by the run",
an audit row `update.auto_approve` and no admin's name. News stories' pictures still wait at /review/updates: the only one checked showed someone else.
`npm run watch -- --source photos --apply-pending` puts on the promoters' pictures already waiting without reading the pages again. The same goes for coming
fights listed on both schedules with both names as held (`--source fixtures --apply-pending`); a fight on one schedule, or with a name matched by spelling, waits.

## Not done, on purpose

- Fighters' other photos (action shots, weigh-ins) and event photos: no free source that can be tied to the right fight automatically.
- Belt images per title and division: Wikidata has one per body, not per belt.
- Any image from a vendor or a promoter without their written permission. BoxRec images are never used. With permission, an editor records the picture at /review/photos: see [photo-permissions.md](photo-permissions.md).

## More pictures: promoters, news stories, Wikipedia lead pictures (round 239)

The owner asked for pictures for as many fighters as possible from the web, and chose three sources (2026-12-22):

| What | Where from | Command | Licence |
|---|---|---|---|
| Promoter headshot | The promoters' own fighter pages, each picture labelled with the fighter's name: Top Rank (the fighter pages its sitemap lists), Queensberry (/pages/boxers), Golden Boy (/fighters/) | `npm run watch -- --source photos`, then approve at /review/updates | **Not licensed**: shown by the owner's choice, credited "Promoter's website (not licensed)" with a link |
| News picture | The picture of a story the news job saved, when the headline names one fighter we hold (of any era) and no fight | the same | **Not licensed**: "News story (not licensed)". A story's picture can show someone else: its own group on the approval page; check the face |
| Wikipedia lead picture | The free picture leading the fighter's own English Wikipedia article (`pilicense=free`), through the same licence and size rules as every Commons file | `npm run media:resolve -- --wikipedia` (writes at once, as the Wikidata headshots) | Free licence, credited as Commons |

**Round 245.** `npm run media:resolve -- --ranked [--top 25]` works through the ranked fighters still drawn (the list on `/review/photos/coverage`), every
division's no. 1 first: Wikidata's image again, then the fighter's own Commons category (a file named for the fighter alone), then the English and
other-language lead pictures. A lead picture whose file name says two people ("X and Y", "X vs Y") or not a photograph (a painting, a statue, a stamp) is
passed over by every lead run.

Only fighters with no photo get one, and a fighter's photo is never replaced by these. The promoters' and news pictures are saved on this server, shrunk to 480 px WebP and
named by their content hash, in `fighter-photos/` beside the database, and served at `/api/fighter-photo/<hash>.webp`: a visitor's browser asks no one else for them.
`watch --replay` puts the approved ones back after a reload. Instagram, Facebook and X are not read: their robots.txt refuses every crawler and their profiles sit behind
sign-in (round 234). Matchroom has no fighter list page (404); Premier Boxing Champions answers 403. To ask once a week, add `photos:weekly` to `WATCH_SOURCES`.

## Round 242

- Promoters read: Top Rank, Golden Boy, Queensberry, Matchroom, Salita, BOXXER. Probellum and MTK answer 403 and are left alone.
- `npm run media:resolve -- --other-languages` (with `WIKIMEDIA_CONTACT`): the lead picture of the fighter's article in another language, for fighters the
  English run left without one. Same licence checks; `data/media/refused-photos.json` applies (6 entries added on review).
- A news picture is offered only when its file name gives the fighter's surname and no other fighter's (`pictureNames`).
- The picture folders are in the nightly backup (`pictures-fighter-photos.db`, `pictures-news-images.db`); restore with `npm run backup -- pictures <folder>`.

## Round 246: the sanctioning bodies, Teiken, Golden Boy's events

- **Sanctioning bodies** (credited "Sanctioning body's website (not licensed)", the coverage page counts them apart): the WBA's boxer profiles (every
  fighter its ranking links, the picture's alt text gives the name in capitals), the WBC's champions (the profiles its home page links), the WBO's champions
  pages (the name from the card's title: the alt text is not always the name; vacant slots skipped). Robots.txt allows all three. The IBF shows the same
  placeholder glove for every champion and is not read.
- **Teiken Promotions** (Tokyo): its fighter list, the English name written surname first in capitals ("OHBA Masao" -> Masao Ohba).
- **Golden Boy's event pages** (its event sitemap): the main event's two fighters, which brings the opponents its own fighters page does not list.
- Not read: Probellum (403, a Cloudflare challenge), Wasserman/MF Pro (the address is a parked page), Ohashi (Japanese names only, a picture tied to its
  name by position on the page), Kadoebi (no site of the gym's own found).
- Like a promoter's, a body's picture is labelled with the fighter's name by its own page and goes on without review (the owner's choice for promoters,
  2026-12-22); a fighter with a photo is never changed.

## Round 247: Japanese spellings, Ohashi, whole Golden Boy cards, the WBA's regions

- A name matches a fighter we hold with its long vowels folded when the exact name finds no one (Kenshin Ohshima = Kenshin Oshima; Jyunya = Junya).
- **Ohashi gym** (Yokohama): its boxers page gives the name in kanji with the reading in kana; the reading is turned into romaji and kept only when the
  surname agrees with the code in the boxer's link (`code=ishii_t`). About 10 boxers, Naoya and Takuma Inoue among them.
- **Golden Boy's event pages**: every bout of the card, not only one-bout pages; a corner showing Golden Boy's placeholder glove gives nothing.
- **The WBA's champions pages for the women and each region** (Africa, Asia, Americas, Europe, Fedelatin, NABA, Oceania, Ibero-Mediterranean): the
  pictured champions, read from the rows (the "no-image" placeholder is skipped).

## Round 275: Most Valuable Promotions and No Limit

- **Most Valuable Promotions** (https://www.mostvaluablepromotions.com/athletes/, robots.txt allows it): an athlete card each (69 on 26 December),
  the picture labelled with the fighter's name. `parseMvp` skips a card whose picture names somebody else. Locally 53 new pictures would wait or go in.
- **No Limit** (Sydney, https://nolimitboxing.com.au/fighters, robots.txt "Allow: /"): nine fighters, each picture's alt text "Profile image of
  <name>", the file itself on Sanity's image server (cdn.sanity.io). `parseNoLimit` keeps only those, with the name agreeing with the page's address.
  Locally 8 new pictures (Liam Paro, Sam Goodman, Nelson Asofa-Solomona, ...).
- The same checks as every promoter: a fighter we hold who fought in the last four years, one name fitting one fighter, no photo already, and the
  picture checks (pictureDoubts). The trial (26 December, nothing written): 61 proposed, 1 with a doubt, 11 refused for a photo already, 6 for no fitting fighter.
- Still not read: Premier Boxing Champions (even robots.txt answers 403 behind Cloudflare), Probellum (its fighters pages answer 403), Wasserman
  (wassermanboxing.com does not answer; teamsauerland.com forwards to it). A 403 is never worked around.


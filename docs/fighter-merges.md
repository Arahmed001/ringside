# One person under two fighter profiles

The supplier keeps two records for some fighters (an older and a newer one). The import already merges two profiles that share a name, a birth year and
the same career record; profiles that differ on any of those stay apart until a person decides.

## Finding them

`npm run duplicate-fighters [-- --database PATH] [--json]` (read-only, under a second) lists profiles that may be one person:

1. **Same birth date**: the same name and the same full birth date. The strongest evidence, but the supplier sometimes copies one fighter's details
   onto another (the two Jesús Chávez profiles share a birth date and birthplace, yet one is the 44-8 champion and the other a 3-22 journeyman).
2. **Same year, country and height**: the same name, birth year, country and height, and no full birth dates that disagree. Weaker: common names
   share all four by chance.

Each group shows both profiles' country, birth date and place, height, division, the supplier's record and the fights held here, and what speaks
against: the two fought each other, or both fought on the same night.

## Deciding

Decisions go in `data/corrections/fighters.json` (committed):

- `{ "merge": "<fighter id>", "into": "<fighter id>", "reason": "...", "decided": "who, yyyy-mm-dd" }`: the profile `merge` goes. Its fights,
  results, weigh-ins, corners, punch stats, purses, team history, honours, earnings, rankings, title reigns and pictures move to `into`; blanks on
  `into` are filled from it (birth date, place, stance, identifiers...), the first fight and the year turned pro are the earlier of the two. In the
  accounts database, follows, picks, suggested team history, reports, owner links, posts and photo submissions move too, and its forum thread joins the
  kept profile's. Its old page address leads to the kept one (permanent redirect; the API and links by address find the kept profile).
- `{ "different": ["<fighter id>", "<fighter id>"], ... }`: two people who only look alike; the report stops listing them as open.

Keep the profile with the latest fights (the supplier keeps writing to it). Two profiles that fought each other are never merged.

## Applying

Every load and nightly update applies the file by itself (lib/ingest.ts, before the fight corrections and the ratings), so a profile the supplier
sends again is merged again. For a database already loaded, such as the live one, `npm run fight-corrections` applies it now (with the fight
corrections) and recomputes the ratings; a second run does nothing.

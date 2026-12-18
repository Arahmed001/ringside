# One person under two fighter profiles

The supplier keeps two records for some fighters (an older and a newer one). The import already merges two profiles that share a name, a birth year and
the same career record; profiles that differ on any of those stay apart until a person decides.

## Finding them

`npm run duplicate-fighters [-- --database PATH] [--json]` (read-only, under a second) lists profiles that may be one person:

1. **Same birth date**: the same name and the same full birth date. The strongest evidence, but the supplier sometimes copies one fighter's details
   onto another (the two Jesús Chávez profiles share a birth date and birthplace, yet one is the 44-8 champion and the other a 3-22 journeyman).
2. **Same year, country and height**: the same name, birth year, country and height, and no full birth dates that disagree. Weaker: common names
   share all four by chance.

3. **An outside identifier on two profiles**: a Wikidata, BoxRec, Hall of Fame or Olympedia number that two profiles carry. Twins have their own
   numbers, so one of the two carries someone else's (or they are one person).

Each group of the first two shows both profiles' country, birth date and place, height, division, the supplier's record and the fights held here, and what speaks
against: the two fought each other, or both fought on the same night.

## Deciding

Decisions go in `data/corrections/fighters.json` (committed):

- `{ "merge": "<fighter id>", "into": "<fighter id>", "reason": "...", "decided": "who, yyyy-mm-dd" }`: the profile `merge` goes. Its fights,
  results, weigh-ins, corners, punch stats, purses, team history, honours, earnings, rankings, title reigns and pictures move to `into`; blanks on
  `into` are filled from it (birth date, place, stance, identifiers...), the first fight and the year turned pro are the earlier of the two. In the
  accounts database, follows, picks, suggested team history, reports, owner links, posts and photo submissions move too, and its forum thread joins the
  kept profile's. Its old page address leads to the kept one (permanent redirect; the API and links by address find the kept profile).
- `{ "different": ["<fighter id>", "<fighter id>"], ... }`: two people who only look alike; the report stops listing them as open.
- `{ "unlink": "<fighter id>", "wikidata": "Q...", ... }`: a Wikidata entity that is someone else's. The link is taken back with everything it brought in
  (birth date and place, BoxRec, Hall of Fame and Olympedia numbers, article, nickname, headshot, honours, the Wikidata Arabic name) where the value
  is still the entity's; the entity goes back to the fighter of ours who held it first.
- `{ "clear": "<fighter id>", "fields": ["boxrec_id"], ... }`: a detail that belongs to someone else, emptied (again after every load). Fields:
  birth_date, birth_year, birth_place, residence, boxrec_id, wikipedia_title, nickname, height_cm, reach_cm, stance, ibhof_id, olympedia_id.

Keep the profile with the latest fights (the supplier keeps writing to it). Two profiles that fought each other are never merged.

## Applying

Every load and nightly update applies the file by itself (lib/ingest.ts, before the fight corrections and the ratings), so a profile the supplier
sends again is merged again. For a database already loaded, such as the live one, `npm run fight-corrections` applies it now (with the fight
corrections) and recomputes the ratings; a second run does nothing.

## Someone else's details

Profiles that share a birth date and birthplace under different names are nearly always brothers (the Charlo, Moloney, McDonnell, Walsh, Arroyo,
Alvarado, Croft and McCormack twins on the Mac database), so that alone is not listed. What was wrong came from Wikidata: the matcher gave the
champion Jesús Chávez's entity to a journeyman of the same name and birth year whose profile arrived later, and Wikidata's entry for Shokran Parwani
carries Arthur Abraham's BoxRec number. Since round 188 the matcher never gives an entity one of our fighters already holds to another, and links by
name and birth year only when the name and year are unique on our side too.

# One person under two fighter profiles

The supplier keeps two records for some fighters (an older and a newer one). The import already merges two profiles that share a name, a birth year and
the same career record; profiles that differ on any of those stay apart until a person decides.

## Finding them

`npm run duplicate-fighters [-- --database PATH] [--json]` (read-only, under a second) lists profiles that may be one person:

1. **Same birth date**: the same name and the same full birth date. The strongest evidence, but the supplier sometimes copies one fighter's details
   onto another (the two Jesús Chávez profiles share a birth date and birthplace, yet one is the 44-8 champion and the other a 3-22 journeyman).
2. **Same year, country and height**: the same name, birth year, country and height, and no full birth dates that disagree. Weaker: common names
   share all four by chance.

3. **Same country and nickname**: the same name, country and nickname, birth years at most one apart, both with fights here, never on one night
   and never opponents. The weakest: the supplier copies nicknames between namesakes, so most are two people (records that cannot be one career).
   It found Robson Conceição (1988 and 1989) and Carlos Cruzat, whom the first two tiers missed.
4. **An outside identifier on two profiles**: a Wikidata, BoxRec, Hall of Fame or Olympedia number that two profiles carry. Twins have their own
   numbers, so one of the two carries someone else's (or they are one person).

5. **A Wikidata link made on a name alone that Wikidata's own facts argue against**: linked by name and country (or name, year and country, or the
   curated list), the entity has no BoxRec number, and the heights are 10 cm or more apart. Links made by BoxRec number or by a name and year unique
   on both sides are not listed (heights on Wikidata are often typed wrong: Jon Fernández at 143 cm).

6. **A namesake's height that fits no division this fighter fought at**: the same height as a namesake, inside the namesake's division and outside
   (1st to 99th percentile of fighters with no namesake) every division this one fought at: a 152 cm light heavyweight, a 188 cm lightweight.
   Clear it with `{ clear, fields: ["height_cm"] }` (and reach when that is the namesake's too).
7. **A namesake's reach that does not suit this fighter's height**: the same reach as a namesake's, while reach minus height is outside the 1st to
   99th percentile of fighters with no namesake (a 157 cm light flyweight with a 183 cm reach). Clear `reach_cm`.
8. **A nickname that belongs to the namesake linked to Wikidata**: the supplier copies nicknames between namesakes (36 pairs in December 2026);
   when exactly one of them is linked to Wikidata, the nickname is that fighter's. Clear `nickname` on the others. Without a link the owner cannot
   be told from our data, and the pair is not listed. The cached news pages (data/research/cache) sometimes settle one: "Jonathan \"Thunder\" Navarro
   of East Los Angeles", "Leonardo Baez (5-16), Chubut, Argentina".

`clear` takes these fields: birth_date, birth_year, birth_place, residence, boxrec_id, wikipedia_title, nickname, height_cm, reach_cm, stance,
ibhof_id, olympedia_id, turned_pro, country (set to "Unknown", as the importer stores a fighter without one: the pages expect a country), and the supplier's
stated record (vendor_wins, vendor_losses, vendor_draws, vendor_ko_wins).

9. **One boxer, two opponents on one date** (round 317): the same outcome on two cards. That is one fight held twice, so the two opponents are one person,
   whatever their names say (Can Xu beat both "Jesus Rojas" and "Jesus M. Rojas" on 26 January 2019). Only the exact date counts: tournaments give a
   boxer another opponent the next day.

10. **A birth date of another year than the birth year** (round 318): the date came from Wikidata, the year from the supplier, and either can be wrong.
    Check a third source (the Wikipedia article as it stands today, Olympedia, a report) and enter `born`.

11. **A fight too early** (round 319): before the year the fighter turned 15, or (since round 327) before the year the supplier says they turned professional. Compare
    the supplier's record with the opponent's own list: a record that fits the early fight means the year is a namesake's (`clear` birth_year and
    turned_pro; `debut` when the first fight is known); one that does not means the fight is (`split`). Exhibitions, amateur tournaments, other sports and
    fights out of records are left out (round 320); enter `checked` for any other fight that is right. A year
    turned pro from before the fighter turned 14 needs no entry: it is emptied by itself (round 321).

12. **Fights 25 or more years apart** (round 328): one name, two or more men (Pedro Ortega: 1928, 1945 and 1998), where neither a birth year nor a year turned
    professional is held to show it. `split` the fights, one entry per man, or enter `checked` for one long career.

Each group of the first three shows both profiles' country, birth date and place, height, division, the supplier's record and the fights held here, and what speaks
against: the two fought each other, or both fought on the same night.

## Deciding

Decisions go in `data/corrections/fighters.json` (committed):

- `{ "born": "<fighter id>", "to": "1998-11-17", "source": "https://...", "reason": "...", "decided": "who, yyyy-mm-dd" }` (round 318): the birth date, or
  only the year (`"1988"`) when the sources agree on no day. Both birth fields are set, again after every load, as the supplier sends its own year each time.
- `{ "debut": "<fighter id>", "to": "2023-07-15", "source": "https://...", "reason": "...", "decided": "who, yyyy-mm-dd" }` (round 327): the first professional
  fight, or only its year when the sources agree on no day. Sets the year turned professional and the debut date on the page, again after every load.
- `{ "merge": "<fighter id>", "into": "<fighter id>", "reason": "...", "decided": "who, yyyy-mm-dd" }`: the profile `merge` goes. Its fights,
  results, weigh-ins, corners, punch stats, purses, team history, honours, earnings, rankings, title reigns and pictures move to `into`; blanks on
  `into` are filled from it (birth date, place, stance, identifiers...), the first fight and the year turned pro are the earlier of the two. In the
  accounts database, follows, picks, suggested team history, reports, owner links, posts and photo submissions move too, and its forum thread joins the
  kept profile's. Its old page address leads to the kept one (permanent redirect; the API and links by address find the kept profile).
  Round 317: `merge` may name a profile made from Wikidata (`wikidata:Q...`). The names of the profile that goes become other names of the one kept (a
  search for "Ken Shiro" finds Kenshiro Teraji), its death date and roles are kept, and a birth date of another year than the kept profile's own is not
  taken. A fight the two held twice stays once, the supplier's copy (`npm run fight-corrections` lists them; differences go to /review/handover).
  Approvals that name the old id lead to the kept profile, and the watch does not propose the person again.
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

An `unlink` entry also stops the matcher making the same link again on its next run (the name-and-country pass would otherwise find the same entity).

## A profile's name (round 285)

`{ "rename": "<fighter id>", "to": "Alejandro García", "source": "https://...", "reason": "...", "decided": "owner, yyyy-mm-dd" }` changes the name a
profile shows. The slug (its address) stays, so links keep working, and the old name goes to its aliases, so a search still finds it. It is applied
after every load and by `npm run fight-corrections`; `corrections:status` shows it as applied once the name matches. Round 285 used it for the new
profiles round 284's split made with the namesake's spelling.

## Wikipedia fights checked as the profile's own (round 288)

`{ "checked": "<fighter id>", "from": "1989", "until": "2007", "source": "https://www.wikidata.org/wiki/Q...", "reason": "...", "decided": "owner, yyyy-mm-dd" }`
records the owner's check that the Wikipedia-added fights on this profile from `from` to `until` (years) are this person's, though few of
their official fights are held. It changes nothing in the database: `npm run wiki:wrong-era` stops listing those fights (and says how many it
left out), and `corrections:status` shows the entry as a note. Fights outside the years are still judged. Round 288 used it for Freddie
Pendleton, Ike Ibeabuchi, Mariana Juárez and Oliver McCall, whose Wikidata identity is matched to the very profile.

## Two people under one profile (round 279)

The other way round: the vendor's profile holds a namesake's fights too. `npm run updates:gap -- --disputed` says "possibly two people on one profile"
when a short official career sits beside held fights ten or more years apart, or a held fight falls before 16 by the birth year (Larry Donald, born
1988 by the profile, holds the heavyweight Larry Donald's 1994 loss to Riddick Bowe). A `split` entry moves the named fights to a profile of their own:

```json
{ "split": "<fighter id>", "bouts": ["<bout id>", "..."], "name": "Larry Donald", "newId": "split:larry-donald-heavyweight",
  "reason": "...", "decided": "owner, yyyy-mm-dd" }
```

`npm run updates:gap -- --disputed --draft` drafts these entries (round 281): the fights before 16 by the birth year, or before the widest gap of ten years or more; a case under the age rule may be a wrong birth year instead, so each draft is checked. A new profile may also carry `"wikidata": "Q..."`, `"birthYear"` and `"wikipediaTitle"` (round 283): they are set when the profile is made, and the Wikidata row is matched to it if it is free. With `"splitInto": "<fighter id>"` in place of `name` and `newId` (round 282), the fights move to a profile the site already holds (the right person's; `npm run wiki:wrong-era -- --draft` drafts these); the entry waits while that profile is not held. The new profile is made the first time with the name only (nothing else is known of the namesake), at a free page address; the fights' weigh-ins,
corners, punch counts and purses move with them. It is applied after every load, so the vendor writing a fight back onto the first profile is undone.
In place of a fight's id, `"on:1986-02-16"` names every fight the first profile holds of that day (round 328): use it for a fight only production holds, since a
Wikipedia fight's id depends on how both men were held when it was added. A named fight that is not on the first profile is left alone; a fight between the two profiles is refused. Which fights move is the owner's choice,
one entry per namesake.

## Checking every Wikidata link (round 189)

All 2,653 links on the Mac database were tested against the career, the country and the height:
- the career test (first fight at 14 or later, last within 60 years of birth, none after death) found 10 that did not fit at the old 50-year limit,
  all right: veterans' exhibitions (Tyson at 58, Holyfield, Hopkins, Roy Jones, McCall, Ibeabuchi). The limit is now 60.
- 148 links disagree on country: citizenship against birthplace (Puerto Rico and the United States, Denmark and the Kingdom of Denmark, Chisora,
  Beterbiev, Lennox Lewis), not other people.
- 10 disagree on height by 10 cm or more: Wikidata typos, except Dmitry Ivanov (linked on name and country to a Russian amateur born 1983, 178 cm,
  no BoxRec; ours is a 190 cm professional heavyweight born 1982), taken back.

## Women the supplier does not mark (round 322)

The supplier says "m", "f" or nothing; nothing is read as male. `{ "female": ["<fighter id> <name>", "..."], "reason": "...", "decided": "owner, yyyy-mm-dd" }`
sets the fighters named to female, after every load too. `npm run fighters:sex` (on production:
`fly ssh console -a ringsidedb -C "su node -c 'cd /app && npm run fighters:sex'"`) lists the fights still held between a man and a woman. Names alone mislead
(Kasumi Yamamoto and Raider Muleba are women): look at the opponents and the card first.

**The rule (round 323).** After every load, and in `npm run fight-corrections`, a fighter stored as a man whose every opponent is a woman is set to female, and
each one is printed (`women by the rule: ...`): one who is a man means an opponent wrongly marked as a woman. A fighter with an opponent of each sex is never
moved: they stay on `npm run fighters:sex` for a person. `{ "sexUnclear": ["<fighter id> <name>", "..."], "reason": "...", "decided": "..." }` names fighters the
supplier marks as women who may be men: the rule neither moves them nor counts them as women, and the report lists their fights last. To keep the rule off a
man, put the opponent wrongly marked as a woman in `sexUnclear`.

## Death dates (round 329)

After every load, and in `npm run fight-corrections` (`died: ...`), a fighter linked to Wikidata who has no death date gets the one Wikidata gives, unless we hold a
later fight for them (that is a wrong link, not a death). A profile made by a `split` with a `wikidata` number gets it on the same run.

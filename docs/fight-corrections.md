# The same fight listed twice

The supplier sometimes holds two records of one fight (two generations of its data), dated days apart: Pacquiao v Hatton on 2 May 2009 and
again on 9 May 2009. Each copy counts as a fight in both records and in the ratings.

## What happens by itself

- **On every load and update** the importer merges copies of a fight (the same two fighters, by name) that are a day or less apart, as before,
  and now also copies up to **a week** apart, but only when a result tells them apart: at least one copy has a result and every copy with a
  result names the same winner. The copy with the result is kept (then the one with scorecards, then the lowest id). The update's notes count
  them (`duplicateFightsWeekApart`).
- An update only sees its own batch, so a copy that arrives on a later night (Morejon v Kyakonye, 12 October 2026: the copy with the result one
  night, a copy without it on the same card another) is not in it. After every load and update the same rule is applied to what is stored
  (`mergeStoredDuplicates`): copies a day or less apart unless their results disagree, or up to a week apart when a result tells them apart.
  What hangs on a removed copy moves to the kept one. It reads only the pairs of fighters who meet more than once, so it takes under a second.
- Two copies with no result days apart, or with different winners, are both kept: nothing is guessed.

## Seeing them

```
npm run duplicates -- --database ~/ringside-real/real.db          # on the Mac
fly ssh console -a ringsidedb -C "su node -c 'cd /app && npm run duplicates'"   # the live site (read-only)
```

Each pair is listed with both copies: date, card, city, how many fights the card holds, the result, and what hangs on each copy (weigh-ins,
purses, scorecards...). `[covered by data/corrections/fights.json]` marks a pair already fixed by a decision.

## Fixing them: data/corrections/fights.json

A person decides, and the decision is a line in the committed file:

```json
{ "drop": "<fight id>", "keep": "<fight id>", "reason": "...", "decided": "owner, yyyy-mm-dd" }
{ "moveCard": { "from": "<card id>", "to": "<card id>" }, "reason": "...", "decided": "owner, yyyy-mm-dd" }
```

`drop`/`keep`: the copy `drop` goes; its weigh-ins, officials, scorecards, corners, punch stats, purses and saved predictions move to `keep`
where `keep` has none of its own. `moveCard`: every fight of one card moves to another (a whole card the supplier misdated), with the card's
money and broadcasts, and the empty card goes. Nothing is removed when the copy to keep is missing.

Either id of `drop`/`keep` may be a Wikipedia fight's (`wikipedia:...`, round 336): two articles can give one fight two dates, and each was approved.
`npm run watch -- --replay` removes the copy again after it puts the approvals back. Find the pairs by the same two boxers and winner within 120 days;
two real meetings are in both articles, each under its own date. The card written for the copy goes with it. When both articles are wrong, keep one copy
and add a `cardDate` entry for its card (`wikipedia:event:...`, round 337); the fight is not proposed again under the old date.

### A fight against the wrong fighter (round 337)

```json
{ "remove": "wikipedia:wikipedia:event:1915-08-10:...", "source": "https://en.wikipedia.org/wiki/...", "reason": "...", "decided": "owner, yyyy-mm-dd" }
```

An article can link one fighter and show another's name (`[[Sam Langford|Sandy Ferguson]]` in Sam McVey's record). The fight and its card go. Only a fight from
Wikipedia can be removed this way. New proposals of this kind are refused unless the linked fighter's own article has the fight that night.

### A wrong result (round 297)

```json
{ "result": "<fight id>", "winner": "<fighter id>", "method": "DQ", "endRound": 9, "roundTime": "1:26",
  "source": "https://en.wikipedia.org/wiki/...", "reason": "...", "decided": "owner, yyyy-mm-dd" }
```

The fight's result as the source page gives it: the winner (a fighter id from the fight, or `"draw"` with DRAW, TDRAW or NC), the method, and,
when given, the round and time it ended. The scheduled rounds stay as held. Reapplied after every load and update, so the supplier sending
its old result again does not bring it back. `corrections:status` shows it applied when the fight holds that result, pending when it holds
another, waiting when the winner named is not in the fight. First used for Brandon Ríos v Diego Chaves (2014): held as a points loss, a win
by disqualification in round 9.

`rounds` (round 330, optional) sets the scheduled rounds with the result: the supplier often gives no distance and ten is held in its place.
A fighter whose held fights then come to more than the supplier's total is marked "disagree", as after an approved result.

### A fight that never took place (round 330)

```json
{ "notHeld": "<fight id>", "source": "https://en.wikipedia.org/wiki/...", "reason": "...", "decided": "owner, yyyy-mm-dd" }
```

The opponent changed, or it was a walkover: the fight is shown as cancelled and is in no record. Only while it has no result: if the supplier
later gives it one, it is left alone and `corrections:status` shows the entry waiting.

### Titles at stake (round 332)

```json
{ "titles": "<fight id>", "held": ["WBC World Super Lightweight Champion"], "is": ["WBC World Super Flyweight Champion", "The Ring Junior Bantamweight Champion"],
  "division": "Super Flyweight", "source": "https://en.wikipedia.org/...", "reason": "...", "decided": "owner, yyyy-mm-dd" }
```

`is` holds every title at stake, the one the fight is listed under first, or `[]` when it was for no world title (the supplier writes some
regional and "Gold" belts as world ones). `division` is given only when the fight is filed in the wrong one. Applied only while the fight holds
the titles in `held`; if it holds others, `corrections:status` shows the entry waiting. Champions, reigns and defences follow from these titles.
A fight added from Wikipedia gets its titles from its own record's note (`lib/record-titles.ts`, round 334): when it is approved, after a reload, and in
each `fight-corrections` run. When the note is not plain, the title comes from Wikipedia's list of champions if it starts the winner's reign that day (round 335); the run lists the fights still without one, which need an entry if they had a title. Its id starts `wikipedia:`.
A title the winner could not win (they missed the weight) is not entered: the site would make them champion.
A belt with a word of its own after the body ("WBC FECONSUR", "WBC Middle East Silver") is not read as a world title, whether the word is known or not (round 338). A title on a no contest is shown on the fight and changes no reign.
A Wikipedia article whose record table is another fighter's goes in `NOT_THEIR_RECORD` (`lib/watch/results.ts`): nothing is read from it again. Its fights already on the site need a `remove` entry each.

`data/corrections/more-titles.json` is not a list of corrections: it holds the supplier's own second to fifth titles for fights loaded before
the importer kept them (round 332), and fills them in only where a fight has a title and no list.

### Judges' scores (round 344)

```json
{ "scores": "<fight id>", "held": ["91-99", "92-98", "92-98"], "is": ["114-112", "114-113", "111-115"],
  "source": "https://...", "reason": "...", "decided": "owner, yyyy-mm-dd" }
```

`is` gives the cards with the **red corner's number first**; one card when the referee alone scored it (common in Britain); `[]` when the supplier's
cannot be right and the real ones are not known (the page then shows none). `held` is what the supplier gave, `[]` for none. The supplier's own scores are
never changed (`held` and `is` may be the same: a report then confirms whose number is whose, as for a draw): the right ones are kept beside them (`bouts.report_scores`) and shown instead. Applied only while the supplier's are the ones in `held`.
Scores approved from a fight's Wikipedia article (the queue) are kept apart too (`bouts.wiki_scores`, round 346) and shown only where neither a report nor the supplier
gives any, with a link to the article; an entry for such a fight has `held: []`.
`npm run results:check` lists decisions whose scores do not fit the result.

### The referee (round 347)

```json
{ "referee": "<fight id>", "held": ["Mills Lane"], "is": ["Richard Steele"],
  "source": "https://...", "reason": "...", "decided": "..." }
```

For a fight that holds another fight's referee. `held` and `is` each hold one name; `is` is `[]` when the right one is not known (the page then shows none).
Applied only while the fight holds the referee in `held`, or none. A person the site does not know is added.

### Bare-knuckle bouts (round 297)

Not a correction entry: a bout on a bare-knuckle card (BKFC, BYB, "Bare Knuckle" in the card's name; a card billed as gloved stays boxing) is
treated like an exhibition (lib/bare-knuckle.ts). It is shown, labelled bare knuckle, has no winner, and is in no record and no rating. The
ratings now leave exhibitions out too (lib/ingest.ts `recomputeRatings`).

### A card on the wrong date (round 299)

```json
{ "cardDate": "<event id>", "from": "2011-03-10", "to": "2011-03-12", "source": "https://en.wikipedia.org/wiki/Miguel_Cotto",
  "reason": "...", "decided": "owner, yyyy-mm-dd" }
```

The card's date changes from `from` to `to`, for every fight on it. It changes only while the card is dated `from`: if the supplier has since
dated it otherwise, the entry leaves it alone and says so ("waiting" in `corrections:status`). `npm run fights:unconfirmed` finds such cards:
its first part lists fights a fighter's record has on another date.

### A card's date checked and found right (round 302)

```json
{ "dateChecked": "<card id>", "date": "2017-02-04", "source": "https://...", "reason": "...", "decided": "owner, yyyy-mm-dd" }
```

Records that a source (another fighter's record, another language's Wikipedia, a report of the time) confirms the card's held date, when one
fighter's own record puts the fight on another day. Nothing in the database changes. `fights:unconfirmed` leaves that record's mismatch out, and
counts it, while the card holds this date; `corrections:status` shows it as a note, or "waiting" if the supplier has since redated the card (check it
again). Cards one record dates wrongly where another record on the same card has the held date are left out by the report without an entry
(round 301).

### A card's place (round 303)

```json
{ "cardPlace": "<card id>", "was": { "city": "Siem Reap", "country": "Cambodia" }, "place": { "city": "General Santos City", "country": "Philippines" }, "source": "https://...", "reason": "...", "decided": "owner, yyyy-mm-dd" }
```

Moves a card held at the wrong city and country to the place the source gives (the venue too, when `place.venue` is given; otherwise the held venue
stays). Like `cardDate`, it changes the card only while it is held at `was`: a card the supplier has since placed somewhere else is left alone and
reported as waiting. Use the city as our other cards there spell it (the first was Venue 88: "General Santos City", as on the other three cards there).
Round 307: 23 cards with the country "Georgia" in a US Georgia city, or a two-letter code ("CA", "SC", "MX"), keep their city and get the
right country; a rule after every load (lib/card-places.ts `fixCardCountries`) does the same for cards the supplier sends later.

### Cards held a day off (round 304)

`npm run cards:day-off` lists cards every record that has the fight puts a day off the held date (mostly US Saturday-night cards held under
Sunday's date: the evening read as UTC). Only part of the supplier's cards are shifted, so each card is decided on its own: a `cardDate` entry
(the records and a report of the time as the source), or `dateChecked` when the held day is right.

Round 305 (the owner's decision, 2026-12-29): when two fighters' records or more agree on the day off, those records are the source: one record's
page in `source`, how many agree in `reason`, decided "owner, yyyy-mm-dd (round 305: two records or more)". `npm run cards:day-off -- --entries`
lists those cards one per line for the round that writes the entries; a card on one record still needs a report of the time.

### Amateur tournaments (round 324)

Bouts at amateur tournaments (`isAmateur`, lib/bare-knuckle.ts: World Boxing Cup, "2026 European Boxing Elite Championships", SEA Games and the like) are in no
professional record or rating. They keep their result on the page, with the label "Amateur". Bouts already held are kept; the importer goes on skipping only
the event names it knew (`AMATEUR_EVENT`). Counts made against a supplier's total leave them out too (`lib/in-records.ts`), and a disputed mark that no
longer fits is taken off after a load and by `npm run fight-corrections`. A supplier's total that is an amateur tally is not shown as the record; the page
gives it in a note.

### Kickboxing and MMA cards, and single exhibitions (round 325)

A bout on a kickboxing or MMA show is usually an ordinary boxing match (Marco Huck on KOK 121, "CLIP Boxing and Kickboxing"), so a card's name for the
other sport takes nothing out of records. Two series are out by name, as `isOwnRules` (lib/bare-knuckle.ts): Bigger's Better and Bazara 0 Fight Club. Other
bouts are taken out one at a time, by date and the two names, in lib/exhibitions.ts; the source is a fighter's own article giving the bout in its
exhibition table. Both kinds are shown with their result and the label "Exhibition". To add one, add its line there, on the owner's word, and run `npm run fight-corrections` on
production after the deploy: it takes off the disputed marks that no longer fit.

### The result of a bout in no record (round 326)

An exhibition, a bare-knuckle, Team Combat League or amateur bout counts nowhere, and shows its own result beside its label (`offRecord`, lib/off-record.ts). In the
site's data its winner is still empty and its method "NC", so a count cannot pick it up: only code that shows a result may read `offRecord`. Where the
supplier has no result or a wrong one, the right one goes in `RESULTS` in lib/exhibitions.ts, from the fighters' own articles, on the owner's word. A bout
that went the distance with no scoring is "Not scored". The list changes nothing in the database, so no production command is needed.

### Team Combat League and BKB (round 299)

Team Combat League bouts ("TCL 1: Week 4"), a team format, are in no fighter's boxing record, so they are kept out of records and ratings like
an exhibition and labelled "Team Combat League" (the owner's decision, 2026-12-28). BKB (Bare Knuckle Boxing, UK) cards are bare knuckle.

The file is applied after every load and update (lib/ingest.ts, just before the ratings are recomputed), so the supplier sending a copy again
does not bring it back. A database that is already loaded (the live one) gets it once by hand, after the deploy that carries the new file:

```
fly ssh console -a ringsidedb -C "su node -c 'cd /app && npm run fight-corrections'"
```

It applies the file, then the rule above to the whole database, says what it removed and moved, recomputes the ratings, and does nothing the
second time.

Round 314: `npm run cards:twins` lists the same night held as two cards (two cards on one date with a fighter in common, in the same city or under a like name), for `moveCard` entries; a card merged that way reads "applied" for its own `cardDate` (when the card it went to holds that date), `cardPlace` and `dateChecked` ("note") entries in corrections:status.

Round 315: `moveCard.from` can be a card the site made for a fight added from Wikipedia (`wikipedia:event:...`): the fight keeps its id and moves to the supplier's card of that night, and `npm run watch -- --replay` after a vendor load puts it back there, not on a card of its own. `npm run cards:twins -- --like` also lists the split cards with no fighter in common (a like name, the same city and date).

Round 316: a `moveCard` also gives the kept card what only the other one held (poster, promoter, venue, attendance, broadcaster with its page); nothing the kept card holds is changed. Keep the card with the main event, or the one with the right name: the fight a card is named after is shown first.

## A correction by hand and an entry about the same fight

The later decision stands (the entry, when both are of one day), field by field: how it ended, the round, the distance, the titles, the scores. A hand correction
that an entry replaced stays in the accounts database but is no longer applied or shown. To overrule an entry, correct the fight again on its page.

/**
 * Bare-knuckle bouts (round 297). The supplier lists some bare-knuckle cards as ordinary boxing: BKFC (Bare Knuckle Fighting Championship), BYB
 * Extreme and (round 299) BKB (Bare Knuckle Boxing, UK). A bare-knuckle fight is not in a boxer's professional record (Wikipedia keeps Paulie
 * Malignaggi's 2019 loss to Artem Lobov in a separate "Bare knuckle record"), so, like an exhibition, a bout on such a card is shown, has no winner and
 * stays out of every record and rating. Known by the card's name; a card billed as gloved ("The Road to BKFC: Gloved Edition") is boxing and stays in.
 *
 * Team Combat League (round 299, the owner's decision 2026-12-28): TCL's team-format bouts ("TCL 1: Week 4") are in no fighter's boxing record
 * either (Michael Hunter's and Jerry Forrest's Wikipedia records leave all of them out), so they are kept out of records and ratings the same way.
 *
 * Amateur tournaments (round 324): the supplier lists the amateur federations' championships and cups beside professional cards. Its importer has skipped
 * some of them since round 162, but those already held stayed in records (1,768 bouts), and names such as "2026 European Boxing Elite Championships" got
 * past it. An amateur bout is shown with its result and its own label, and counts in no professional record or rating.
 *
 * Cards with rules of their own (round 325): a bout on a kickboxing or MMA show is usually an ordinary boxing match and counts, so the name of the sport
 * decides nothing. Two series are out: Bigger's Better (three-round heavyweight tournaments under boxing rules, three bouts a night; an exhibition in Tsotne
 * Rogava's article and in no table of Mairis Briedis's) and Bazara 0 Fight Club (Riga, advertised under "hybrid rules"). Single bouts are in lib/exhibitions.ts.
 * Top Dog (Moscow) is bare knuckle. The Gee-Bee tournament (Helsinki), Krasnodar 2013 (Fayfer, seven months before his debut) and the 2018 KSI v Logan
 * Paul card (white collar) are amateur.
 */
const BARE = /^Top Dog(?: FC)? \d|\bBKFC\b|\bBKB\b|\bBYB\s+\d|\bbare[\s-]*knuckle\b/i;
const GLOVED = /\bgloved\b/i;
const OWN_RULES = /^Bigger's Better\b|^Bazara 0 Fight Club\b/i;
const TEAM = /^TCL\s+\d|\bTeam Combat League\b/i;

/** Whether a card of this name is a bare-knuckle card. */
export const isBareKnuckle = (eventName: string | null | undefined): boolean => !!eventName && BARE.test(eventName) && !GLOVED.test(eventName);
/** Whether a card of this name is a Team Combat League card (round 299). */
export const isTeamCombat = (eventName: string | null | undefined): boolean => !!eventName && TEAM.test(eventName);
/** Event titles of bouts that are not professional: the Olympic, Asian, Commonwealth and other multi-sport games, and national or international amateur championships, and the amateur federations' own events (World Boxing's cups and championships, the IBA world championships, EUBC, ASBC, the continental elite championships), which the feed lists beside professional cards. */
export const AMATEUR_EVENT = /\b(?:olympics|olympic games|asian games|commonwealth games|pan american games|european games|youth olympic\w*|universiade|amateur|aiba|iba (?:men(?:'s|’s)? |women(?:'s|’s)? )?world boxing championships|eubc|asbc|world boxing (?:cup|championships|challenge)|(?:european|oceania|asian|african|south american|pan american) (?:elite )?(?:men's )?(?:& women's )?boxing championships|elite men(?:'s|’s)? (?:&|and) women(?:'s|’s)?)\b/i;
/** Round 299's list for the unconfirmed report: a year-led championships or games, the World Boxing Cup, the Kadyrov Memorial, Cuba vs. Mexico; round 320: the World Series of Boxing, the police's Ministry of Internal Affairs Cup. */
const AMATEUR_CARD = /^\d{4} .*\b(?:Championships|Futures Cup|Games)\b|^World Boxing Cup\b|\bKadyrov Memorial\b|^Cuba vs\.? Mexico$|^World Series of Boxing\b|^Ministry of Internal Affairs Cup\b|^Gee[\s-]?Bee Tournament\b|^Krasnodar Fight Night 2013$|^KSI vs\.? (?:Logan )?Paul$/i;
/** Whether a card of this name is an amateur tournament (round 324). */
export const isAmateur = (eventName: string | null | undefined): boolean => !!eventName && (AMATEUR_EVENT.test(eventName) || AMATEUR_CARD.test(eventName));
/** Whether a card of this name belongs to a series with rules of its own, in no boxing record (round 325); its bouts are shown as exhibitions. */
export const isOwnRules = (eventName: string | null | undefined): boolean => !!eventName && OWN_RULES.test(eventName);
/** Whether every bout on a card of this name stays out of records and ratings: bare knuckle, team combat, amateur, or a series with its own rules. */
export const outOfRecords = (eventName: string | null | undefined): boolean => isBareKnuckle(eventName) || isTeamCombat(eventName) || isAmateur(eventName) || isOwnRules(eventName);

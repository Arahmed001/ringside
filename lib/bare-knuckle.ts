/**
 * Bare-knuckle bouts (round 297). The supplier lists some bare-knuckle cards as ordinary boxing: BKFC (Bare Knuckle Fighting Championship), BYB
 * Extreme and (round 299) BKB (Bare Knuckle Boxing, UK). A bare-knuckle fight is not in a boxer's professional record (Wikipedia keeps Paulie
 * Malignaggi's 2019 loss to Artem Lobov in a separate "Bare knuckle record"), so, like an exhibition, a bout on such a card is shown, has no winner and
 * stays out of every record and rating. Known by the card's name; a card billed as gloved ("The Road to BKFC: Gloved Edition") is boxing and stays in.
 *
 * Team Combat League (round 299, the owner's decision 2026-12-28): TCL's team-format bouts ("TCL 1: Week 4") are in no fighter's boxing record
 * either (Michael Hunter's and Jerry Forrest's Wikipedia records leave all of them out), so they are kept out of records and ratings the same way.
 */
const BARE = /\bBKFC\b|\bBKB\b|\bBYB\s+\d|\bbare[\s-]*knuckle\b/i;
const GLOVED = /\bgloved\b/i;
const TEAM = /^TCL\s+\d|\bTeam Combat League\b/i;

/** Whether a card of this name is a bare-knuckle card. */
export const isBareKnuckle = (eventName: string | null | undefined): boolean => !!eventName && BARE.test(eventName) && !GLOVED.test(eventName);
/** Whether a card of this name is a Team Combat League card (round 299). */
export const isTeamCombat = (eventName: string | null | undefined): boolean => !!eventName && TEAM.test(eventName);
/** Whether every bout on a card of this name stays out of records and ratings: bare knuckle or team combat. */
export const outOfRecords = (eventName: string | null | undefined): boolean => isBareKnuckle(eventName) || isTeamCombat(eventName);

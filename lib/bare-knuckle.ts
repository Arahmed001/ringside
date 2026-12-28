/**
 * Bare-knuckle bouts (round 297). The supplier lists some bare-knuckle cards as ordinary boxing: BKFC (Bare Knuckle Fighting Championship) and BYB
 * Extreme. A bare-knuckle fight is not in a boxer's professional record (Wikipedia keeps Paulie Malignaggi's 2019 loss to Artem Lobov in a separate
 * "Bare knuckle record"), so, like an exhibition, a bout on such a card is shown, has no winner and stays out of every record and rating.
 * Known by the card's name; a card billed as gloved ("The Road to BKFC: Gloved Edition") is boxing and stays in.
 */
const BARE = /\bBKFC\b|\bBYB\s+\d|\bbare[\s-]*knuckle\b/i;
const GLOVED = /\bgloved\b/i;

/** Whether a card of this name is a bare-knuckle card. */
export const isBareKnuckle = (eventName: string | null | undefined): boolean => !!eventName && BARE.test(eventName) && !GLOVED.test(eventName);

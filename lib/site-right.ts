/**
 * Round 266 (the owner's option 1): "the site is right". An administrator keeps the site's value for one question about one fight against what an article
 * says; later runs of the retirement check leave that row out. The key holds what the article said, so a row comes back if the article's words change.
 * No fs here: the Retirement rounds tab imports the key.
 */
export const SITE_RIGHT_QUESTIONS = ["rtd", "stop", "dq", "box", "titles", "place", "scores", "referee", "place-venue", "division"] as const;
export type SiteRightQuestion = (typeof SITE_RIGHT_QUESTIONS)[number];
export const siteRightKey = (question: string, boutId: number, says: string | number) => `${question}|${boutId}|${String(says).trim().toLowerCase()}`;
/**
 * Round 268 (the owner's option 3): "the site is right" for a whole venue: a place row where only the town differs, kept for every card the site holds at that
 * venue under that town while the box says the same ("AT & T Stadium, Dallas, United States" against "AT&T Stadium, Arlington, United States"). Stored as
 * question "place-venue" on the fight it was decided from; matched on what the two sides say, not on the fight.
 */
export const venueSays = (held: string, says: string) => `${held} → ${says}`;
export const venueKey = (held: string, says: string) => venueSays(held, says).replace(/\s+/g, " ").trim().toLowerCase();
export interface KeptRow { question: string; boutId: number; says: string }

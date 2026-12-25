/**
 * Round 266 (the owner's option 1): "the site is right". An administrator keeps the site's value for one question about one fight against what an article
 * says; later runs of the retirement check leave that row out. The key holds what the article said, so a row comes back if the article's words change.
 * No fs here: the Retirement rounds tab imports the key.
 */
export const SITE_RIGHT_QUESTIONS = ["rtd", "stop", "dq", "box", "titles", "place", "scores", "referee"] as const;
export type SiteRightQuestion = (typeof SITE_RIGHT_QUESTIONS)[number];
export const siteRightKey = (question: string, boutId: number, says: string | number) => `${question}|${boutId}|${String(says).trim().toLowerCase()}`;
export interface KeptRow { question: string; boutId: number; says: string }

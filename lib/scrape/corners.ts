import { sentencesOf } from "./weighins-prose";

/**
 * Trainer changes as boxing news reports them, dated by the article: "Ryan Garcia has hired Derrick James as his new trainer",
 * "Joshua has linked up with trainer Ben Davison", "Canelo split with trainer Eddy Reynoso". A sentence is read only when it says trainer or coach, names a
 * boxer we hold by full name before the verb, and names the trainer as a capitalised name of two or three words after it. The article's date is when the
 * change was reported, which is when the stint began or ended to within days; the proposal says so.
 */
export interface CornerChange { fighter: string; trainer: string; action: "start" | "end"; quote: string }

const NAME = String.raw`([A-Z][\p{L}'’.-]+(?:\s+(?:de|del|la|van|von|dos|da)?\s*[A-Z][\p{L}'’.-]+){1,2})`;
const ADJ = String.raw`(?:(?:his|her|their|new|former|long-?time|longtime|veteran|legendary|renowned|respected|celebrated|famed|hall of fame|head|lead|chief|boxing|trainer|coach|cornerman)\s+)*`;
const START_VERBS = String.raw`(?:has\s+|have\s+|had\s+)?(?:hired|appointed|brought in|added|enlisted|recruited|teamed up with|linked up with|joined forces with|reunited with|moved to|switched to|turned to|is now (?:working|training) with|has begun working with|began working with|started working with|will (?:now )?work with|will be trained by|is now trained by)`;
const END_VERBS = String.raw`(?:has\s+|have\s+|had\s+)?(?:split (?:with|from)|parted (?:ways|company) with|parted from|fired|sacked|dismissed|dropped|left|separated from|cut ties with|ended (?:his|her) (?:partnership|relationship|time) with)`;

const start = new RegExp(String.raw`^(.*?)\b${START_VERBS}\s+${ADJ}${NAME}`, "u");
const end = new RegExp(String.raw`^(.*?)\b${END_VERBS}\s+${ADJ}${NAME}`, "u");

/** Sentences that announce a trainer change, with the words for the boxer (to be matched to one we hold) and the trainer. */
export function cornerChanges(text: string, isBoxer: (words: string) => string | null): CornerChange[] {
  const out: CornerChange[] = [];
  for (const s of sentencesOf(text)) {
    if (!/\b(trainer|coach|trained|training)\b/i.test(s)) continue;
    if (/\b(rumou?r|reportedly|could|may|might|considering|would|if|talks|linked with a|denied|denies|not)\b/i.test(s)) continue; // only what is said to have happened
    for (const [re, action] of [[start, "start"], [end, "end"]] as const) {
      const m = s.match(re);
      if (!m) continue;
      const fighter = isBoxer(m[1]);
      const trainer = m[2].replace(/(\p{L}{2,})\.$/u, "$1").replace(/[’']s$/, "").trim(); // a sentence's full stop is not part of the name; an initial's is
      if (!fighter || fighter === trainer || /^(The|His|Her|Team|Coach|Trainer|Boxing)\b/.test(trainer)) continue;
      // the trainer must be the one the sentence calls trainer or coach: the word is next to the name, or the sentence ends "as his (new) trainer"
      const near = new RegExp(String.raw`(trainer|coach|cornerman)\s+${trainer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}|${trainer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\s*(?:,\s*)?(?:as\s+(?:his|her)\s+(?:new\s+)?(?:head\s+|lead\s+)?(?:trainer|coach)|,?\s+(?:his|her)\s+(?:new\s+|former\s+|long-?time\s+)?(?:trainer|coach))`, "iu");
      if (!near.test(s)) continue;
      out.push({ fighter, trainer, action, quote: s });
      break;
    }
  }
  return out;
}

/**
 * Text a feed sends where it has no value: "None", "N/A", "null", "-". The vendor sent "N/A" or "None" as the nickname of 4,167 fighters, and the pages showed
 * Masanori Rikiishi “None” (round 216). Such text is no value: never shown, and never stored over a real one.
 */
const PLACEHOLDER = /^(?:none|null|nil|n\/?a|not available|undefined|nan|-+|—|–|\?+)$/i;
export const isPlaceholder = (s: string | null | undefined): boolean => typeof s === "string" && PLACEHOLDER.test(s.trim());
/** The text, or null when it is empty or a placeholder. */
export const realText = (s: string | null | undefined): string | null => (s == null || !s.trim() || isPlaceholder(s) ? null : s);

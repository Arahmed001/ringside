/**
 * Round 248: the review pages and a server that is too busy to answer. On 24 December the site's only thread was held for minutes after an approval; the proxy in front
 * answered 503 with a page that is not JSON, the browser gave up, and the queue either sat on "Loading…" or showed nothing, so an approval that had gone through looked
 * broken. These decide when an answer means "busy, try again" rather than a real refusal, and how long to wait between tries.
 */
export interface Answer { ok: boolean; status: number; data: { error?: string } }

/** Busy, not refused: no answer at all (0), a gateway that gave up (502, 503, 504), or an error answer that is not ours (no `error` code in it). */
export function serverBusy(r: Answer): boolean {
  if (r.ok) return false;
  return r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504 || !r.data?.error;
}

/** Seconds to wait before try `n` (1, 2, …) of reading the queue again: 5, 10, 15, then 20 for good. A decision is never sent again by itself. */
export const retryDelayMs = (n: number) => Math.min(20, 5 * Math.max(1, n)) * 1000;
/** How many tries before the page stops and says so (about ten minutes). */
export const MAX_TRIES = 32;

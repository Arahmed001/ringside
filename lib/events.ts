import type { World } from "./world";
import type { BoutRow, EventRow, BoxerFull } from "./types";
import { namedBouts, namesAFight, namesOf } from "./card-order";

/** Bouts on a card, main event first. Includes cancelled bouts; use `liveBouts` for what is actually happening. */
export function eventBouts(w: World, eventId: number): BoutRow[] {
  return w.boutsByEvent.get(eventId) ?? [];
}
export const isLive = (b: BoutRow) => b.status !== "cancelled";
export const liveBouts = (w: World, eventId: number) => eventBouts(w, eventId).filter(isLive);

/** The event with its headline bout (first non-cancelled bout by billing) and that bout's fighters. Null for a card with nothing to show. */
export function eventWithMain(w: World, e: EventRow) {
  const bouts = eventBouts(w, e.id);
  const main = bouts.find(isLive) ?? bouts[0];
  if (!main) return null;
  return { event: e, bouts, main, red: w.byId.get(main.redId) as BoxerFull, blue: w.byId.get(main.blueId) as BoxerFull, ...namedFight(w, e, bouts) };
}

const byDateCache = new WeakMap<World, Map<string, EventRow[]>>();
/**
 * Whether the fight a card is named after is held (round 218). Of the 6,278 cards named "X vs. Y" with fights held, 2,100 do not hold the named fight: 284 of
 * them because the vendor lists the night twice ("Taylor vs. Pavlik" with the undercard, "Taylor vs Pavlik" with the main event), the rest because the
 * vendor does not have it (it often lists a card's undercard and not its main event). The page says so, and does not call the first fight held the main event.
 * `named`: "held", "elsewhere" (with `namedOn`, the other listing), "missing", or null when the card's name names no fight.
 */
export function namedFight(w: World, e: EventRow, bouts = eventBouts(w, e.id)): { named: "held" | "elsewhere" | "missing" | null; namedOn?: EventRow } {
  if (!namesAFight(e.name)) return { named: null };
  const nameOf = (id: number) => namesOf(w.byId.get(id));
  if (namedBouts(e.name, bouts, nameOf).length) return { named: "held" };
  let byDate = byDateCache.get(w);
  if (!byDate) { byDate = new Map(); for (const x of w.events) { const l = byDate.get(x.date); if (l) l.push(x); else byDate.set(x.date, [x]); } byDateCache.set(w, byDate); }
  // the other listing can be dated a day off (Crawford vs Kavaliauskas: 14 December 2019 here, the fight on a listing of the 15th; round 221)
  const near = [-1, 0, 1].flatMap((d) => byDate!.get(new Date(Date.parse(e.date + "T00:00:00Z") + d * 86400000).toISOString().slice(0, 10)) ?? []);
  const other = near.find((x) => x.id !== e.id && namedBouts(e.name, eventBouts(w, x.id), nameOf).length === 1);
  return other ? { named: "elsewhere", namedOn: other } : { named: "missing" };
}
export type EventView = NonNullable<ReturnType<typeof eventWithMain>>;
export const eventViews = (w: World, events: EventRow[]): EventView[] => events.map((e) => eventWithMain(w, e)).filter((x): x is EventView => x !== null);

const hasLiveBout = (w: World, eventId: number) => eventBouts(w, eventId).some(isLive);

/**
 * Future events that still have at least one bout on the card (cancelled events and empty cards are left out), soonest first.
 * `w.events` is date-ordered, so this walks back from the end and stops at today instead of scanning every event ever held.
 */
export function upcomingEvents(w: World): EventRow[] {
  const out: EventRow[] = [];
  for (let i = w.events.length - 1; i >= 0 && w.events[i].date > w.today; i--) {
    const e = w.events[i];
    if (e.upcoming && hasLiveBout(w, e.id)) out.push(e);
  }
  return out.reverse();
}

/** The `n` most recent completed events with something to show, newest first (walks back from the end, stops after `n`). */
export function recentEvents(w: World, n: number): EventRow[] {
  const out: EventRow[] = [];
  for (let i = w.events.length - 1; i >= 0 && out.length < n; i--) {
    const e = w.events[i];
    if (!e.upcoming && e.status !== "cancelled" && hasLiveBout(w, e.id)) out.push(e);
  }
  return out;
}

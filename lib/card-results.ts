/**
 * Whether a card's results are still to come (round 217): its date is today or has passed, it is not cancelled, and none of its fights has a result. Live showed
 * "Final results" over fights with no result for cards the vendor's update could not bring (29 November and 5-6 December 2026, outside the plan's date range).
 * "today": the card is tonight; "past": its date has passed with no result in; null: upcoming, cancelled, or with results.
 */
export function resultsToCome(e: { date: string; upcoming: boolean; status?: string | null }, bouts: { method?: string | null }[], today: string): "today" | "past" | null {
  if (e.upcoming || e.status === "cancelled" || bouts.length === 0 || bouts.some((b) => b.method)) return null;
  return e.date >= today ? "today" : "past";
}

import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { miniFeed, providerOf, tempDb } from "./helpers";
import { hasPlace, placeLine } from "../lib/format";
import { makeT, tEn } from "../lib/i18n/t";
import ar from "../i18n/ar.json";

/**
 * The supplier stores a venue it did not know as "Unknown" (two cards in December 2026), and pages printed "Unknown , Ferrara", in English
 * on the Arabic pages too. The known parts of a place are printed, and "Unknown" is never a venue (round 210).
 */
process.env.RINGSIDE_NO_SEED = "1";
const cleanup = tempDb("unknown-venue");
after(cleanup);

let wm: typeof import("../lib/world");
let db: import("node:sqlite").DatabaseSync;
before(async () => {
  wm = await import("../lib/world");
  db = await (await import("../lib/db")).getDb();
  await (await import("../lib/ingest")).ingest(db, providerOf(miniFeed()));
});

test("a place is printed from its known parts: a venue stored as Unknown is left out, in English and Arabic", () => {
  const tAr = makeT("ar", ar as unknown as Parameters<typeof makeT>[1]);
  for (const p of ["Unknown", "unknown", " ", "", null, undefined]) assert.equal(hasPlace(p), false, String(p));
  assert.equal(hasPlace("Ferrara"), true);
  assert.equal(placeLine(tEn, ["Unknown", "Ferrara"]), "Ferrara");
  assert.equal(placeLine(tEn, ["Palasport", "Ferrara"]), "Palasport, Ferrara");
  assert.equal(placeLine(tAr, ["Palasport", "Ferrara"]).includes("، "), true, "the Arabic comma between the parts");
  assert.equal(placeLine(tEn, ["Unknown", "Unknown"]), "");
  assert.equal(placeLine(tEn, ["Palasport", "Ferrara"], " · "), "Palasport · Ferrara");
});

test("a venue stored as Unknown is not a venue: not in the busiest venues, not a fighter's most-fought venue", async () => {
  db.prepare("UPDATE events SET venue = 'Unknown'").run();
  wm.invalidateWorld();
  const w = await wm.getWorld();
  assert.ok(w.events.length > 0 && w.events.every((e) => e.venue === "Unknown"));
  const { topVenues, venueCounts } = await import("../lib/venues"), { numbersOf } = await import("../lib/by-the-numbers");
  assert.deepEqual(topVenues(w, 50), []);
  assert.equal(venueCounts(w).all, 0);
  const a = w.boxers[0];
  const mine = w.bouts.filter((x) => (x.redId === a.id || x.blueId === a.id) && !x.upcoming).sort((x, y) => (x.date < y.date ? -1 : 1));
  const byId = new Map(w.events.map((e) => [e.id, e]));
  assert.equal(numbersOf(mine, a.id, (id) => byId.get(id)).venue, null);
});

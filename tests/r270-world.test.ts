import test, { after } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { tempDb } from "./helpers";

/**
 * Round 270 (fix): production went down on 2026-12-25 with "Cannot read properties of undefined (reading 'date')": a past card from the online schedules
 * was left out of the world while a fight on it held a result, so that fight had no card and the whole build failed.
 */
const cleanup = tempDb("r270w");
after(cleanup);

test("a past online card with a fight holding a result stays; a fight with no card is left out, never the build stopped", async () => {
  const main: DatabaseSync = await (await import("../lib/db")).getDb();
  const W = await import("../lib/world");
  const [a, b] = main.prepare("SELECT id FROM boxers ORDER BY id LIMIT 2").all() as { id: number }[];
  main.prepare("INSERT INTO events (external_id, name, date) VALUES ('online:event:x1', 'Past online card', '2026-01-10')").run();
  const ev = (main.prepare("SELECT id FROM events WHERE external_id = 'online:event:x1'").get() as { id: number }).id;
  main.prepare("INSERT INTO bouts (external_id, event_id, red_id, blue_id, rounds, position, method, winner_id) VALUES ('online:bout:x1', ?, ?, ?, 10, 0, 'UD', ?)").run(ev, a!.id, b!.id, a!.id);
  main.prepare("INSERT INTO events (external_id, name, date) VALUES ('online:event:x2', 'Past online card, nothing held', '2026-01-11')").run();
  const ev2 = (main.prepare("SELECT id FROM events WHERE external_id = 'online:event:x2'").get() as { id: number }).id;
  // a vendor fight on a past online card without a result: before the fix its card was dropped and the build stopped
  main.prepare("INSERT INTO bouts (external_id, event_id, red_id, blue_id, rounds, position) VALUES ('v-x2', ?, ?, ?, 10, 0)").run(ev2, a!.id, b!.id);
  W.invalidateWorld();
  const w = await W.getWorld();
  const held = w.bouts.find((x) => x.eventName === "Past online card");
  assert.ok(held && held.method === "UD", "the card stays with its result");
  assert.equal(w.bouts.some((x) => x.eventName === "Past online card, nothing held"), false, "left out, not a crash");
});

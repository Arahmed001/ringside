import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { miniFeed, providerOf, tempDb } from "./helpers";
import { sweepAggregates } from "./league-sweep";
import { canonicalCountry, countryCode, countryName, flag } from "../lib/format";

/**
 * A fighter or card with no country (a correction that cleared it, a damaged row) once crashed the fighter page: the country helpers read a null.
 * The loader now gives a blank place "Unknown", as the importer stores it, and the helpers take a blank without throwing.
 */
process.env.RINGSIDE_NO_SEED = "1";
const cleanup = tempDb("blank-country");
after(cleanup);

let wm: typeof import("../lib/world");
let db: import("node:sqlite").DatabaseSync;
before(async () => {
  wm = await import("../lib/world");
  db = await (await import("../lib/db")).getDb();
  await (await import("../lib/ingest")).ingest(db, providerOf(miniFeed()));
});

test("the country helpers take a blank country without throwing", () => {
  for (const c of [null, undefined, "", "  "]) {
    assert.equal(countryCode(c), undefined);
    assert.equal(countryName(c), "Unknown");
    assert.equal(countryName(c, "ar"), "بلد غير معروف");
    assert.equal(canonicalCountry(c), "Unknown");
    assert.equal(flag(c), "🏳️");
  }
});

test("a fighter or card stored with no country loads as Unknown, and every view of the league still works", async () => {
  const [a, b] = db.prepare("SELECT id FROM boxers ORDER BY id").all() as { id: number }[];
  db.prepare("UPDATE boxers SET country = NULL WHERE id = ?").run(a.id);
  db.prepare("UPDATE boxers SET country = '' WHERE id = ?").run(b.id);
  db.prepare("UPDATE events SET country = NULL, city = NULL").run();
  wm.invalidateWorld();
  const w = await wm.getWorld();
  assert.deepEqual(w.boxers.map((x) => x.country), ["Unknown", "Unknown"]);
  assert.ok(w.events.length > 0 && w.events.every((e) => e.country === "Unknown" && e.city === "Unknown"));
  assert.deepEqual(await sweepAggregates(w), []);
});

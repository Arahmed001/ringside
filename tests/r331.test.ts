import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeBoxer, miniFeed, tempDb } from "./helpers";
import { beltName } from "../lib/lineage";

/** Round 331: one belt whatever the spelling of its title, and an interim reign that ends when its holder wins (or loses a fight for) the full title. */
const cleanupDb = tempDb("r331");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ringside-r331-"));
after(() => { cleanupDb(); fs.rmSync(dir, { recursive: true, force: true }); });

let w: Awaited<ReturnType<typeof import("../lib/world").getWorld>>;
let L: typeof import("../lib/lineage");

before(async () => {
  const feed = miniFeed();
  feed.boxers.push(...["C", "D", "E"].map((id) => makeBoxer(id)));
  feed.orgs.push({ externalId: "WBC", name: "World Boxing Council", kind: "sanctioning_body" }, { externalId: "WBA", name: "World Boxing Association", kind: "sanctioning_body" });
  let n = 0;
  const add = (date: string, red: string, blue: string, winner: string | null, title: string, org: string, over: Record<string, unknown> = {}) => {
    const id = `R${++n}`;
    feed.events.push({ externalId: id, name: `Card ${n}`, date, venue: "Arena", city: "Reno", country: "United States" });
    feed.bouts.push({ externalId: `${id}-b`, eventExternalId: id, redExternalId: red, blueExternalId: blue, weightClass: "Lightweight", rounds: 12, winnerExternalId: winner, method: winner ? "UD" : "DRAW", endRound: 12, title, titleOrgExternalId: org, position: 1, ...over } as never);
  };
  const interim = "WBC Interim World Lightweight Champion", full = "WBC World Lightweight Champion";
  add("2020-01-01", "A", "B", "A", interim, "WBC");            // A interim champion
  add("2020-03-01", "A", "C", null, full, "WBC");              // a draw for the full title settles nothing
  add("2020-06-01", "A", "C", "A", full, "WBC");               // A wins the full title: interim no longer
  add("2021-01-01", "D", "E", "D", interim, "WBC");            // D takes the empty interim belt
  add("2021-06-01", "A", "D", "A", "WBC World Lightweight", "WBC"); // and loses to the champion (the title written without "Champion")
  add("2022-01-01", "E", "B", "E", interim, "WBC");            // E holds it still
  add("2022-02-01", "E", "B", "E", "WBA World Lightweight Champion", "WBA"); // another body's title changes nothing
  add("2022-03-01", "B", "C", "B", "WBA Super World Lightweight Champion", "WBA", { weightClass: "Super Lightweight" }); // the super lightweight title, garbled
  const file = path.join(dir, "feed.json");
  fs.writeFileSync(file, JSON.stringify(feed));
  process.env.BOXING_PROVIDER = "file"; process.env.BOXING_FILE = file;
  w = await (await import("../lib/world")).getWorld();
  L = await import("../lib/lineage");
});
const who = (id: number) => w.byId.get(id)!.name.replace("Fighter ", "");
const line = (title: string) => L.belts(w).filter((b) => b.title === title).map((b) => b.reigns.map((r) => [who(r.boxerId), r.how, r.end, r.endedBy]));

test("an interim reign ends when its holder wins the full title or loses a fight for it, and not by a draw or another body's title", () => {
  assert.deepEqual(line("WBC Interim World Lightweight Champion"), [[
    ["A", "first", "2020-06-01", "promoted"], ["D", "vacant", "2021-06-01", "lost"], ["E", "vacant", null, null],
  ]]);
});

test("a title with and without 'Champion' is one belt, and the old address still finds it", () => {
  assert.deepEqual(line("WBC World Lightweight Champion"), [[["A", "first", null, null]]]);
  const b = L.beltBySlug(w, "world-boxing-council-wbc-world-lightweight-champion-lightweight")!;
  assert.equal(b.titleFights, 3);
  assert.equal(L.beltBySlug(w, "world-boxing-council-wbc-world-lightweight-lightweight"), b);
  assert.equal(L.beltBySlug(w, "world-boxing-association-wba-super-world-lightweight-champion-super-lightweight")!.title, "WBA World Super Lightweight Champion");
});

test("beltName: the division named in the title, the slipped 'Super', and titles of other shapes", () => {
  const n = (t: string, d: string) => { const x = beltName(t, d); return [x.name, x.division]; };
  assert.deepEqual(n("WBA Super World Welterweight Champion", "Super Welterweight"), ["WBA World Super Welterweight Champion", "Super Welterweight"]);
  assert.deepEqual(n("WBA Super World Welterweight Champion", "Welterweight"), ["WBA Super World Welterweight Champion", "Welterweight"]);
  assert.deepEqual(n("WBA Super World Super Featherweight Champion", "Super Featherweight"), ["WBA Super World Super Featherweight Champion", "Super Featherweight"]);
  assert.deepEqual(n("IBF World Minimumweight Champion", "Light Flyweight"), ["IBF World Minimumweight Champion", "Minimumweight"]);
  assert.deepEqual(n("The Ring Lightweight Champion", "Lightweight"), ["The Ring Lightweight Champion", "Lightweight"]);
  assert.equal(beltName("WBO World Junior Welterweight Champion", "Super Lightweight").division, "Super Lightweight");
});

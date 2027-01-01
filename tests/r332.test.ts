import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { makeBoxer, miniFeed, tempDb } from "./helpers";
import { moreTitles } from "../lib/providers/boxing-data-api";
import { fillMoreTitles, parseTitles } from "../lib/more-titles";

/** Round 332: every title at stake in a fight, and fights whose titles the supplier has wrong. */
const cleanupDb = tempDb("r332");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ringside-r332-"));
const file = (name: string, data: unknown) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(data)); return f; };
process.env.FIGHT_CORRECTIONS = file("fights.json", []); process.env.FIGHTER_CORRECTIONS = file("fighters.json", []); process.env.MORE_TITLES = file("more.json", { fights: {} });
after(() => { cleanupDb(); fs.rmSync(dir, { recursive: true, force: true }); });

const WBC = "WBC World Lightweight Champion", WBA = "WBA World Lightweight Champion", WBO = "WBO World Lightweight Champion";
let w: Awaited<ReturnType<typeof import("../lib/world").getWorld>>, L: typeof import("../lib/lineage"), fc: typeof import("../lib/fight-corrections"), db: DatabaseSync;
const row = (id: string) => ({ ...db.prepare("SELECT title t, more_titles m, weight_class d, (SELECT name FROM orgs WHERE id = title_org_id) o FROM bouts WHERE external_id = ?").get(id) as { t: string | null; m: string | null; d: string; o: string | null } });

before(async () => {
  const feed = miniFeed();
  feed.boxers.push(makeBoxer("C"));
  feed.orgs.push({ externalId: "WBC", name: "World Boxing Council", kind: "sanctioning_body" }, { externalId: "WBA", name: "World Boxing Association", kind: "sanctioning_body" }, { externalId: "WBO", name: "World Boxing Organization", kind: "sanctioning_body" });
  let n = 0;
  const add = (date: string, red: string, blue: string, winner: string, title: string, org: string, more?: string[]) => {
    const id = `U${++n}`;
    feed.events.push({ externalId: id, name: `Card ${n}`, date, venue: "Arena", city: "Reno", country: "United States" });
    feed.bouts.push({ externalId: `${id}-b`, eventExternalId: id, redExternalId: red, blueExternalId: blue, weightClass: "Lightweight", rounds: 12, winnerExternalId: winner, method: "UD", endRound: 12, title, titleOrgExternalId: org, position: 1, ...(more ? { moreTitles: more } : {}) } as never);
  };
  add("2021-01-01", "A", "C", "A", WBC, "WBC");              // A holds the WBC belt
  add("2021-02-01", "B", "C", "B", WBA, "WBA");              // B the WBA one
  add("2021-06-01", "A", "B", "A", WBC, "WBC", [WBA]);       // A defends one and wins the other
  add("2021-12-01", "A", "C", "A", WBC, "WBC", [WBA, WBO]);  // three belts at once
  process.env.BOXING_PROVIDER = "file"; process.env.BOXING_FILE = file("feed.json", feed);
  w = await (await import("../lib/world")).getWorld();
  L = await import("../lib/lineage"); fc = await import("../lib/fight-corrections");
  db = await (await import("../lib/db")).getDb();
});

test("the supplier's other titles are read once each, and only for a body the site knows", () => {
  assert.deepEqual(moreTitles([WBC, WBA, WBA, WBC, null, "Some Other World Champion"]), [WBA]);
  assert.deepEqual([moreTitles([WBC]), moreTitles(undefined)], [[], []]);
  assert.deepEqual([parseTitles(null), parseTitles("not json"), parseTitles("[]"), parseTitles('["x"]')], [undefined, undefined, undefined, ["x"]]);
});

test("a unification moves every belt at stake", () => {
  const belt = (body: string) => L.belts(w).find((b) => b.title.startsWith(body))!, holder = (body: string) => w.byId.get(belt(body).current!.boxerId)!.name;
  assert.equal(new Set(["WBC", "WBA", "WBO"].map(holder)).size, 1);
  assert.deepEqual([belt("WBA").reigns.length, belt("WBC").reigns.length, belt("WBC").current!.defenses.length, belt("WBA").current!.defenses.length], [2, 1, 2, 1]);
  const b = w.bouts.filter((x) => x.title).at(-1)!;
  assert.deepEqual(L.boutTitles(w, b).map((x) => x.title), [WBC, WBA, WBO]);
});

test("belts defended or held at once count once in a career", async () => {
  const { buildRecap } = await import("../lib/recap");
  const { recordList } = await import("../lib/records");
  assert.equal(recordList(w, "defenses")[0].value, 2, "two fights, though they were three defences of one belt or another");
  const at = (d: string) => w.bouts.find((b) => b.title && w.events.find((e) => e.id === b.eventId)!.date === d)!;
  const recap = buildRecap(w, at("2021-06-01").id)!; // a defence of the first belt, a win of the second: the win is the story
  assert.equal(recap.title!.kind, "crowned");
  assert.match(JSON.stringify(recap.title), /wba/);
});

test("titles already loaded are filled from the file, and never over a list", () => {
  db.prepare("UPDATE bouts SET more_titles = NULL WHERE external_id = 'U3-b'").run();
  const f = file("fill.json", { fights: { "U3-b": [WBA], "U4-b": ["WBO World Middleweight Champion"], "E1-1": [WBA], gone: [WBA] } });
  assert.equal(fillMoreTitles(db, f), 1, "not the fight with a list, the one with no title, or one not held");
  assert.equal(row("U3-b").m, JSON.stringify([WBA]));
  assert.equal(fillMoreTitles(db, f), 0);
  assert.equal(fillMoreTitles(db, path.join(dir, "none.json")), 0);
});

test("a titles entry sets the titles, the body and the division, and leaves a fight that holds others", async () => {
  const { correctionsStatus } = await import("../lib/corrections-status");
  const why = { source: "https://en.wikipedia.org/wiki/X", reason: "a test of the entry", decided: "owner, 2026-12-31" };
  const c = { titles: "U4-b", held: [WBC, WBA, WBO], is: ["WBO World Junior Welterweight Champion", "WBA World Super Lightweight Champion"], division: "Super Lightweight", ...why };
  const state = (x: object) => correctionsStatus(db, { fights: [x as never], fighters: [] })[0].state;
  assert.deepEqual(fc.correctionProblems(c), []);
  assert.match(fc.correctionProblems({ ...c, held: ["USBA title"] }).join(), /each starting with its body/);
  assert.match(fc.correctionProblems({ ...c, division: "Welter" }).join(), /division/);
  assert.match(fc.correctionProblems({ ...c, source: undefined }).join(), /source page/);
  assert.equal(state(c), "pending");
  assert.equal(fc.applyFightCorrections(db, [c]).titlesSet, 1);
  assert.deepEqual(row("U4-b"), { t: c.is[0], m: JSON.stringify(c.is.slice(1)), d: "Super Lightweight", o: "World Boxing Organization" });
  assert.deepEqual([state(c), fc.applyFightCorrections(db, [c]).titlesSet], ["applied", undefined]);
  const none = { titles: "U1-b", held: [WBC], is: [], ...why };
  assert.equal(fc.applyFightCorrections(db, [none]).titlesSet, 1);
  assert.deepEqual(row("U1-b"), { t: null, m: null, d: "Lightweight", o: null });
  const other = { titles: "U2-b", held: [WBC], is: [], ...why }; // it holds the WBA title
  const r = fc.applyFightCorrections(db, [other]);
  assert.deepEqual([r.titlesSet, r.waiting.length, state(other), row("U2-b").t], [undefined, 1, "waiting", WBA]);
  assert.equal(state({ ...none, titles: "gone" }), "nothing to do");
});

test("the committed titles: one entry a fight, bodies and divisions the site knows, none the fill would undo", async () => {
  const { beltName } = await import("../lib/lineage"), { normalizeDivision } = await import("../lib/divisions");
  const at = (f: string) => path.join(process.cwd(), "data", "corrections", f);
  const list = fc.loadFightCorrections(at("fights.json")).filter((c) => c.titles), fill = (JSON.parse(fs.readFileSync(at("more-titles.json"), "utf8")) as { fights: Record<string, string[]> }).fights;
  assert.ok(list.length > 80);
  assert.equal(new Set(list.map((c) => c.titles)).size, list.length);
  for (const c of list) {
    assert.ok(c.is!.length !== 1 || !fill[c.titles!], `${c.titles}: the fill would add titles back`);
    for (const t of c.is!) {
      const d = normalizeDivision(t.replace(/^The Ring |^\S+( Super| Interim)? World | Champion$/g, "").replace(/ Champion$/, ""));
      assert.ok(d, t);
      if (c.division) assert.equal(d, c.division, t);
      if (!t.startsWith("The Ring")) assert.equal(beltName(t, d).division, d, t);
    }
  }
  for (const l of Object.values(fill)) assert.ok(parseTitles(JSON.stringify(l)));
});

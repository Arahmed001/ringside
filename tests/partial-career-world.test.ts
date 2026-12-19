import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tempDb } from "./helpers";

process.env.RINGSIDE_NO_SEED = "1";
process.env.BOXING_API_STORAGE_CONFIRMED = "1";
const cleanup = tempDb("partial-career-world");
after(cleanup);

/**
 * Round 79, on a league loaded in part (500 of 3,000 fighters, so most careers are held in part): the filters and answers that compare careers use the career as the
 * fighter's page shows it. Before, "undefeated" listed fighters whose page said 14-1-1. (The all-time lists say they count "the fights on record", and still do.)
 */
test("on a league held in part, 'undefeated' and the record filters agree with the records the pages show", async () => {
  const { makeWorld, mockVendor } = await import("../lib/vendor-mock");
  const { boxingDataApiProvider } = await import("../lib/providers/boxing-data-api");
  const { getDb } = await import("../lib/db");
  const { ingest } = await import("../lib/ingest");
  const { getWorld, careerView } = await import("../lib/world");
  const { applyFilters } = await import("../lib/ai");
  const league = makeWorld({ fighters: 3000, fights: 3700, upcoming: 4, seed: 8, today: "2026-10-03" });
  const p = boxingDataApiProvider({ key: "k".repeat(40), purpose: "evaluation", fetchImpl: mockVendor(league).fetchImpl, scheduleDays: 0, maxRequests: 1e6, retries: 0, gapMs: 0, sleep: async () => {}, log: () => {}, maxFighters: 500 });
  const db = await getDb();
  await ingest(db, p, { strict: false });
  const w = await getWorld();
  const part = w.boxers.filter((b) => careerView(b).source === "supplier");
  assert.ok(part.length > 100, `most careers are held in part (${part.length} of ${w.boxers.length})`);

  // undefeated: nobody whose page shows a loss, and everybody whose page shows none
  const shown = (b: (typeof w.boxers)[number]) => careerView(b);
  const undefeated = applyFilters(w.boxers, { undefeated: true }, w, {});
  assert.ok(undefeated.length > 0);
  assert.ok(undefeated.every((b) => shown(b).losses === 0), "no 'undefeated' fighter has a loss on his page");
  const missed = w.boxers.filter((b) => shown(b).losses === 0 && b.bouts > 0 && !undefeated.includes(b));
  assert.deepEqual(missed.map((b) => b.name), [], "and nobody with no loss on his page is missing");
  const heldNoLoss = w.boxers.filter((b) => b.losses === 0 && b.bouts > 0 && shown(b).losses > 0);
  assert.ok(heldNoLoss.length > 0, "the league does have fighters whose fights held hold no loss but whose career has one (what the old filter listed wrongly)");
});

test("the knockout figures printed in the scouting text, the preview, the upset signals and the rankings table are the ones the fighter page shows (round 86)", async () => {
  const { makeWorld, mockVendor } = await import("../lib/vendor-mock");
  const { boxingDataApiProvider } = await import("../lib/providers/boxing-data-api");
  const { getDb } = await import("../lib/db");
  const { ingest } = await import("../lib/ingest");
  const { getWorld, koView, careerView } = await import("../lib/world");
  const { rulesReport } = await import("../lib/ai");
  const db = await getDb();
  db.exec("DELETE FROM bouts; DELETE FROM events; DELETE FROM boxers;");
  const league = makeWorld({ fighters: 3000, fights: 3700, upcoming: 4, seed: 8, today: "2026-10-03" });
  const p = boxingDataApiProvider({ key: "k".repeat(40), purpose: "evaluation", fetchImpl: mockVendor(league).fetchImpl, scheduleDays: 0, maxRequests: 1e6, retries: 0, gapMs: 0, sleep: async () => {}, log: () => {}, maxFighters: 500 });
  await ingest(db, p, { strict: false });
  const w = await getWorld();
  // a fighter held in part, whose career knockouts the supplier states, and whose held rate differs from the career rate
  const b = w.boxers.find((x) => careerView(x).source === "supplier" && x.vendorRecord && typeof x.vendorRecord.koWins === "number" && x.kos > 0 && Math.abs(Math.round(x.koRate * 100) - Math.round(koView(x).rate * 100)) >= 5 && koView(x).kos > 0);
  assert.ok(b, "the league has a part-held fighter whose held and career knockout rates differ");
  const shown = Math.round(koView(b!).rate * 100), held = Math.round(b!.koRate * 100);
  assert.notEqual(shown, held);
  const text = rulesReport(b!, w);
  assert.ok(text.includes(`${koView(b!).kos}`) && text.includes(`${shown}%`), `the report says the career figures (${koView(b!).kos} KOs, ${shown}%): ${text}`);
  assert.ok(!text.includes(`${held}%`) || held === shown, "and not the rate of the fights held");
});

test("round 215: a career held in part says no knockout count or stoppage concern the data does not have", async () => {
  const { getWorld } = await import("../lib/world");
  const { rulesReport } = await import("../lib/ai");
  const w = await getWorld();
  const base = w.boxers.find((x) => x.sex !== "female" && x.wins > 0);
  assert.ok(base, "the world from the test above is loaded");
  // 4-0-0 by the supplier, which gives no knockouts, none of the fights held (Olexandr Streltsov after the December update)
  const none = { ...base!, vendorRecord: { wins: 4, losses: 0, draws: 0 }, wins: 0, losses: 0, draws: 0, kos: 0, koRate: 0, koLosses: 0, recordDisputed: false };
  const t1 = rulesReport(none, w);
  assert.match(t1, /4-0-0\./, t1);
  assert.doesNotMatch(t1, /knockouts/, "no knockout count counted from no fights");
  // 22-2-0, never stopped by the supplier's count, one stoppage loss among the 3 fights held (Elnur Samedov)
  const held = { ...base!, vendorRecord: { wins: 22, losses: 2, draws: 0, koWins: 11, stopped: 0 }, wins: 2, losses: 1, draws: 0, kos: 2, koRate: 1, koLosses: 1, recordDisputed: false };
  assert.doesNotMatch(rulesReport(held, w), /Concern/, "the career's stoppages, not the fights held");
  assert.match(rulesReport({ ...held, vendorRecord: { ...held.vendorRecord, stopped: 2 } }, w), /Concern: most of his defeats came by stoppage\./);
  // and the supplier saying nothing of stoppages says nothing either
  assert.doesNotMatch(rulesReport({ ...held, vendorRecord: { wins: 22, losses: 2, draws: 0 } }, w), /Concern|knockouts/);
});

test("round 216: a style is read from the career the page shows, and not guessed when too little of it is held", async () => {
  const { getWorld } = await import("../lib/world");
  const { archetype } = await import("../lib/style");
  const w = await getWorld();
  const base = w.boxers.find((x) => x.sex !== "female" && x.wins > 0);
  assert.ok(base);
  const held3 = { ...base!, bouts: 3, wins: 2, losses: 1, draws: 0, kos: 2, koRate: 1, koLosses: 1, winRate: 2 / 3, avgRounds: 4, recordDisputed: false };
  // 22-2-0 with 11 knockouts and never stopped, 3 fights held (Elnur Samedov): not a prospect; 50% knockouts and no stoppages is an iron-chin brawler
  assert.equal(archetype({ ...held3, vendorRecord: { wins: 22, losses: 2, draws: 0, koWins: 11, stopped: 0 } }), "Iron-Chin Brawler");
  // the supplier gives no knockouts: unclassified, not a prospect and not guessed
  assert.equal(archetype({ ...held3, vendorRecord: { wins: 22, losses: 2, draws: 0 } }), "Unclassified");
  // a losing career is a journeyman whatever is held
  assert.equal(archetype({ ...held3, vendorRecord: { wins: 5, losses: 20, draws: 1 } }), "Journeyman");
  // a short career is still a prospect
  assert.equal(archetype({ ...held3, vendorRecord: { wins: 4, losses: 1, draws: 0 } }), "Prospect");
  // stoppages not given: never an iron chin (the knockout rate alone says knockout artist at 55% and over)
  assert.notEqual(archetype({ ...held3, vendorRecord: { wins: 20, losses: 2, draws: 0, koWins: 9 } }), "Iron-Chin Brawler");
});

test("round 216: no knockout count beside a career record whose knockouts are unknown, in the cards, rankings, compare table and page description", () => {
  const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
  assert.match(read("components/ui.tsx"), /\{knockouts\(b\) && <span[^>]*>\{t\("\{n\} KO"/);
  assert.match(read("app/[locale]/rankings/[division]/page.tsx"), /\{knockouts\(champ\.boxer\) && <> · \{t\("\{n\} KO", \{ n: koView\(champ\.boxer\)\.kos \}\)\}/, "and the champion line counts the career's knockouts, not the fights held");
  assert.match(read("app/[locale]/compare/page.tsx"), /knockouts\(A\) \? pct\(koView\(A\)\.rate\) : DASH/);
  assert.match(read("app/[locale]/boxers/[slug]/page.tsx"), /!knockouts\(b\)[^\n]*\n[^\n]*\n\s*\? t\("\{name\}: \{division\} boxer from \{country\}\. Record \{record\} and a/);
});

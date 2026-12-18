import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { miniFeed, providerOf, tempDb } from "./helpers";
import { sweepAggregates } from "./league-sweep";
import { canonicalCountry, countryCode, countryName, flag, hasCountry } from "../lib/format";
import { makeT } from "../lib/i18n/t";
import ar from "../i18n/ar.json";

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

test("a fighter with no country is never \"from Unknown\": the scouting report and the dream-fight flags leave the country out, in English and Arabic (round 199)", async () => {
  assert.equal(hasCountry("Unknown"), false); assert.equal(hasCountry(""), false); assert.equal(hasCountry(null), false); assert.equal(hasCountry("Mexico"), true);
  const w = await wm.getWorld(); // both fighters were stored with no country by the test above
  const { rulesReport } = await import("../lib/ai"), { dreamFight } = await import("../lib/matchmaking");
  const tAr = makeT("ar", ar as unknown as Parameters<typeof makeT>[1]);
  const [a, b] = w.boxers;
  const en = rulesReport(a, w), arText = rulesReport(a, w, tAr);
  assert.doesNotMatch(en, /from Unknown|Unknown/); assert.match(en, /^Fighter \S+ is a /);
  assert.doesNotMatch(arText, /Unknown|غير معروف/);
  assert.ok(!dreamFight(w, a, b).flags.some((f) => /Unknown/.test(f)), "two fighters with no country are not an all-Unknown fight");
});

test("a fighter with no country shows no \"Unknown\" beside the name: the embedded fighter card leaves the country out, in English and Arabic (round 201)", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  type Page = (a: { params: Promise<Record<string, string>>; searchParams: Promise<Record<string, string | undefined>> }) => Promise<unknown>;
  const page = (await import("../app/embed/[locale]/fighter/[slug]/page")).default as unknown as Page;
  const w = await wm.getWorld(); // both fighters were stored with no country by the test above
  const slug = w.boxers[0].slug;
  for (const locale of ["en", "ar"]) {
    const html = renderToStaticMarkup((await page({ params: Promise.resolve({ locale, slug }), searchParams: Promise.resolve({}) })) as never);
    assert.doesNotMatch(html, /Unknown|غير معروف|🏳/, `${locale}: no country, no word and no white flag`);
    assert.match(html, locale === "en" ? /Lightweight|weight/ : /وزن/, `${locale}: the division still shows`);
  }
});

test("no country on record is not a country: a fighter's \"Fought in\" and the analytics count leave it out (round 208)", async () => {
  const w = await wm.getWorld(); // both fighters, and every card, were stored with no country by the test above
  const { overview } = await import("../lib/analytics"), { numbersOf } = await import("../lib/by-the-numbers");
  assert.equal(overview(w).countries, 0, "two fighters with no country are no country at all");
  const a = w.boxers[0];
  const mine = w.bouts.filter((x) => (x.redId === a.id || x.blueId === a.id) && !x.upcoming).sort((x, y) => (x.date < y.date ? -1 : 1));
  assert.ok(mine.length > 0);
  const byId = new Map(w.events.map((e) => [e.id, e]));
  assert.deepEqual(numbersOf(mine, a.id, (id) => byId.get(id)).countries, [], "cards with no country are not a country fought in");
  assert.deepEqual(numbersOf(mine, a.id, (id) => ({ ...byId.get(id)!, country: "Mexico" })).countries.map((c) => c.name), ["Mexico"], "a card with a country still counts");
});

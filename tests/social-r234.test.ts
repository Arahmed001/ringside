import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { tempDb } from "./helpers";
import type { DatabaseSync } from "node:sqlite";

process.env.WIKIMEDIA_CONTACT = "tests@invalid.example";
process.env.WIKIDATA_GAP_MS = "0";
process.env.RINGSIDE_NO_SEED = "1";
const cleanup = tempDb("social-r234");
after(cleanup);

/** Round 234: fighters' own social media accounts from Wikidata, shown as links and, for YouTube and Facebook, a click-to-load embed; photos look up linked fighters first. */
let S: typeof import("../lib/importers/social");
let db: DatabaseSync;
before(async () => { S = await import("../lib/importers/social"); db = await (await import("../lib/db")).getDb(); });

const row = (q: string, prop: string, v: string) => ({ b: { value: `http://www.wikidata.org/entity/${q}` }, p: { value: `http://www.wikidata.org/prop/direct/${prop}` }, v: { value: v } });

test("a handle becomes a link only when it is well formed for its network; anything else is never shown", () => {
  assert.equal(S.socialLink("instagram", "canelo")?.url, "https://www.instagram.com/canelo/");
  assert.equal(S.socialLink("x", "Tyson_Fury")?.url, "https://x.com/Tyson_Fury");
  assert.equal(S.socialLink("tiktok", "some.fighter")?.url, "https://www.tiktok.com/@some.fighter");
  assert.equal(S.socialLink("youtube", "UC6SduhihRQEIkXvt2s7TDag")?.url, "https://www.youtube.com/channel/UC6SduhihRQEIkXvt2s7TDag");
  for (const [n, h] of [["instagram", "a/b"], ["x", "javascript:alert(1)"], ["x", "far_too_long_for_x_handles"], ["youtube", "canelo"], ["facebook", "x\"onclick"], ["myspace", "tom"]])
    assert.equal(S.socialLink(n, h), null, `${n} ${h}`);
});

test("rows from Wikidata: the first account per network, a leading @ dropped, malformed values skipped", () => {
  const m = S.handlesFromRows([row("Q1", "P2003", "first"), row("Q1", "P2003", "second"), row("Q1", "P2002", "@handle"), row("Q1", "P2397", "not-a-channel"), row("Q2", "P9999", "x")]);
  assert.deepEqual([...m.get("Q1")!], [["instagram", "first"], ["x", "handle"]]);
  assert.equal(m.has("Q2"), false);
});

test("the import replaces a fighter's accounts, records the check and waits 30 days before asking again", async () => {
  db.exec("DELETE FROM boxers");
  db.prepare("INSERT INTO boxers (id, external_id, slug, name, wikidata_id, rating) VALUES (1,'a','a','A','Q1',1600),(2,'b','b','B','Q2',1500),(3,'c','c','C',NULL,1700)").run();
  db.prepare("INSERT INTO boxer_social (boxer_id, network, handle) VALUES (1,'facebook','oldpage1')").run();
  const queries: string[] = [];
  const s = await S.importSocial(db, { now: new Date("2026-12-21T00:00:00Z"), fetchRows: async (q) => { queries.push(q); return [row("Q1", "P2003", "a_fighter"), row("Q1", "P2002", "afighter")]; } });
  assert.deepEqual(s, { checked: 2, withLinks: 1, links: 2 });
  assert.match(queries[0], /wd:Q1 wd:Q2/); assert.doesNotMatch(queries[0], /Q3/); // only linked fighters are asked about
  assert.deepEqual(db.prepare("SELECT network, handle FROM boxer_social WHERE boxer_id = 1 ORDER BY network").all().map((r) => ({ ...r })), [{ network: "instagram", handle: "a_fighter" }, { network: "x", handle: "afighter" }]);
  const again = await S.importSocial(db, { now: new Date("2027-01-10T00:00:00Z"), fetchRows: async () => { throw new Error("asked too soon"); } });
  assert.equal(again.checked, 0);
  const later = await S.importSocial(db, { now: new Date("2027-01-25T00:00:00Z"), fetchRows: async () => [] });
  assert.equal(later.checked, 2);
  assert.equal((db.prepare("SELECT count(*) n FROM boxer_social").get() as { n: number }).n, 0); // an account removed from Wikidata goes
});

test("YouTube and Facebook accounts get the platforms' own embeds, on the hosts the site already allows; X, Instagram and TikTok stay links", async () => {
  const { EMBED_HOSTS } = await import("../lib/social/post");
  const links = ["UC6SduhihRQEIkXvt2s7TDag", "TysonFuryGypsyKing"].map((h, i) => S.socialLink(i ? "facebook" : "youtube", h)!).concat([S.socialLink("x", "Tyson_Fury")!, S.socialLink("instagram", "tysonfury")!]);
  const e = S.accountEmbeds(links);
  assert.deepEqual(e.map((x) => x.network), ["youtube", "facebook"]);
  assert.equal(e[0].embed, "https://www.youtube-nocookie.com/embed/videoseries?list=UU6SduhihRQEIkXvt2s7TDag&rel=0");
  assert.match(e[1].embed, /^https:\/\/www\.facebook\.com\/plugins\/page\.php\?href=https%3A%2F%2Fwww\.facebook\.com%2FTysonFuryGypsyKing&/);
  for (const x of e) assert.ok(Object.values(EMBED_HOSTS).includes(new URL(x.embed).host));
});

test("the photo lookup asks about fighters linked to Wikidata first, and the nightly enrichment looks up 1,000 a run", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../lib/media/resolve.ts", import.meta.url), "utf8");
  assert.match(src, /ORDER BY \(b\.wikidata_id IS NOT NULL AND b\.wikidata_id <> ''\) DESC, b\.rating DESC/);
  const { enrichSteps, HEADSHOTS_PER_RUN } = await import("../lib/vendor-enrich");
  assert.deepEqual(enrichSteps().find((s) => s.id === "headshots")!.args, ["--limit", String(HEADSHOTS_PER_RUN)]);
  assert.deepEqual(enrichSteps(20).find((s) => s.id === "headshots")!.args, ["--limit", "20"]);
  assert.deepEqual(enrichSteps().find((s) => s.id === "social")!.script, "scripts/import-social.ts");
});

test("news results: a technical unanimous, split or majority decision is a technical decision, not a full-distance one", async () => {
  const { methodOf } = await import("../lib/scrape/results");
  for (const p of ["by Technical Unanimous Decision", "by technical split decision", "via technical majority decision", "by technical decision"]) assert.equal(methodOf(p), "TD", p);
  assert.equal(methodOf("by Unanimous Decision"), "UD");
});

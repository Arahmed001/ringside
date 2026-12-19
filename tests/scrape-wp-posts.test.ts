import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PoliteFetcher } from "../lib/research/fetcher";
import { parsePosts, postsFrom, postsPageUrl } from "../lib/scrape/wp-posts";
import { SITES } from "../lib/scrape/sites";

test("a WordPress list of posts: its address, its posts, and the day it is read from (round 212)", () => {
  assert.equal(postsPageUrl("https://wbcboxing.com/wp-json/wp/v2/posts", "2026-07-20", 2), "https://wbcboxing.com/wp-json/wp/v2/posts?after=2026-07-20T00:00:00&per_page=100&page=2&orderby=date&order=desc&_fields=link,date");
  assert.deepEqual(parsePosts('[{"date":"2026-12-18T15:42:35","link":"https://wbcboxing.com/en/a-weigh-in/"},{"link":"javascript:x","date":"x"},{"date":"2026-12-17"}]'), [{ date: "2026-12-18T15:42:35", link: "https://wbcboxing.com/en/a-weigh-in/" }]);
  assert.deepEqual(parsePosts('{"code":"rest_post_invalid_page_number"}'), [], "past the last page WordPress answers with an error object");
  assert.deepEqual(parsePosts("<html>"), []);
  assert.equal(postsFrom("2000-01-01", ["2026-06-15T17:23:25+00:00", "2026-07-20T21:21:18+00:00", undefined]), "2026-07-20", "after what the sitemaps already cover");
  assert.equal(postsFrom("2026-11-15", ["2026-07-20T21:21:18+00:00"]), "2026-11-15", "or after --since, when that is later");
  assert.ok(SITES.wbc.posts, "the WBC is read from its list of posts as well");
});

test("the fetcher reads a JSON list of posts raw, like a sitemap, and a listing may ask for a fresher copy than 14 days", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-posts-"));
  let clock = 1_000_000, asked = 0;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    if (String(input).endsWith("robots.txt")) return new Response("", { headers: { "content-type": "text/plain" } });
    asked++;
    return new Response(`[{"date":"2026-12-18T15:42:35","link":"https://wbcboxing.com/en/n${asked}/"}]`, { headers: { "content-type": "application/json; charset=UTF-8" } });
  }) as typeof fetch;
  const f = new PoliteFetcher({ contact: "research@example.org", fetchImpl, cacheDir: dir, delayMs: 0, now: () => clock, sleep: async () => {} });
  const url = "https://wbcboxing.com/wp-json/wp/v2/posts?per_page=1";
  const asPage = await f.get(url);
  assert.equal(asPage.ok, false, "not as a page: JSON is not a page to quote");
  const first = await f.get(url, { raw: true, maxAgeMs: 6 * 3600_000 });
  assert.ok(first.ok && parsePosts(first.raw ?? "").length === 1);
  clock += 3600_000;
  const soon = await f.get(url, { raw: true, maxAgeMs: 6 * 3600_000 });
  assert.ok(soon.ok && soon.fromCache, "an hour later: the kept copy");
  clock += 6 * 3600_000;
  const later = await f.get(url, { raw: true, maxAgeMs: 6 * 3600_000 });
  assert.ok(later.ok && !later.fromCache && /n\d\//.test(later.raw ?? ""), "seven hours later: asked again");
  assert.equal(asked, 3);
  fs.rmSync(dir, { recursive: true });
});

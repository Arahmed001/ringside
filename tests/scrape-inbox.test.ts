import test from "node:test";
import assert from "node:assert/strict";
import { inboxClaims, parseInbox } from "../lib/scrape/inbox";
import type { ResearchFact } from "../lib/research/types";

const claim = (url: string, fighter: string, lb: number) => ({ kind: "weigh_in", fighter, sourceUrl: url, values: { officialLb: lb } } as unknown as ResearchFact);

test("a partial scrape keeps the claims of the pages it did not read, and replaces those of the pages it read (round 211)", () => {
  const earlier = [claim("https://a/1", "A", 147), claim("https://a/2", "B", 160), claim("https://a/2", "C", 159.5)];
  const found = [claim("https://a/2", "B", 160.2), claim("https://a/3", "D", 126)];
  const kept = inboxClaims(earlier, new Set(["https://a/2", "https://a/3"]), found, true);
  assert.deepEqual(kept.map((c) => `${c.sourceUrl} ${c.fighter}`), ["https://a/1 A", "https://a/2 B", "https://a/3 D"], "page 1 kept; page 2 as read now (C no longer given); page 3 new");
  assert.deepEqual(inboxClaims(earlier, new Set(), [], true), earlier, "a partial run that read nothing changes nothing");
  assert.deepEqual(inboxClaims(earlier, new Set(["https://a/3"]), found.slice(1), false), found.slice(1), "a full run's findings are the whole file, as before");
});

test("an inbox file reads back line by line, blank lines skipped", () => {
  const text = [claim("https://a/1", "A", 147), claim("https://a/2", "B", 160)].map((c) => JSON.stringify(c)).join("\n") + "\n\n";
  assert.deepEqual(parseInbox(text).map((c) => c.fighter), ["A", "B"]);
  assert.deepEqual(parseInbox(""), []);
});

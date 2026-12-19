import test, { after } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { canonicalRedirect } from "../lib/canonical-host";

/** ringsidedb.fly.dev sends its pages to ringsidedb.app; nothing else is redirected (lib/canonical-host.ts). */
const SITE = "https://ringsidedb.app";

test("a page at APP.fly.dev goes to the same path and query on the site's own address", () => {
  assert.equal(canonicalRedirect(SITE, "ringsidedb.fly.dev", "/"), "https://ringsidedb.app/");
  assert.equal(canonicalRedirect(SITE, "ringsidedb.fly.dev", "/ar/boxers/x?tab=record"), "https://ringsidedb.app/ar/boxers/x?tab=record");
  assert.equal(canonicalRedirect(SITE, "RingsideDB.fly.dev:443", "/rankings"), "https://ringsidedb.app/rankings", "case and a port do not matter");
  assert.equal(canonicalRedirect("https://ringsidedb.app/", "ringsidedb.fly.dev", "/x"), "https://ringsidedb.app/x", "a trailing slash on SITE_URL does not double up");
});

test("nothing else is redirected: the real address, localhost, other hosts, no SITE_URL, SITE_URL still on fly.dev, a bad SITE_URL", () => {
  for (const host of ["ringsidedb.app", "www.ringsidedb.app", "localhost:3000", "127.0.0.1:3000", "example.com", "fly.dev.example.com", "", null, undefined]) assert.equal(canonicalRedirect(SITE, host, "/"), null, String(host));
  assert.equal(canonicalRedirect(undefined, "ringsidedb.fly.dev", "/"), null);
  assert.equal(canonicalRedirect("", "ringsidedb.fly.dev", "/"), null);
  assert.equal(canonicalRedirect("https://ringsidedb.fly.dev", "ringsidedb.fly.dev", "/"), null, "before a domain is set");
  assert.equal(canonicalRedirect("not a url", "ringsidedb.fly.dev", "/"), null);
  assert.equal(canonicalRedirect("javascript:alert(1)", "ringsidedb.fly.dev", "/"), null);
  assert.equal(canonicalRedirect(SITE, "ringsidedb.fly.dev", "//evil.example/x"), "https://ringsidedb.app//evil.example/x", "the path stays on our origin");
});

test("the proxy: a fly.dev page is a permanent redirect to the same page on ringsidedb.app; the real address and localhost are served as before", async () => {
  const saved = process.env.SITE_URL;
  process.env.SITE_URL = SITE;
  after(() => { if (saved === undefined) delete process.env.SITE_URL; else process.env.SITE_URL = saved; });
  const { proxy } = await import("../proxy");
  const run = (url: string, headers: Record<string, string> = {}) => proxy(new NextRequest(url, { headers }));
  const r = run("https://ringsidedb.fly.dev/ar/rankings?sex=female", { host: "ringsidedb.fly.dev", "x-forwarded-proto": "https" });
  assert.equal(r.status, 308);
  assert.equal(r.headers.get("location"), "https://ringsidedb.app/ar/rankings?sex=female");
  assert.ok(r.headers.get("strict-transport-security"));
  for (const [url, host] of [["https://ringsidedb.app/rankings", "ringsidedb.app"], ["http://localhost:3000/rankings", "localhost:3000"]]) {
    const ok = run(url, { host, "x-forwarded-proto": "https" });
    assert.notEqual(ok.status, 308, host);
    assert.equal(ok.headers.get("location"), null, host);
  }
});

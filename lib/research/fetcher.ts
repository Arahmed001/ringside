import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { decodeFractions, htmlToText, hostOf } from "./text";

/** Sites we never fetch automatically: their terms forbid it. (BoxRec says so in its terms; its data is licensed to partners only.) */
export const NEVER_FETCH = ["boxrec.com"];

export type FetchOutcome =
  | { ok: true; url: string; text: string; fromCache: boolean; status: number; /** the page itself (HTML or XML), only when asked for with `{ raw: true }` */ raw?: string; /** robots.txt disallows this path, and the owner's override list let it through anyway */ robotsOverridden?: boolean }
  | { ok: false; url: string; reason: "blocked-host" | "robots" | "blocked" | "http" | "network" | "unsupported" | "bad-url"; detail: string };

export interface FetcherOptions {
  /** An email address or URL where a site owner can reach whoever runs the bot. Required: it goes in the User-Agent. */
  contact: string;
  /** Minimum gap between two requests to the same host. */
  delayMs?: number;
  cacheDir?: string;
  cacheTtlMs?: number;
  extraBlocked?: string[];
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  maxBytes?: number;
  /**
   * For addresses someone else typed in (not a researcher's own list): follow redirects only within the same site, at most 3, each hop checked,
   * and ask `hostCheck` about the host (and every hop) before touching it. Returns a reason to refuse, or null.
   */
  strictRedirects?: boolean;
  hostCheck?: (host: string) => Promise<string | null>;
  /**
   * Sites whose robots.txt is not obeyed for paths it disallows, because the owner decided so for that site (data/research/robots-overrides.json).
   * Everything else still holds there: the honest User-Agent, the gap between requests and any Crawl-delay, and a refusal (403, 429, a challenge page)
   * still ends it. Never applies to the never-fetch list.
   */
  robotsOverride?: string[];
  /** Keep the gap between requests to a site across every process that uses the same cache directory (default: on when there is a cache and the real fetch). */
  sharedGap?: boolean;
  /** Called once per site, the first time an override lets a disallowed path through (for the run's log). */
  onOverride?: (host: string, url: string) => void;
}

/** Asking for the page itself as well as its text: XML is then accepted too (sitemaps). */
export interface GetOptions {
  raw?: boolean;
  /** How old a cached copy may be for this request (default: the fetcher's cacheTtlMs, 14 days). A listing of new posts asks for a few hours, so the next run sees what was published since. */
  maxAgeMs?: number;
}

interface Robots { allow: string[]; disallow: string[]; crawlDelay?: number }
/** How much of a robots.txt is believed: at most this many rules per group, none longer than this, and a Crawl-delay never longer than this many seconds (a request must not hang on a number someone typed). */
export const MAX_RULES = 200, MAX_RULE_LENGTH = 200, MAX_CRAWL_DELAY_S = 10;
/** The largest robots.txt that is read (bytes). */
const MAX_ROBOTS_BYTES = 500_000;

/** The rules for our bot in a robots.txt: its own group if present, else `*`. Longest matching rule wins; Allow beats Disallow on a tie. */
export function parseRobots(txt: string, agent = "ringsideresearch"): Robots {
  const groups: { agents: string[]; allow: string[]; disallow: string[]; delay?: number }[] = [];
  let cur: (typeof groups)[number] | null = null, lastWasAgent = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === "user-agent") { if (!cur || !lastWasAgent) { cur = { agents: [], allow: [], disallow: [] }; groups.push(cur); } cur.agents.push(v.toLowerCase()); lastWasAgent = true; continue; }
    lastWasAgent = false;
    if (!cur) continue;
    // a robots.txt is written by whoever owns the site (here, sometimes whoever typed the address): bound what is kept of it
    if (k === "allow" && v) { if (cur.allow.length < MAX_RULES && v.length <= MAX_RULE_LENGTH) cur.allow.push(v); }
    else if (k === "disallow" && v) { if (cur.disallow.length < MAX_RULES && v.length <= MAX_RULE_LENGTH) cur.disallow.push(v); }
    else if (k === "crawl-delay") { const n = Number(v); cur.delay = Number.isFinite(n) && n > 0 ? Math.min(n, MAX_CRAWL_DELAY_S) : undefined; }
  }
  const g = groups.find((x) => x.agents.some((a) => agent.includes(a) && a !== "*")) ?? groups.find((x) => x.agents.includes("*"));
  return { allow: g?.allow ?? [], disallow: g?.disallow ?? [], crawlDelay: g?.delay };
}

/**
 * Whether a robots.txt rule matches the start of a path: `*` matches any run of characters, a trailing `$` anchors the end. Done by scanning for the pieces
 * between the stars, never with a regular expression built from the rule: a rule such as `/*a*a*a*a*a*c` is a pattern that backtracks without limit on a long
 * path, and the rule is written by whoever owns the site.
 */
export function ruleMatches(rule: string, text: string): boolean {
  const anchored = rule.endsWith("$");
  const parts = (anchored ? rule.slice(0, -1) : rule).split("*");
  if (!text.startsWith(parts[0])) return false;
  let pos = parts[0].length;
  if (parts.length === 1) return !anchored || text.length === pos;
  for (let i = 1; i < parts.length - 1; i++) {
    const at = text.indexOf(parts[i], pos);
    if (at < 0) return false;
    pos = at + parts[i].length;
  }
  const last = parts[parts.length - 1];
  if (!anchored) return text.indexOf(last, pos) >= 0;
  return text.length - pos >= last.length && text.endsWith(last);
}

export function robotsAllows(r: Robots, pathAndQuery: string): boolean {
  const rule = (p: string) => (ruleMatches(p, pathAndQuery) ? p.length : -1);
  const a = Math.max(-1, ...r.allow.map(rule)), d = Math.max(-1, ...r.disallow.map(rule));
  return d < 0 || a >= d;
}

/** Round 231: the bytes of a response, up to `maxBytes`, for a PDF. */
export async function readCappedBytes(res: Response, maxBytes: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(await res.arrayBuffer()).slice(0, maxBytes);
  const reader = res.body.getReader(), parts: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); bytes += value.byteLength;
    if (bytes >= maxBytes) { await reader.cancel().catch(() => {}); break; }
  }
  const out = new Uint8Array(Math.min(bytes, maxBytes));
  let at = 0;
  for (const p of parts) { const n = Math.min(p.byteLength, out.length - at); out.set(p.subarray(0, n), at); at += n; if (at >= out.length) break; }
  return out;
}

/** Round 231: the text of a PDF, a line to each line of type as the PDF lays it out (unpdf), or null when the bytes are not a PDF or it has no text
 * (a scanned picture). Pages are joined with a line break. */
export async function pdfText(bytes: Uint8Array): Promise<string | null> {
  if (bytes.length < 5 || String.fromCharCode(...bytes.subarray(0, 5)) !== "%PDF-") return null;
  try {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const { text } = await extractText(await getDocumentProxy(bytes), { mergePages: true });
    return text.trim() ? text : null;
  } catch { return null; }
}

/** Reads a response body up to `maxBytes` and then stops (and cancels the rest), instead of buffering whatever a server cares to send. */
export async function readCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return (await res.text()).slice(0, maxBytes);
  const reader = res.body.getReader(), dec = new TextDecoder("utf-8", { fatal: false });
  let out = "", bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    out += dec.decode(value, { stream: true });
    if (bytes >= maxBytes) { await reader.cancel().catch(() => {}); break; }
  }
  return out.slice(0, maxBytes);
}

/** A name that is, or is under, a name that only ever means this machine or this network. A trailing dot is the same host ("localhost." is "localhost"), and every name under `.localhost` is loopback (RFC 6761). The visitor-facing path also resolves the name and checks the address; this is the first filter, and the only one for the command-line tool. */
const privateHost = (raw: string) => { const h = raw.toLowerCase().replace(/\.+$/, ""); return /^(localhost|.*\.localhost|.*\.local|.*\.internal)$/.test(h) || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1\]?$)/.test(h); };

/**
 * A polite fetcher: identifies itself, obeys robots.txt and Crawl-delay, waits between requests to a host, caches what it reads,
 * never touches the never-fetch list, never follows a block (a 403, 429 or a challenge page is the end: no retry, no workaround).
 * It reads HTML and plain text only, and returns text for the checker; page text is cached locally and never republished.
 */
export class PoliteFetcher {
  private robots = new Map<string, Robots>();
  private last = new Map<string, number>();
  /** Sites that refused us this run: nothing more is asked of them until the next run. */
  private refused = new Map<string, string>();
  private overrideLogged = new Set<string>();
  private o: Required<Omit<FetcherOptions, "cacheDir" | "fetchImpl" | "hostCheck" | "onOverride" | "sharedGap">> & Pick<FetcherOptions, "cacheDir" | "fetchImpl" | "hostCheck" | "onOverride" | "sharedGap">;
  constructor(opts: FetcherOptions) {
    if (!opts.contact || !/@|^https?:\/\//.test(opts.contact)) throw new Error("PoliteFetcher needs a contact (an email address or URL) for its User-Agent; set RESEARCH_CONTACT.");
    this.o = { delayMs: 3000, cacheTtlMs: 14 * 86400_000, extraBlocked: [], sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now(), maxBytes: 2_000_000, strictRedirects: false, robotsOverride: [], ...opts };
  }
  get userAgent() { return `RingsideResearch/0.1 (+${this.o.contact})`; }

  private cachePath(url: string, raw = false) { return this.o.cacheDir ? path.join(this.o.cacheDir, crypto.createHash("sha1").update(raw ? `raw\0${url}` : url).digest("hex") + ".json") : null; }

  /** Whether the owner's override list names this site (the site itself or a parent of it). */
  overridden(host: string) { return this.o.robotsOverride.some((b) => host === b || host.endsWith("." + b)); }

  private async wait(host: string, extra = 0) {
    const gap = Math.max(this.o.delayMs, extra);
    if (!this.o.cacheDir || !(this.o.sharedGap ?? !this.o.fetchImpl)) {
      const since = this.o.now() - (this.last.get(host) ?? 0);
      if (since < gap) await this.o.sleep(gap - since);
      this.last.set(host, this.o.now());
      return;
    }
    // shared with every other process using the same cache: several scrapers at once still ask a site once per gap between them all
    const dir = path.join(this.o.cacheDir, "hosts");
    fs.mkdirSync(dir, { recursive: true });
    const lock = path.join(dir, `${host}.lock`), stamp = path.join(dir, `${host}.last`);
    for (;;) {
      try { fs.closeSync(fs.openSync(lock, "wx")); break; } catch {
        // the lock file's age is real time (file times), whatever clock the fetcher was given
        try { if (Date.now() - fs.statSync(lock).mtimeMs > 60_000) fs.rmSync(lock, { force: true }); } catch { /* gone meanwhile */ }
        await this.o.sleep(250);
      }
    }
    try {
      const last = Math.max(this.last.get(host) ?? 0, Number(fs.existsSync(stamp) ? fs.readFileSync(stamp, "utf8") : 0) || 0);
      const since = this.o.now() - last;
      if (since < gap) await this.o.sleep(gap - since);
      const at = this.o.now();
      this.last.set(host, at);
      fs.writeFileSync(stamp, String(at));
    } finally { fs.rmSync(lock, { force: true }); }
  }

  async get(rawUrl: string, gopts: GetOptions = {}): Promise<FetchOutcome> {
    let u: URL;
    try { u = new URL(rawUrl); } catch { return { ok: false, url: rawUrl, reason: "bad-url", detail: "not a URL" }; }
    if (!/^https?:$/.test(u.protocol) || privateHost(u.hostname)) return { ok: false, url: rawUrl, reason: "bad-url", detail: "only public http(s) pages" };
    const host = hostOf(rawUrl);
    if ([...NEVER_FETCH, ...this.o.extraBlocked].some((b) => host === b || host.endsWith("." + b))) return { ok: false, url: rawUrl, reason: "blocked-host", detail: `${host} is on the never-fetch list (its terms forbid automated access)` };

    const cp = this.cachePath(rawUrl), rp = gopts.raw ? this.cachePath(rawUrl, true) : null;
    const cached = rp ?? cp;
    if (cached && fs.existsSync(cached)) {
      const c = JSON.parse(fs.readFileSync(cached, "utf8")) as { at: number; status: number; text: string; raw?: string };
      if (this.o.now() - c.at < (gopts.maxAgeMs ?? this.o.cacheTtlMs)) return { ok: true, url: rawUrl, text: decodeFractions(c.text), fromCache: true, status: c.status, ...(gopts.raw ? { raw: c.raw ?? "" } : {}) };
    }
    const no = this.refused.get(host);
    if (no) return { ok: false, url: rawUrl, reason: "blocked", detail: `${host} refused an earlier request this run (${no}); not asked again` };
    if (this.o.hostCheck) { const why = await this.o.hostCheck(u.hostname); if (why) return { ok: false, url: rawUrl, reason: "bad-url", detail: why }; }
    const f = this.o.fetchImpl ?? fetch;
    const headers = { "user-agent": this.userAgent, accept: "text/html,text/plain;q=0.9" };

    let rules = this.robots.get(u.origin);
    if (!rules) {
      await this.wait(host);
      try {
        // robots.txt is fetched with the same care as the page: a redirect is followed only within the same site, at most 3, each hop checked, and anything else is read as "stay away"
        let at = `${u.origin}/robots.txt`, r: Response | null = null;
        for (let hop = 0; ; hop++) {
          r = await f(at, { headers, redirect: "manual", signal: AbortSignal.timeout(15000) });
          const loc = r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
          if (!loc) break;
          let next: URL | null = null;
          try { next = new URL(loc, at); } catch { /* not a URL */ }
          const why = !next || hop >= 3 || !/^https?:$/.test(next.protocol) || hostOf(next.href) !== host || privateHost(next.hostname) ? "refused" : this.o.hostCheck ? await this.o.hostCheck(next.hostname) : null;
          if (why) { r = null; break; }
          at = next!.href;
        }
        if (!r) rules = { allow: [], disallow: ["/"] };
        else {
          rules = r.ok ? parseRobots(await readCapped(r, MAX_ROBOTS_BYTES)) : { allow: [], disallow: [] }; // no robots.txt (404) means no restrictions; 401/403 means stay away
          if (r.status === 401 || r.status === 403) rules = { allow: [], disallow: ["/"] };
        }
      } catch { rules = { allow: [], disallow: [] }; }
      this.robots.set(u.origin, rules);
    }
    let robotsOverridden = false;
    if (!robotsAllows(rules, u.pathname + u.search)) {
      if (!this.overridden(host)) return { ok: false, url: rawUrl, reason: "robots", detail: `robots.txt on ${u.host} disallows this path` };
      robotsOverridden = true;
      if (!this.overrideLogged.has(host)) { this.overrideLogged.add(host); this.o.onOverride?.(host, rawUrl); }
    }

    await this.wait(host, (rules.crawlDelay ?? 0) * 1000);
    let res: Response;
    try {
      if (!this.o.strictRedirects) res = await f(rawUrl, { headers, redirect: "follow", signal: AbortSignal.timeout(20000) });
      else {
        let at = rawUrl;
        for (let hop = 0; ; hop++) {
          res = await f(at, { headers, redirect: "manual", signal: AbortSignal.timeout(20000) });
          const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
          if (!loc) break;
          let next: URL;
          try { next = new URL(loc, at); } catch { return { ok: false, url: rawUrl, reason: "bad-url", detail: "a redirect to something that is not a URL" }; }
          if (hop >= 3 || !/^https?:$/.test(next.protocol) || hostOf(next.href) !== host || privateHost(next.hostname)) return { ok: false, url: rawUrl, reason: "blocked", detail: "the page redirects somewhere other than the same site (not followed)" };
          if (this.o.hostCheck) { const why = await this.o.hostCheck(next.hostname); if (why) return { ok: false, url: rawUrl, reason: "bad-url", detail: why }; }
          at = next.href;
        }
      }
    } catch (e) { return { ok: false, url: rawUrl, reason: "network", detail: (e as Error).message }; }
    if ([401, 403, 429, 451].includes(res.status)) { this.refused.set(host, `HTTP ${res.status}`); return { ok: false, url: rawUrl, reason: "blocked", detail: `HTTP ${res.status}: the site refused automated access (not retried, not worked around)` }; }
    if (!res.ok) return { ok: false, url: rawUrl, reason: "http", detail: `HTTP ${res.status}` };
    const type = res.headers.get("content-type") ?? "";
    const xml = /(text|application)\/xml|\+xml/.test(type) && !/xhtml/.test(type);
    // a site's own list of its posts (WordPress's /wp-json/wp/v2/posts) is JSON: read raw, like a sitemap, never as a page
    const json = /application\/json/.test(type), listing = xml || json;
    // round 231: a PDF is read for its text (Golden Boy's bout sheets, served by Dropbox as application/binary): only one that really is a PDF
    const maybePdf = /application\/pdf/.test(type) || (/application\/(binary|octet-stream)/.test(type) && /\.pdf(?:$|[?#])/i.test(new URL(res.url || rawUrl).pathname + new URL(rawUrl).pathname));
    if (maybePdf) {
      const bytes = await readCappedBytes(res, this.o.maxBytes);
      const text = await pdfText(bytes);
      if (text === null) return { ok: false, url: rawUrl, reason: "unsupported", detail: "not a PDF with text (a picture, or not a PDF at all)" };
      if (cp) { fs.mkdirSync(path.dirname(cp), { recursive: true }); fs.writeFileSync(cp, JSON.stringify({ url: rawUrl, at: this.o.now(), status: res.status, text })); }
      if (rp) { fs.mkdirSync(path.dirname(rp), { recursive: true }); fs.writeFileSync(rp, JSON.stringify({ url: rawUrl, at: this.o.now(), status: res.status, text, raw: "" })); }
      return { ok: true, url: rawUrl, text, fromCache: false, status: res.status, ...(gopts.raw ? { raw: "" } : {}), ...(robotsOverridden ? { robotsOverridden } : {}) };
    }
    if (!/text\/(html|plain)|application\/xhtml/.test(type) && !(gopts.raw && listing)) return { ok: false, url: rawUrl, reason: "unsupported", detail: `content type ${type || "unknown"} (HTML, text and PDF only)` };
    const raw = await readCapped(res, this.o.maxBytes);
    if (/captcha|cf-chl|attention required|access denied|are you a robot/i.test(raw.slice(0, 4000)) && raw.length < 20000) { this.refused.set(host, "a bot challenge"); return { ok: false, url: rawUrl, reason: "blocked", detail: "the page is a bot challenge (not retried, not worked around)" }; }
    const text = /html/.test(type) ? htmlToText(raw) : raw;
    const save = (p: string, body: object) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify({ url: rawUrl, at: this.o.now(), status: res.status, text, ...body })); };
    // the text copy is what the checker reads later, so a scraper's visit fills it too and the page is not asked for twice
    if (cp && !listing) save(cp, {});
    if (rp) save(rp, { raw });
    return { ok: true, url: rawUrl, text, fromCache: false, status: res.status, ...(gopts.raw ? { raw } : {}), ...(robotsOverridden ? { robotsOverridden } : {}) };
  }
}

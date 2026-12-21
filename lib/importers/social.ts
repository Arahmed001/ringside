import type { DatabaseSync } from "node:sqlite";
import { sparql, type Binding } from "./wikidata";

/**
 * Round 234: a fighter's own social media accounts, as Wikidata records them for a fighter already linked to it. Only the account's name is kept;
 * the site builds the address itself from a fixed pattern, so a value that is not a well-formed handle for that network is never shown (it could
 * otherwise carry a path or a script into a link). Nothing is fetched from the networks: their profiles are behind sign-in walls and robots.txt
 * refusals, and their pictures belong to the fighters and photographers. The link takes the visitor there.
 *
 * Wikidata's "truthy" value (wdt:) is used: the preferred statement when one is marked, otherwise every normal one; a deprecated account is never
 * returned. Where a fighter has more than one for a network, the first in Wikidata's order is kept.
 */
export type Network = "instagram" | "x" | "tiktok" | "youtube" | "facebook";
export const NETWORKS: { id: Network; prop: string; ok: RegExp; url: (h: string) => string; label: string }[] = [
  { id: "instagram", prop: "P2003", ok: /^[A-Za-z0-9._]{1,30}$/, url: (h) => `https://www.instagram.com/${h}/`, label: "Instagram" },
  { id: "x", prop: "P2002", ok: /^[A-Za-z0-9_]{1,15}$/, url: (h) => `https://x.com/${h}`, label: "X" },
  { id: "tiktok", prop: "P7085", ok: /^[A-Za-z0-9._]{2,24}$/, url: (h) => `https://www.tiktok.com/@${h}`, label: "TikTok" },
  { id: "youtube", prop: "P2397", ok: /^UC[A-Za-z0-9_-]{22}$/, url: (h) => `https://www.youtube.com/channel/${h}`, label: "YouTube" },
  { id: "facebook", prop: "P2013", ok: /^[A-Za-z0-9.]{5,50}$/, url: (h) => `https://www.facebook.com/${h}`, label: "Facebook" },
];
const BY_ID = new Map(NETWORKS.map((n) => [n.id, n]));

export interface SocialLink { network: Network; handle: string; url: string; label: string }

/** The link for a stored handle, or null when the network is unknown or the handle is not well formed for it. */
export function socialLink(network: string, handle: string): SocialLink | null {
  const n = BY_ID.get(network as Network);
  if (!n || !n.ok.test(handle)) return null;
  return { network: n.id, handle, url: n.url(handle), label: n.label };
}

export const RECHECK_DAYS = 30;
const BATCH = 150;

/** The handles of a batch of Wikidata items, read from one query's rows (exported for tests). */
export function handlesFromRows(rows: Binding[]): Map<string, Map<Network, string>> {
  const out = new Map<string, Map<Network, string>>();
  for (const r of rows) {
    const qid = r.b?.value.split("/").pop();
    const prop = r.p?.value.split("/").pop();
    const v = r.v?.value.trim();
    const n = NETWORKS.find((x) => x.prop === prop);
    if (!qid || !n || !v) continue;
    const handle = n.id === "youtube" ? v : v.replace(/^@/, "");
    if (!n.ok.test(handle)) continue;
    const m = out.get(qid) ?? out.set(qid, new Map()).get(qid)!;
    if (!m.has(n.id)) m.set(n.id, handle);
  }
  return out;
}

function query(qids: string[]): string {
  const props = NETWORKS.map((n) => `wdt:${n.prop}`).join(" ");
  return `SELECT ?b ?p ?v WHERE { VALUES ?b { ${qids.map((q) => `wd:${q}`).join(" ")} } VALUES ?p { ${props} } ?b ?p ?v }`;
}

export interface SocialSummary { checked: number; withLinks: number; links: number }

/**
 * Looks up the accounts of linked fighters not checked in the last 30 days (most-rated first), and replaces what is stored for each one checked.
 * `fetchRows` is the query function (tests pass their own).
 */
export async function importSocial(db: DatabaseSync, opts: { limit?: number; now?: Date; fetchRows?: (q: string) => Promise<Binding[]>; log?: (m: string) => void } = {}): Promise<SocialSummary> {
  const { limit = Infinity, now = new Date(), fetchRows = sparql, log = () => {} } = opts;
  const cutoff = new Date(now.getTime() - RECHECK_DAYS * 86400000).toISOString();
  const todo = db.prepare(`SELECT b.id, b.wikidata_id q FROM boxers b LEFT JOIN social_checks c ON c.boxer_id = b.id
    WHERE b.wikidata_id IS NOT NULL AND b.wikidata_id <> '' AND (c.boxer_id IS NULL OR c.checked_at < ?) ORDER BY b.rating DESC LIMIT ?`)
    .all(cutoff, Number.isFinite(limit) ? limit : -1) as { id: number; q: string }[];
  const clear = db.prepare("DELETE FROM boxer_social WHERE boxer_id = ?");
  const add = db.prepare("INSERT OR REPLACE INTO boxer_social (boxer_id, network, handle, wikidata_id) VALUES (?,?,?,?)");
  const mark = db.prepare("INSERT OR REPLACE INTO social_checks (boxer_id, wikidata_id, checked_at) VALUES (?,?,?)");
  const s: SocialSummary = { checked: 0, withLinks: 0, links: 0 };
  const answers: { r: { id: number; q: string }; m: Map<Network, string> | undefined }[] = [];
  for (let i = 0; i < todo.length; i += BATCH) {
    const part = todo.slice(i, i + BATCH).filter((r) => /^Q\d+$/.test(r.q));
    if (!part.length) continue;
    const got = handlesFromRows(await fetchRows(query(part.map((r) => r.q))));
    for (const r of part) answers.push({ r, m: got.get(r.q) });
    log(`${answers.length}/${todo.length} asked`);
  }
  // round 235: written in one transaction at the end, not one per query: every commit makes the running site rebuild its world (lib/world.ts MAX_WAIT_MS)
  const at = now.toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const { r, m } of answers) {
      clear.run(r.id);
      if (m?.size) { s.withLinks++; for (const [net, h] of m) { add.run(r.id, net, h, r.q); s.links++; } }
      mark.run(r.id, r.q, at);
      s.checked++;
    }
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  log(`${s.checked}/${todo.length} checked, ${s.withLinks} with accounts (${s.links} links)`);
  return s;
}

/**
 * Round 234: what can be shown from a fighter's own accounts without fetching the networks: the platform's own embed, opened only when the visitor presses
 * the button (components/SocialPosts.tsx). YouTube's player plays the channel's uploads list (the "UU" twin of a "UC" channel id); Facebook's Page plugin
 * shows a page's timeline. Both hosts are already the only frames the site may hold (lib/social/post.ts EMBED_HOSTS). X and Instagram have no embed for
 * a whole account that a visitor who is not signed in can see dependably (Instagram's needs a Meta app token), so they stay links.
 */
export interface AccountEmbed { network: "youtube" | "facebook"; label: string; handle: string; url: string; embed: string }
export function accountEmbeds(links: SocialLink[]): AccountEmbed[] {
  const out: AccountEmbed[] = [];
  for (const l of links) {
    if (l.network === "youtube") out.push({ network: "youtube", label: l.label, handle: l.handle, url: l.url, embed: `https://www.youtube-nocookie.com/embed/videoseries?list=UU${l.handle.slice(2)}&rel=0` });
    if (l.network === "facebook") out.push({ network: "facebook", label: l.label, handle: l.handle, url: l.url, embed: `https://www.facebook.com/plugins/page.php?href=${encodeURIComponent(l.url)}&tabs=timeline&width=500&height=480&small_header=true` });
  }
  return out;
}

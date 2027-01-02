import type { DatabaseSync } from "node:sqlite";
import { DIVISIONS, titleDivision } from "./divisions";
import { bodyCode } from "./bodies";
import { boxerIdOf } from "./boxer-id";
import { WIKI_BOUT_PREFIX } from "./wiki-bouts";
import { rowNameKey } from "./names/roma";

/**
 * Round 334: the world titles a fight from a Wikipedia record was for, read from the row's own note ("Retained WBC and The Ring heavyweight titles").
 * The note is kept with every approved fight (the proposal's `quote`), so the titles need no list of fights and no new fetch.
 * When a note is not plain, nothing is read from that part: a title left out is a gap, a title made up is a wrong champion.
 */
const JUNIOR: Record<string, string> = { "Light Flyweight": "Junior Flyweight", "Super Flyweight": "Junior Bantamweight", "Super Bantamweight": "Junior Featherweight", "Super Featherweight": "Junior Lightweight", "Super Lightweight": "Junior Welterweight", "Super Welterweight": "Junior Middleweight" };
/** A title as the supplier writes it: the WBA and WBC say "super", the others "junior". */
export function titleName(body: string, kind: "" | "Super" | "Interim", division: string): string {
  if (body === "The Ring") return `The Ring ${division === "Minimumweight" ? "Strawweight" : JUNIOR[division] ?? division} Champion`;
  return `${body}${kind ? ` ${kind}` : ""} World ${body === "WBA" || body === "WBC" ? division : JUNIOR[division] ?? division} Champion`;
}

const esc = (s: string) => s.replace(/[()]/g, "\\$&");
const TERMS = [...DIVISIONS.flatMap((d) => [d.name, ...d.aliases]).filter((x) => /weight$/i.test(x)), "bridgerweight", "light minimumweight", "junior mini flyweight", "junior mini-flyweight"].sort((a, b) => b.length - a.length);
const DIVISION = new RegExp(`(?<![\\p{L}])(${TERMS.map(esc).join("|")})(?![\\p{L}])`, "iu");
const BODY = /\b(WBA|WBC|IBF|WBO|The Ring)\b/g;
/** What makes a belt a regional or lesser one: after its body ("WBO Inter-Continental", "WBC-ABCO", "WBA (Gold)"). */
const LESSER = /^[\s/–-]*\(?\s*(?:interim\s+|vacant\s+|world\s+)?(?:international|inter[\s-]?continental|continental|silver|gold|youth|junior world|diamond|franchise|emeritus|eternal|honorary|asia|asian|asia[\s-]pacific|oriental|africa|african|latin|latino|latin[\s-]?america|europe|european|global|abco?|ebu|opbf|epbc|usba|nabf|naba|nabo|paba|fecarbox|fecombox|cisbb|cis|fed\w+|americas?|north america|south america|central america|australasian?|oceania|eurasian?|baltic|balkan|mediterranean|francophone|mundo|caribbean|caricom|pan|usnbc|u\.?s\.?a?\b|united states|east|west|south|north|china|chinese|japan|indian|german|british|english|scottish|nordic|scandinavian|iberian|ibero|hispanic|islander|muay|grand prix|tournament|cup|eliminator|bridge|supercup|super cup|legends|all[\s-]?africa|inter[\s-]?american|interamerican|regional|national|penta|sub|world boxing council)\b/i;
const KIND = /^\s*\((super|unified|undisputed|regular|interim)\)/i;
/**
 * Round 338: all that may stand between a body and its division, or the "and" or comma that starts the next belt, when the belt is a world title. Any other word makes it a belt
 * of its own, whether we know it or not ("WBC FECONSUR", "WBC-CABOFE", "WBC Middle East Silver"): LESSER alone let those through as world titles.
 */
const PLAIN = /^(?:[\s/()–'"-]|\b(?:vacant|inaugural|new|first|world|interim|super|unified|undisputed|regular|full|primary|title|titles|championships?|belts?|at|in|a|of|for|his|her|men's|women's|male|female|WBA|WBC|IBF|WBO|IBO|IBA|WBF|NYSAC|NBA|The Ring|magazine)\b)*$/i;
const ownWords = (after: string) => { const d = DIVISION.exec(after), stop = after.search(/[,;&]|\b(?:and?|or|plus|as well as)\b/i); return after.slice(0, Math.min(d ? d.index : 0, stop < 0 ? Infinity : stop)); };
/** Words that say who could win it, or that it was taken back: the site would name the wrong champion. */
const UNCLEAR = /eliminator|not at stake|at stake only|only at stake|missed weight|missed the weight|overweight|came in over|failed to make|stripped|later (?:ruled|changed|overturned|reinstated|vacated|returned)|reinstated|overturned|refused|withdrew recognition|not recogni[sz]ed|unsanctioned/i;

export interface NotedTitle { body: string; kind: "" | "Super" | "Interim"; division: string }
/** The world titles a note names, or "unclear" when its words say the title did not simply go to the winner. */
export function titlesInNote(raw: string): NotedTitle[] | "unclear" {
  const note = raw.replace(/<ref[^>]*\/>|<ref[\s\S]*?<\/ref>/gi, "").replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1").replace(/<br\s*\/?>/gi, "; ").replace(/'{2,}/g, "").replace(/&nbsp;/g, " ").replace(/[‐‑–—]/g, "-").replace(/\b(super|junior|light|mini)-(?=\p{L})/giu, "$1 ") // "super-middleweight" is not a middleweight title
    .replace(/World Boxing Organi[sz]ation/gi, "WBO").replace(/World Boxing Council/gi, "WBC").replace(/World Boxing Association/gi, "WBA").replace(/International Boxing Federation/gi, "IBF").replace(/\bthe Ring\b/g, "The Ring").replace(/\s+/g, " ").trim();
  if (!/\b(?:WBA|WBC|IBF|WBO|The Ring)\b/.test(note)) return [];
  if (UNCLEAR.test(note)) return "unclear";
  const out: NotedTitle[] = [];
  for (const clause of note.split(/;|\. |(?<=titles?),? (?=(?:won|retained|lost|for)\b)/i)) {
    const m = [...clause.matchAll(BODY)].map((x) => ({ body: x[1], from: x.index, after: clause.slice(x.index + x[1].length) }));
    const lesser = m.map((x) => LESSER.test(x.after));
    m.forEach((x, i) => {
      if (lesser[i]) return;
      // "Asian WBC", "NABF-WBC"; "WBC super featherweight International title"
      if (/\b(?:asian?|european|african|latin|oriental|international|nab[afo]|usba|opbf|ebu|silver|youth|regional)[\s-]*$/i.test(clause.slice(0, x.from))) return;
      if (/weight\s+(?:\w+\s+)?(?:international|inter[\s-]?continental|continental|silver|gold|youth|diamond|asian?|latino?|oriental|franchise)\b/i.test(m[i + 1] ? clause.slice(x.from, m[i + 1].from) : x.after)) return;
      const k = KIND.exec(x.after)?.[1].toLowerCase(), interim = k === "interim" || /^\s*(?:world\s+)?interim\b/i.test(x.after) || /\binterim\s*$/i.test(clause.slice(0, x.from))
        || (m.length === 1 && /\binterim\b/i.test(clause)); // "WBO junior middleweight interim title"
      // "WBA and WBO International": the word may belong to both; taken as one that does, unless this belt has its own word ("WBA interim and WBC Silver")
      const upTo = m[i + 1] ? clause.slice(x.from + x.body.length, m[i + 1].from) : "";
      if (!k && !interim) for (let j = i + 1, gap = upTo; j < m.length && /^[\s,&/]*(?:\b(?:and|vacant|the|inaugural|IBO|IBA|IBC|WBF|lineal|\([a-z]+\))\b[\s,&/]*)*$/i.test(gap); gap = m[j + 1] ? clause.slice(m[j].from + m[j].body.length, m[j + 1].from) : "x", j++) if (lesser[j]) return;
      if (/^\s*,?\s*(?:and\s+)?(?:vacant\s+)?(?:NABA|NABF|NABO|USBA|PABA)\b/i.test(x.after)) return;
      const d = DIVISION.exec(x.after)?.[1] ?? null;
      if (!PLAIN.test(ownWords(x.after))) return; // round 338: "WBC FECONSUR middleweight title", "WBC-CABOFE", "WBC Middle East Silver light heavyweight title"
      const kind = interim && x.body !== "The Ring" ? "Interim" : x.body === "WBA" && k && /^(?:super|unified|undisputed)$/.test(k) ? "Super" : "";
      const division = d ? (/^bridger/i.test(d) ? "bridgerweight" : titleDivision(d.replace("-", " "))) : null;
      if (division && division !== "bridgerweight") out.push({ body: x.body, kind, division });
    });
  }
  return out;
}

/** The titles at stake, as the site stores them, from a row's quote (the note is its last cell). */
export function titlesOfQuote(quote: unknown): string[] | "unclear" {
  if (typeof quote !== "string") return [];
  const noted = titlesInNote(quote.split(" | ").pop() ?? "");
  return noted === "unclear" ? noted : [...new Set(noted.map((n) => titleName(n.body, n.kind, n.division)))];
}

/** The body (its row id) a title belongs to; null when this database has no such body yet. */
function orgOf(db: DatabaseSync, title: string): number | null {
  const code = title.startsWith("The Ring") ? "The Ring" : title.split(" ")[0];
  return (db.prepare("SELECT id, name FROM orgs").all() as { id: number; name: string }[]).find((o) => (bodyCode(o.name) ?? o.name) === code)?.id ?? null;
}

/**
 * Round 335: the titles of a fight whose note is not plain, when Wikipedia's list of a body's champions starts the winner's reign on that day (Lucas Browne, 2016-03-05, though he
 * was stripped later). The title is the list's own: nothing is read from the note.
 */
function titlesByList(db: DatabaseSync, ext: string): string[] {
  if (!db.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'title_reigns'").get()) return [];
  const b = db.prepare("SELECT e.date d, x.id, x.name, x.sex FROM bouts b JOIN events e ON e.id = b.event_id JOIN boxers x ON x.id = b.winner_id WHERE b.external_id = ?").get(ext) as { d: string; id: number; name: string; sex: string | null } | undefined;
  if (!b) return [];
  const rows = db.prepare("SELECT org, division, category, status, name, boxer_id b FROM title_reigns WHERE length(start_date) = 10 AND ABS(julianday(start_date) - julianday(?)) <= 1 AND (instr(source, '_female_') > 0) = ? ORDER BY id").all(b.d, b.sex === "female" ? 1 : 0) as { org: string; division: string; category: string; status: string | null; name: string; b: number | null }[];
  return [...new Set(rows.filter((r) => (r.b === null ? rowNameKey(r.name) === rowNameKey(b.name) : r.b === b.id))
    .map((r) => titleName(r.org, r.org === "WBA" && /super|unified|undisputed/i.test(r.status ?? "") ? "Super" : "", r.division)))];
}

/** Writes the titles a fight's own note gives onto the fight, when it has none. True when something was written. */
export function setRecordTitles(db: DatabaseSync, ext: string, quote: unknown): boolean | "unclear" {
  let titles = titlesOfQuote(quote);
  if (!titles.length) return false;
  const b = db.prepare("SELECT title t FROM bouts WHERE external_id = ?").get(ext) as { t: string | null } | undefined;
  if (!b || b.t) return false;
  if (titles === "unclear") titles = titlesByList(db, ext);
  if (!titles.length) return "unclear";
  return db.prepare("UPDATE bouts SET title = ?, title_org_id = ?, more_titles = ? WHERE external_id = ? AND title IS NULL").run(titles[0], orgOf(db, titles[0]), titles.length > 1 ? JSON.stringify(titles.slice(1)) : null, ext).changes > 0;
}

export interface RecordTitles { set: number; unclear: string[] }
type Kept = { quote?: unknown; apply?: { eventExternalId?: string; redExternalId?: string; blueExternalId?: string; weightClass?: string; newCard?: { date?: string } } };
/**
 * Gives every fight already added from a Wikipedia record the titles its note names. Only fights written from an approved proposal, and only where there is no title.
 * When the supplier has since brought the fight (our copy is then gone), its copy gets them, with the division the note names: the supplier's has none.
 * `leave`: the fights with a `titles` correction of their own, which settles them.
 */
export function fillRecordTitles(db: DatabaseSync, acc: DatabaseSync | null, leave: ReadonlySet<string> = new Set()): RecordTitles {
  const out: RecordTitles = { set: 0, unclear: [] };
  if (!acc) return out;
  const rows = acc.prepare("SELECT label, evidence_json e FROM proposals WHERE kind = 'fight_added' AND status = 'approved' AND evidence_json LIKE '%title%' ORDER BY id").all() as { label: string; e: string }[];
  const held = db.prepare("SELECT 1 x FROM bouts WHERE external_id = ?"), cardDate = db.prepare("SELECT date d FROM events WHERE external_id = ?");
  const theirs = db.prepare(`SELECT b.external_id x FROM bouts b JOIN events e ON e.id = b.event_id WHERE ((b.red_id = ? AND b.blue_id = ?) OR (b.red_id = ? AND b.blue_id = ?))
    AND COALESCE(b.status, '') <> 'cancelled' AND b.external_id NOT LIKE 'wikipedia:%' AND ABS(julianday(e.date) - julianday(?)) <= 3`);
  for (const r of rows) {
    let ev: Kept;
    try { ev = JSON.parse(r.e) as Kept; } catch { continue; }
    const a = ev.apply;
    if (!a?.eventExternalId || !a.redExternalId || !a.blueExternalId) continue;
    let ext = `${WIKI_BOUT_PREFIX}${a.eventExternalId}:${a.redExternalId}:${a.blueExternalId}`, supplier = false;
    if (!held.get(ext)) {
      const date = a.newCard?.date ?? (cardDate.get(a.eventExternalId) as { d: string } | undefined)?.d, red = boxerIdOf(db, a.redExternalId), blue = boxerIdOf(db, a.blueExternalId);
      const copies = date && red && blue ? theirs.all(red, blue, blue, red, date) as { x: string }[] : [];
      if (copies.length !== 1) continue;
      ext = copies[0].x; supplier = true;
    }
    if (leave.has(ext)) continue;
    const s = setRecordTitles(db, ext, ev.quote);
    if (s === "unclear") out.unclear.push(`${r.label.split(" (")[0]}: ${String(ev.quote).split(" | ").pop()}`);
    else if (s) { out.set++; if (supplier && a.weightClass) db.prepare("UPDATE bouts SET weight_class = ? WHERE external_id = ?").run(a.weightClass, ext); }
  }
  return out;
}

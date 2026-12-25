"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "@/components/L";
import { ScrollRegion } from "@/components/ScrollRegion";
import { useT } from "@/components/i18n";
import { api } from "@/components/hooks/useAccount";
import { quoteFor } from "@/lib/quote";
import { venueSays } from "@/lib/site-right";
import { divisionLabel } from "@/lib/divisions";
import type { Origin, RtdFinding, RtdReport, RtdRun } from "@/lib/rtd-check";
import type { BoxFinding, MethodPart, SetAside, StopFinding, StopReport } from "@/lib/stoppage-check";
import type { DivisionFinding } from "@/lib/division-check";

/** Round 266: a row kept as the site has it (GET /api/review/site-right). */
interface KeptName { id: number; bout_id: number; question: string; says: string; label: string; added_at: string; added_by: string | null }

/** A first name taught (GET /api/review/first-names, round 263). */
interface TaughtName { id: number; surname: string; held: string; box: string; added_at: string; added_by: string | null }

const surname = (name: string) => name.trim().split(/\s+/).filter((w) => !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(w)).pop() ?? name;
const quoteOf = (f: { sentence: string; red: string; blue: string }) => quoteFor(f.sentence, [surname(f.blue), surname(f.red)]);

/** The fight's correction form, filled in with the round the article's words give and the article as the source (round 251's `?correct=1`). */
export const rtdCorrectLink = (f: RtdFinding) => {
  const q = withReason(new URLSearchParams({ correct: "1", method: "RTD", endRound: String(f.says), src: f.url, quote: quoteOf(f) }), f, "From the Retirement rounds check.");
  return `/bouts/${f.boutId}?${q.toString()}#correct`;
};

/**
 * Round 265 (the owner's option 5): the other Wikipedias that agree, for a correction's reason, so the audit shows both sources ("" when none).
 * Plain text, in English like the rest of the reason.
 */
const LANG_EN: Record<string, string> = { es: "Spanish", de: "German", fr: "French", it: "Italian", pt: "Portuguese" };
export const alsoReason = (f: { others?: { lang: string; url: string; agrees: boolean; from?: string }[] }) => {
  const a = (f.others ?? []).filter((o) => o.agrees);
  return a.length ? ` Also: ${a.map((o) => `${LANG_EN[o.lang] ?? o.lang} Wikipedia${o.from === "record" ? " (record table)" : ""} ${o.url}`).join("; ")}.` : "";
};
const withReason = (q: URLSearchParams, f: Parameters<typeof alsoReason>[0], base: string) => { const also = alsoReason(f); if (also) q.set("reason", (base + also).slice(0, 600)); return q; };

/** Round 253 (the owner's option 4): the same form, filled in with the method the words give. */
export const stopCorrectLink = (f: StopFinding) => {
  // round 267 (option 6): a corner retirement read in the words carries the round just finished
  const q = withReason(new URLSearchParams({ correct: "1", method: f.says, ...(f.says === "RTD" && f.round ? { endRound: String(f.round) } : {}), src: f.url, quote: quoteOf(f) }), f, "From the Retirement rounds check.");
  return `/bouts/${f.boutId}?${q.toString()}#correct`;
};

/** Round 254 (the owner's option 2): what one ticked row sends to the administrators' correction (POST /api/review/correct). */
export interface CorrectBody { boutId: number; method?: string; endRound?: number; result?: "red" | "blue"; title?: string; venue?: string; city?: string; country?: string; scores?: string; division?: string; sourceUrl: string; quote: string; reason: string }

/** Round 257 (the owner's options 1-3): a listed title, place or scores row, as a correction: what the row's `set` says, citing its article. */
export const listBody = (f: StopFinding, key: "titles" | "place" | "scores"): CorrectBody => ({
  boutId: f.boutId, ...f.set, sourceUrl: f.url, quote: key === "scores" ? quoteOf(f) : f.sentence.slice(0, 300),
  reason: (key === "scores" ? "From the Retirement rounds check: the fight's own article gives these judges' scores." : key === "titles" ? "From the Retirement rounds check: the fight article's summary box gives the titles on the line." : "From the Retirement rounds check: the fight article's summary box gives where the fight took place.") + alsoReason(f),
});
/** The fight's form, filled in with the row's values and its source. */
/** Round 259 (the owner's option 3): the body a summary box's titles name first, for filtering the titles list; "" when it names none we know. */
const BODIES: [RegExp, string][] = [[/\bthe ring\b|\bring magazine\b/i, "The Ring"], [/\bWBC\b|world boxing council/i, "WBC"], [/\bWBA\b|world boxing association/i, "WBA"], [/\bIBF\b|international boxing federation/i, "IBF"], [/\bWBO\b|world boxing organi[sz]ation/i, "WBO"], [/\bIBO\b|international boxing organi[sz]ation/i, "IBO"], [/\bNBA\b|national boxing association/i, "NBA"], [/\bNYSAC\b|new york state athletic/i, "NYSAC"], [/\blineal\b/i, "Lineal"]];
export const TITLE_BODIES = BODIES.map(([, b]) => b);
export const titleBody = (says: string): string => { let best = "", at = Infinity; for (const [re, b] of BODIES) { const m = re.exec(says); if (m && m.index < at) { at = m.index; best = b; } } return best; };
/** Round 259: the fight's era for the titles filter: up to 1919 together, then by decade. */
export const titleEra = (date: string): string => { const y = Number(date.slice(0, 4)); return y < 1920 ? "–1919" : `${Math.floor(y / 10) * 10}s`; };
/**
 * Round 261 (the owner's option 4): what kind of difference a titles row is. "other": the site holds a body the box does not name (most likely a real
 * mistake); "unnamed": the site holds a title whose words name no body we know; "none": the site holds no title and the box names belts (mostly a gap).
 */
export type TitleKind = "other" | "unnamed" | "none" | "ring";
export const TITLE_KINDS: TitleKind[] = ["other", "unnamed", "none", "ring"];
/** Round 267 (the owner's option 1): "ring": the site holds no title and the box names only The Ring (most of the old lineal fights), listed on their own. */
export const titleKind = (held: string, says = ""): TitleKind => (!held || held === "—" ? (says === "The Ring" ? "ring" : "none") : /\b(WBA|WBC|IBF|WBO|IBO|Ring)\b/.test(held) ? "other" : "unnamed");
/** Round 267 (the owner's option 2): place rows by kind: the site's place broken first, the same venue with only the town differing last. */
/** Round 268 (the owner's option 4): a KO or TKO row where the only difference is calling it a knockout or a technical knockout. */
export const isWordingOnly = (f: { held: string; says: string }) => ["KO", "TKO"].includes(f.held) && ["KO", "TKO"].includes(f.says) && f.held !== f.says;
export const placeOrder = (f: { placeKind?: string }) => (f.placeKind === "broken" ? 0 : f.placeKind === "town" ? 2 : 1);
/** Round 261 (option 2): a run still marked running with no word for ten minutes has stopped without saying so. */
const runStateOf = (r: RtdRun, now: number) => (r.state === "running" && now - Date.parse(r.updatedAt) > 10 * 60_000 ? "silent" : r.state);
export const listLink = (f: StopFinding) => `/bouts/${f.boutId}?${withReason(new URLSearchParams({ correct: "1", ...f.set, src: f.url, quote: f.sentence.slice(0, 300) }), f, "From the Retirement rounds check.").toString()}#correct`;
export const bulkBody = (f: RtdFinding | StopFinding, kind: "rtd" | "method" | "box"): CorrectBody => ({
  boutId: f.boutId,
  // round 255 (option 4): from the summary box, the winner (red/blue) and the round, as the row's `fix` says
  ...(kind === "rtd" ? { method: "RTD", endRound: (f as RtdFinding).says } : kind === "box" ? { ...(f as BoxFinding).fix } : { method: (f as StopFinding).says, ...((f as StopFinding).says === "RTD" && (f as StopFinding).round ? { endRound: (f as StopFinding).round } : {}) }),
  sourceUrl: f.url,
  quote: quoteOf(f),
  reason: (f.origin === "box"
    ? "From the Retirement rounds check: the fight article's summary box gives this result."
    : "From the Retirement rounds check: the article's words, beside the opponent's name, give this result.") + alsoReason(f),
});

/**
 * Round 269 (the owner's option 1): a fight held in a division far from both fighters' own, with a source outside the site, as a row of the shared table:
 * the source's division is what a tick corrects to, citing the source's words.
 */
export const divisionRow = (f: DivisionFinding): StopFinding | null => f.source ? {
  boutId: f.boutId, date: f.date, red: f.red, blue: f.blue, held: f.held, says: f.source.division, sentence: f.source.quote,
  article: decodeURIComponent(f.source.url.split("/wiki/")[1] ?? "").replace(/_/g, " "), url: f.source.url, origin: /record/.test(f.source.from) ? "fighter" : "box",
} : null;
export const divisionBody = (f: DivisionFinding): CorrectBody => ({
  boutId: f.boutId, division: f.source!.division, sourceUrl: f.source!.url, quote: f.source!.quote,
  reason: `From the Retirement rounds check: ${f.source!.from} gives the division (${f.source!.division}); the site held ${f.held}, far from both fighters' own (${f.usual.join(", ")}).`.slice(0, 600),
});
export const divisionLink = (f: DivisionFinding) => `/bouts/${f.boutId}?${new URLSearchParams({ correct: "1", division: f.source?.division ?? f.likely, ...(f.source ? { src: f.source.url, quote: f.source.quote, reason: divisionBody(f).reason } : {}) }).toString()}#correct`;

interface Row { key: string; f: RtdFinding | StopFinding; held: string; says: string; body: CorrectBody; link: string; button: string }

/** Round 252 (the owner's option 2): the last retirement-round check, the differences first, each with a link to correct the fight. */
export function RetirementCheck() {
  const t = useT();
  const [data, setData] = useState<{ report: RtdReport | null; stoppage?: StopReport | null; run?: RtdRun | null } | null>(null);
  const [err, setErr] = useState("");
  // round 254: ticked rows, and what each correction answered
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [onlyBox, setOnlyBox] = useState(false); // round 255 (option 5): the summary boxes' rows only
  const [body, setBody] = useState(""); // round 259 (option 3): the titles list by body and era
  const [era, setEra] = useState("");
  const [kind, setKind] = useState(""); // round 261 (option 4): the titles list by kind of difference
  const [taught, setTaught] = useState<Record<string, string>>({}); // round 262 (option 1): first names taught, and what the server answered
  // round 263 (the owner's options 1 and 4): the first names taught, who taught each, and (administrators) a way to remove one
  const [names, setNames] = useState<{ list: TaughtName[]; admin: boolean } | null>(null);
  const [removed, setRemoved] = useState<Record<number, string>>({});
  const loadNames = useCallback(() => { void api<{ names: TaughtName[]; admin: boolean }>("/api/review/first-names", "GET").then((r) => { if (r.ok) setNames({ list: r.data.names, admin: r.data.admin }); }); }, []);
  useEffect(() => { loadNames(); }, [loadNames]);
  // round 266 (the owner's option 1): the rows kept as the site has them
  const [keptList, setKeptList] = useState<KeptName[] | null>(null);
  const [keptDone, setKeptDone] = useState<Record<string, string>>({});
  const loadKept = useCallback(() => { void api<{ rows: KeptName[] }>("/api/review/site-right", "GET").then((r) => { if (r.ok) setKeptList(r.data.rows); }); }, []);
  useEffect(() => { loadKept(); }, [loadKept]);
  useEffect(() => { void api<{ report: RtdReport | null; stoppage?: StopReport | null; run?: RtdRun | null }>("/api/review/retirements", "GET").then((r) => { if (r.ok) setData(r.data); else setErr(r.status === 401 ? t("Sign in as an administrator or editor to see this.") : t("Not allowed.")); }); }, [t]);
  // round 263 (option 2): the other Wikipedias read
  const langName = (l: string) => (l === "es" ? t("Spanish Wikipedia") : l === "de" ? t("German Wikipedia") : l === "fr" ? t("French Wikipedia") : l === "it" ? t("Italian Wikipedia") : l === "pt" ? t("Portuguese Wikipedia") : l);
  if (err) return <p className="text-muted">{err}</p>;
  if (!data) return <p className="text-muted">{t("Loading…")}</p>;
  const r = data.report;
  // round 261 (the owner's option 2): the last run as it went: started, finished or stopped, the fetching, and what it printed
  const run = data.run;
  const runBox = run && (() => {
    const st = runStateOf(run, Date.now()), when = (x: string) => x.slice(0, 16).replace("T", " ") + " UTC";
    const state = st === "finished" ? t("finished {when}", { when: when(run.finishedAt ?? run.updatedAt) }) : st === "stopped" ? t("stopped before the end, {when}", { when: when(run.finishedAt ?? run.updatedAt) })
      : st === "silent" ? t("stopped without finishing: no word since {when} (the machine restarted, or the run was killed)", { when: when(run.updatedAt) }) : t("still running (last word {when})", { when: when(run.updatedAt) });
    return (
      <section className={`space-y-2 rounded-xl border p-4 ${st === "finished" ? "border-line" : "border-gold/50"}`}>
        <h2 className="font-display text-2xl font-bold uppercase">{t("Last run")}</h2>
        <p className="text-sm">{t("Started {when}; {state}.", { when: when(run.startedAt), state })} <span className="text-muted" dir="ltr">rtd:check {run.args.join(" ")}</span></p>
        {run.fetch && <p className="text-sm text-muted">{t("Fetching: {c} titles checked in {q} requests, {e} exist; {f} of up to {m} articles fetched; {n} newly remembered as missing.", { c: run.fetch.checked, q: run.fetch.requests, e: run.fetch.exist, f: run.fetch.fetched, m: run.fetch.max, n: run.fetch.missingNew })}{run.fetch.guessStopped ? " " + t("Guessing stopped after requests in a row found nothing; {n} guessed titles are left for another run (add --keep-guessing to go on).", { n: run.fetch.guessStopped }) : ""}</p>}
        {run.other && <p className="text-sm text-muted">{t("Other Wikipedias: {q} questions; {l} articles have a Spanish, German, French, Italian or Portuguese page; {a} gave an answer. {p} of up to {m} pages fetched; {w} left for the next run.", { q: run.other.questions, l: run.other.linked, a: run.other.answered, p: run.other.pages, m: run.other.max, w: run.other.waiting })}{run.other.refreshed ? " " + t("{n} of them were held for more than 90 days and fetched again.", { n: run.other.refreshed }) : ""}</p>}
        {run.lines.length > 0 && <details><summary className="cursor-pointer text-sm text-muted">{t("What the run printed ({n} lines)", { n: run.lines.length })}</summary>
          <ScrollRegion label={t("What the run printed")}><pre dir="ltr" className="mt-2 max-h-96 overflow-y-auto whitespace-pre-wrap text-xs">{run.lines.join("\n")}</pre></ScrollRegion></details>}
      </section>
    );
  })();
  if (!r) return runBox ? <div className="space-y-6">{runBox}<p className="text-muted">{t("No check has been run yet. It runs with the nightly job on Mondays; on the server: npm run rtd:check -- --fetch")}</p></div> : <p className="text-muted">{t("No check has been run yet. It runs with the nightly job on Mondays; on the server: npm run rtd:check -- --fetch")}</p>;
  const origin = (o: Origin) => (o === "box" ? t("The fight article's summary box") : o === "fight" ? t("The fight's own article") : o === "list" ? t("A title-history list") : t("A fighter's article"));

  const rtdRows = (rows: RtdFinding[]): Row[] => rows.map((f) => ({ key: `rtd:${f.boutId}`, f, held: t("RTD {n}", { n: f.held }), says: t("RTD {n}", { n: f.says }), body: bulkBody(f, "rtd"), link: rtdCorrectLink(f), button: t("Correct this fight to RTD {n}", { n: f.says }) }));
  const methodRows = (part: string, rows: StopFinding[]): Row[] => rows.map((f) => part === "box"
    ? { key: `box:${f.boutId}`, f, held: f.held, says: f.says, body: bulkBody(f, "box"), link: `/bouts/${f.boutId}?${new URLSearchParams({ correct: "1", src: f.url, quote: quoteOf(f) }).toString()}#correct`, button: t("Open the correction form") }
    : f.says === "RTD" && f.round // round 267 (option 6): a corner retirement read in the words
      ? { key: `${part}:${f.boutId}`, f, held: f.held, says: t("RTD {n}", { n: f.round }), body: bulkBody(f, "method"), link: stopCorrectLink(f), button: t("Correct this fight to RTD {n}", { n: f.round }) }
      : { key: `${part}:${f.boutId}`, f, held: f.held, says: f.says, body: bulkBody(f, "method"), link: stopCorrectLink(f), button: t("Correct this fight to {m}", { m: f.says }) });
  const keep = <T extends { origin: Origin }>(rows: T[]) => (onlyBox ? rows.filter((x) => x.origin === "box") : rows);
  const listRows = (key: "titles" | "place" | "scores" | "referee", rows: StopFinding[]): Row[] => rows.map((f) => ({ key: `${key}:${f.boutId}`, f, held: f.held, says: f.says, body: listBody(f, key === "referee" ? "titles" : key), link: f.set ? listLink(f) : `/bouts/${f.boutId}`, button: t("Open the correction form, filled in") }));
  const settable = (rows: StopFinding[] | undefined) => (rows ?? []).filter((f) => !!f.set);
  // round 269 (the owner's option 1): the divisions with a source outside the site, ticked and corrected like the others
  const divisionRows: Row[] = (data.stoppage?.divisions?.listed ?? []).flatMap((d) => { const f = divisionRow(d); return f ? [{ key: `division:${d.boutId}`, f, held: divisionLabel(d.held, "male", t), says: divisionLabel(f.says, "male", t), body: divisionBody(d), link: divisionLink(d), button: t("Open the correction form, filled in") }] : []; });
  const all = [...rtdRows(keep(r.differ)), ...methodRows("stop", keep(data.stoppage?.differ ?? [])), ...methodRows("dq", keep(data.stoppage?.dq?.differ ?? [])), ...methodRows("box", data.stoppage?.box?.differ ?? []),
    ...listRows("titles", settable(data.stoppage?.titles?.differ)), ...listRows("place", settable(data.stoppage?.place?.differ)),
    ...listRows("scores", settable(data.stoppage?.scores?.differ)), ...divisionRows];  // round 258: the scores that differ are listed only; round 260: but those likely wrong
  const chosen = all.filter((x) => ticked.has(x.key) && !done[x.key]?.startsWith("✓"));

  const toggle = (key: string) => setTicked((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const correctTicked = async () => {
    // round 262 (the owner's option 5): a place goes on its whole card, so the fights it changes are counted too
    const placeFights = chosen.filter((x) => x.key.startsWith("place:")).reduce((n, x) => n + ((x.f as StopFinding).card ?? 1), 0);
    const ask = t("Correct {n} fights as the ticked rows say? Each cites its own article; read the sentences first.", { n: chosen.length }) + (placeFights ? " " + t("The places ticked go on {m} fights in all (each on its whole card).", { m: placeFights }) : "");
    if (!chosen.length || !window.confirm(ask)) return;
    setBusy(true);
    for (const x of chosen) { // one at a time: each is its own accepted correction, audited
      const res = await api<{ error?: string }>("/api/review/correct", "POST", x.body);
      setDone((d) => ({ ...d, [x.key]: res.ok ? "✓ " + t("Corrected") : t("Not corrected: {why}", { why: String(res.data?.error ?? res.status) }) }));
    }
    setBusy(false);
  };

  // `tick` false for the rows that agree; round 257: the listed parts (titles, place, scores) are ticked too, when the saved check carries their values
  const table = (rows: Row[], caption: string, differ: boolean, tick = differ) => (
    <ScrollRegion label={caption}>
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead><tr className="text-xs uppercase tracking-widest text-muted">
          {tick && <th scope="col" className="py-1 pe-2 text-start font-normal"><span className="sr-only">{t("Tick to correct")}</span></th>}
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Fight")}</th>
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("On the site")}</th>
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("The words give")}</th>
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("What the article says")}</th>
        </tr></thead>
        <tbody>{[...rows].sort((a, b) => Number(!!a.f.heldBacked) - Number(!!b.f.heldBacked)).map(({ key, f, held, says, link, button }) => ( // round 264 (option 2): the rows other Wikipedias contradict last
          <tr key={key} className="border-t border-line align-top">
            {tick && <td className="py-2 pe-2"><input type="checkbox" checked={ticked.has(key)} disabled={busy || !!done[key]?.startsWith("✓")} onChange={() => toggle(key)} aria-label={t("Tick {fight} to correct", { fight: `${t.name(f.red)} v ${t.name(f.blue)}` })} /></td>}
            <th scope="row" className="py-2 pe-3 text-start font-normal"><Link href={`/bouts/${f.boutId}`} className="font-semibold underline decoration-dotted">{t.name(f.red)} v {t.name(f.blue)}</Link><div className="text-xs text-muted">{f.date}</div></th>
            <td className="py-2 pe-3 whitespace-nowrap">{held}</td>
            <td className={`py-2 pe-3 whitespace-nowrap ${differ ? "font-semibold text-gold" : ""}`}>{says}
              {(f as StopFinding).articles !== undefined && (f as StopFinding).articles! >= 2 && <div className="text-xs font-normal text-muted">{t("{n} articles agree", { n: (f as StopFinding).articles! })}</div>}
              {(f as StopFinding).card !== undefined && <div className="text-xs font-normal text-muted">{t("goes on {n} fights", { n: (f as StopFinding).card! })}</div>}
              {f.heldBacked ? <div className="text-xs font-semibold text-gold">{t("The other Wikipedias side with the site ({n})", { n: f.heldBacked })}</div> : null}
              {f.split ? <div className="text-xs font-normal text-muted">{t("The other Wikipedias are split: counted neither way")}</div> : null}
              {(f as StopFinding).placeKind === "broken" ? <div className="text-xs font-semibold text-gold">{t("The site's place looks broken")}</div> : (f as StopFinding).placeKind === "town" ? <div className="text-xs font-normal text-muted">{t("The same venue: only the town differs")}</div> : null}
              {(f as StopFinding).says === "RTD" && (f as StopFinding).round ? <div className="text-xs font-normal text-muted">{t("A corner retirement after that round")}</div> : null}
              {(f as StopFinding).records?.map((x) => <div key={x.article} className="text-xs font-normal text-muted">{t("{article}'s record table: {says}", { article: x.article.replace(/_/g, " "), says: x.says })}{x.agrees ? ` (${t("agrees")})` : ""}</div>)}
              {(f as StopFinding).division ? <div className={`text-xs ${(f as StopFinding).division!.match ? "font-normal text-muted" : "font-semibold text-gold"}`}>{(f as StopFinding).division!.match ? t("Division: {d}", { d: divisionLabel((f as StopFinding).division!.box, "male", t) }) : t("The box's belt is {box}, the site holds the fight at {fight}: one of them is wrong, so it is not ticked for you", { box: divisionLabel((f as StopFinding).division!.box, "male", t), fight: divisionLabel((f as StopFinding).division!.fight, "male", t) })}</div> : null}
              {(f as StopFinding).others?.map((o) => <div key={o.lang} className="text-xs font-normal text-muted"><a href={o.url} target="_blank" rel="noopener noreferrer" lang={o.lang} className="underline decoration-dotted">{langName(o.lang)}</a>: {o.agrees ? t("agrees") : t("gives {x}", { x: o.says ?? "?" })}{o.from === "record" ? ` (${t("record table")})` : ""}</div>)}</td>
            <td className="py-2 pe-3">
              <blockquote className="border-s-2 border-gold/50 ps-3 text-ink/90">“{f.sentence}”</blockquote>
              <div className="mt-1 text-xs text-muted">{origin(f.origin)}: <a href={f.url} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted">{f.article.replace(/_/g, " ")}</a></div>
              {tick && (done[key]
                ? <p role="status" className="mt-2 text-xs">{done[key]}</p>
                : <Link href={link} className="mt-2 inline-block rounded-xl border border-line bg-panel2 px-3 py-1.5 text-xs hover:border-white/30">{button}</Link>)}
              {tick && names?.admin && !done[key]?.startsWith("✓") && (keptDone[key]
                ? <p role="status" className="mt-2 text-xs">{keptDone[key]}</p>
                : <button type="button" onClick={() => void keepSite(key, f)} className="mt-2 ms-2 inline-block rounded-xl border border-line bg-panel2 px-3 py-1.5 text-xs hover:border-white/30">{t("The site is right")}</button>)}
              {tick && names?.admin && (f as StopFinding).placeKind === "town" && !done[key]?.startsWith("✓") && (keptDone[`venue:${key}`]
                ? <p role="status" className="mt-2 text-xs">{keptDone[`venue:${key}`]}</p>
                : <button type="button" onClick={() => void keepVenue(key, f as StopFinding)} className="mt-2 ms-2 inline-block rounded-xl border border-line bg-panel2 px-3 py-1.5 text-xs hover:border-white/30">{t("Right for every card at this venue")}</button>)}
            </td>
          </tr>
        ))}</tbody>
      </table>
    </ScrollRegion>
  );

  const sources = (b: Partial<Record<Origin, number>> | undefined) => t("From: summary boxes {b}, fights' own articles {g}, fighters' articles {f}, title-history lists {l}.", { b: b?.box ?? 0, g: b?.fight ?? 0, f: b?.fighter ?? 0, l: b?.list ?? 0 });
  const methodSection = (part: MethodPart, key: string, title: string, intro: string, none: string) => {
    const differ = keep(part.differ), agreed = keep(part.agreed);
    // round 260 (the owner's option 1): the rows a summary box gives (its own "result:" line, the firmest source) ticked together; prose rows one by one
    const boxKeys = key === "box" ? [] : differ.filter((f) => f.origin === "box" && !done[`${key}:${f.boutId}`]?.startsWith("✓")).map((f) => `${key}:${f.boutId}`);
    // round 262 (the owner's option 2): the rows read from sentences that two different articles agree on, ticked together
    // round 268 (the owner's option 4): KO against TKO only, apart from the rows where more differs (a corner retirement, another method)
    const wording = key === "stop" ? differ.filter((f) => isWordingOnly(f)) : [], main = differ.filter((f) => !wording.includes(f));
    const twoKeys = key === "box" ? [] : differ.filter((f) => f.origin !== "box" && (f.articles ?? 0) >= 2 && !f.heldBacked && !done[`${key}:${f.boutId}`]?.startsWith("✓")).map((f) => `${key}:${f.boutId}`);
    return (
      <section id={`sec-${key}`} className="scroll-mt-24 space-y-3 border-t border-line pt-6">
        <h2 className="font-display text-3xl font-bold uppercase">{title}</h2>
        <p className="text-sm text-muted">{intro}</p>
        <p className="text-xs text-muted">{sources(part.bySource)}</p>
        {boxKeys.length > 0 && <div className="flex flex-wrap items-center gap-3 text-sm">
          <button type="button" disabled={busy} onClick={() => setTicked((cur) => new Set([...cur, ...boxKeys]))} className="rounded-xl border border-line bg-panel2 px-3 py-1">{t("Tick the {n} a summary box gives", { n: boxKeys.length })}</button>
          <button type="button" disabled={busy || !boxKeys.some((k) => ticked.has(k))} onClick={() => setTicked((cur) => new Set([...cur].filter((k) => !boxKeys.includes(k))))} className="rounded-xl border border-line bg-panel2 px-3 py-1 disabled:opacity-50">{t("Untick them")}</button>
          <span className="text-xs text-muted">{t("Read a few of the box lines first; the rows from an article's sentences are ticked one by one.")}</span>
        </div>}
        {twoKeys.length > 0 && <div className="flex flex-wrap items-center gap-3 text-sm">
          <button type="button" disabled={busy} onClick={() => setTicked((cur) => new Set([...cur, ...twoKeys]))} className="rounded-xl border border-line bg-panel2 px-3 py-1">{t("Tick the {n} two articles agree on", { n: twoKeys.length })}</button>
          <button type="button" disabled={busy || !twoKeys.some((k) => ticked.has(k))} onClick={() => setTicked((cur) => new Set([...cur].filter((k) => !twoKeys.includes(k))))} className="rounded-xl border border-line bg-panel2 px-3 py-1 disabled:opacity-50">{t("Untick them")}</button>
          <span className="text-xs text-muted">{t("Rows read from sentences where a second article gives the same method; a row only one article gives stays for you to read.")}</span>
        </div>}
        {differ.length ? <>
          {main.length > 0 && table(methodRows(key, main), t("{title}: differ", { title }), true)}
          {wording.length > 0 && <details open={!main.length}><summary className="cursor-pointer text-sm font-semibold">{t("Only the wording differs: KO or TKO ({n})", { n: wording.length })}</summary>
            <p className="mt-2 text-xs text-muted">{t("The site and the article both say the fight was stopped; one calls it a knockout, the other a technical knockout. The winner and the round are checked under Winner and round.")}</p>
            <div className="mt-2">{table(methodRows(key, wording), t("{title}: only the wording differs", { title }), true)}</div></details>}
        </> : <p className="text-sm text-muted">{none}</p>}
        {agreed.length > 0 && <details><summary className="cursor-pointer text-sm text-muted">{t("Agree ({n})", { n: agreed.length })}</summary><div className="mt-2">{table(methodRows(key, agreed), t("{title}: agree", { title }), false)}</div></details>}
      </section>
    );
  };

  // round 257 (options 1-3): a listed row is ticked and corrected like the others, or opens the fight's form filled in with it
  const listSection = (part: MethodPart, key: "titles" | "place" | "scores" | "referee", title: string, intro: string, none: string) => {
    // round 259 (the owner's option 3): the titles list narrowed by the body the box names first and by era, and the rows shown ticked at once
    // round 261 (the owner's option 4): and by kind of difference, the likely mistakes (another body held) first
    const shown = key === "titles" ? part.differ.filter((f) => (!body || titleBody(f.says) === (body === "none" ? "" : body)) && (!era || titleEra(f.date) === era) && (!kind || titleKind(f.held, f.says) === kind))
      .sort((a, b) => TITLE_KINDS.indexOf(titleKind(a.held, a.says)) - TITLE_KINDS.indexOf(titleKind(b.held, b.says))) : key === "place" ? [...part.differ].sort((a, b) => placeOrder(a) - placeOrder(b)) : part.differ;
    // round 267 (options 1-2): the Ring-only titles and the places where only the town differs are listed apart, folded, and not in the ticks for the shown
    const apart = (f: StopFinding) => (key === "titles" ? kind !== "ring" && titleKind(f.held, f.says) === "ring" : key === "place" && f.placeKind === "town");
    const apartRows = shown.filter(apart);
    const kindName = (k: TitleKind) => (k === "other" ? t("The site holds another body") : k === "unnamed" ? t("The site's title names no body") : k === "ring" ? t("Only The Ring, where the site holds no title") : t("The site holds no title"));
    const canTick = key !== "scores" && part.differ.every((f) => !!f.set);
    // round 260 (the owner's option 2): held cards likely wrong (they do not give the result, or the article's are far wider) come first and are ticked
    const likely = key === "scores" ? part.differ.filter((f) => !!f.set) : [];
    const rest = key === "scores" ? part.differ.filter((f) => !f.set) : shown.filter((f) => !apart(f));
    const shownKeys = shown.filter((f) => !!f.set && !f.heldBacked && !apart(f) && f.division?.match !== false && !done[`${key}:${f.boutId}`]?.startsWith("✓")).map((f) => `${key}:${f.boutId}`);
    return (
    <section id={`sec-${key}`} className="scroll-mt-24 space-y-3 border-t border-line pt-6">
      <h2 className="font-display text-3xl font-bold uppercase">{title}</h2>
      <p className="text-sm text-muted">{intro}</p>
      {key === "titles" && part.differ.length > 0 && <p className="text-xs text-muted">{TITLE_KINDS.map((k) => t("{kind}: {n}", { kind: kindName(k), n: part.differ.filter((f) => titleKind(f.held, f.says) === k).length })).join(" · ")}. {t("Another body held is the likeliest mistake; no title held is mostly a gap the box can fill.")}</p>}
      {key === "titles" && part.differ.length > 0 && <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2">{t("Kind")}<select value={kind} onChange={(e) => setKind(e.target.value)} className="rounded-lg border border-line bg-panel2 px-2 py-1">
          <option value="">{t("All")}</option>{TITLE_KINDS.map((k) => <option key={k} value={k}>{kindName(k)}</option>)}</select></label>
        <label className="flex items-center gap-2">{t("Body named first")}<select value={body} onChange={(e) => setBody(e.target.value)} className="rounded-lg border border-line bg-panel2 px-2 py-1">
          <option value="">{t("All")}</option>{TITLE_BODIES.map((b) => <option key={b} value={b}>{b}</option>)}<option value="none">{t("None of these")}</option></select></label>
        <label className="flex items-center gap-2">{t("Era")}<select value={era} onChange={(e) => setEra(e.target.value)} className="rounded-lg border border-line bg-panel2 px-2 py-1">
          <option value="">{t("All")}</option>{[...new Set(part.differ.map((f) => titleEra(f.date)))].sort().map((x) => <option key={x} value={x}>{x}</option>)}</select></label>
        <span className="text-muted">{t("{n} of {m} shown", { n: shown.length, m: part.differ.length })}</span>
        {canTick && <button type="button" disabled={busy || !shownKeys.length} onClick={() => setTicked((cur) => new Set([...cur, ...shownKeys]))} className="rounded-xl border border-line bg-panel2 px-3 py-1 disabled:opacity-50">{t("Tick the {n} shown", { n: shownKeys.length })}</button>}
        {canTick && <button type="button" disabled={busy || !shownKeys.some((k) => ticked.has(k))} onClick={() => setTicked((cur) => new Set([...cur].filter((k) => !shownKeys.includes(k))))} className="rounded-xl border border-line bg-panel2 px-3 py-1 disabled:opacity-50">{t("Untick them")}</button>}
      </div>}
      {key === "place" && canTick && shownKeys.length > 0 && <div className="flex flex-wrap items-center gap-3 text-sm">
        <button type="button" disabled={busy} onClick={() => setTicked((cur) => new Set([...cur, ...shownKeys]))} className="rounded-xl border border-line bg-panel2 px-3 py-1">{t("Tick the {n} shown", { n: shownKeys.length })}</button>
        <button type="button" disabled={busy || !shownKeys.some((k) => ticked.has(k))} onClick={() => setTicked((cur) => new Set([...cur].filter((k) => !shownKeys.includes(k))))} className="rounded-xl border border-line bg-panel2 px-3 py-1 disabled:opacity-50">{t("Untick them")}</button>
        <span className="text-xs text-muted">{t("Each ticked place goes on the whole card: check the venue and city in the box first.")}</span>
      </div>}
      {likely.length > 0 && <><h3 className="font-semibold">{t("Held cards likely wrong ({n})", { n: likely.length })}</h3>
        <p className="text-xs text-muted">{t("The held cards do not give the result, or the article's are much wider. Check a second source, then tick to put the article's cards in.")}</p>
        {table(listRows(key, likely), t("{title}: likely wrong", { title }), true, true)}</>}
      {part.differ.length ? (rest.length ? table(listRows(key, rest), t("{title}: listed", { title }), true, canTick) : likely.length || apartRows.length ? null : <p className="text-sm text-muted">{t("None in this body and era.")}</p>) : <p className="text-sm text-muted">{none}</p>}
      {apartRows.length > 0 && <details><summary className="cursor-pointer text-sm text-muted">{key === "titles" ? t("Only The Ring, where the site holds no title ({n})", { n: apartRows.length }) : t("The same venue, only the town differs ({n})", { n: apartRows.length })}</summary>
        <p className="mt-2 text-xs text-muted">{key === "titles" ? t("Mostly the old lineal fights: a gap the box can fill, not a mistake. Tick them one by one if you want The Ring on the site.") : t("The card and the box name the same arena under two towns (a city and its suburb). Leave them, or mark the site right.")}</p>
        <div className="mt-2">{table(listRows(key, apartRows), key === "titles" ? t("Only The Ring, where the site holds no title") : t("The same venue, only the town differs"), true, canTick)}</div></details>}
      {part.agreed.length > 0 && <details><summary className="cursor-pointer text-sm text-muted">{t("Agree ({n})", { n: part.agreed.length })}</summary><div className="mt-2">{table(listRows(key, part.agreed), t("{title}: agree", { title }), false)}</div></details>}
    </section>
    );
  };

  // round 261 (the owner's option 3): the summary boxes left unread because a first name does not fit (a ring name the site does not keep shows here)
  const teach = async (n: { fighter: string; surname: string; held: string; box: string }) => {
    if (!window.confirm(t("Read boxes that call {fighter} \"{box}\" as this fighter from the next run on? Only if the article is about the same man.", { fighter: n.fighter, box: n.box }))) return;
    const res = await api<{ error?: string; added?: boolean }>("/api/review/first-names", "POST", { surname: n.surname, held: n.held, box: n.box });
    setTaught((d) => ({ ...d, [`${n.surname}|${n.held}|${n.box}`]: res.ok ? "✓ " + t("Taught: the next run reads it") : t("Not saved: {why}", { why: String(res.data?.error ?? res.status) }) }));
    if (res.ok) loadNames();
  };
  // round 266 (option 1): keep the site's value for a row; the next run leaves it out
  const keepSite = async (key: string, f: { boutId: number; red: string; blue: string; date: string; says: string | number }) => {
    const question = key.split(":")[0];
    if (!window.confirm(t("Keep the site's value for {fight}? From the next run this row is left out, unless the article's words change.", { fight: `${t.name(f.red)} v ${t.name(f.blue)}` }))) return;
    const res = await api<{ error?: string }>("/api/review/site-right", "POST", { boutId: f.boutId, question, says: String(f.says), label: `${f.red} v ${f.blue}, ${f.date}` });
    setKeptDone((d) => ({ ...d, [key]: res.ok ? "✓ " + t("Kept: the next run leaves it out") : t("Not saved: {why}", { why: String(res.data?.error ?? res.status) }) }));
    if (res.ok) loadKept();
  };
  // round 268 (the owner's option 3): one decision for every card held at that venue under that town, while the box says the same
  const keepVenue = async (key: string, f: StopFinding) => {
    if (!window.confirm(t("Keep the site's town for every card it holds as \"{held}\" where the box says \"{says}\"? From the next run those rows are left out.", { held: f.held, says: f.says }))) return;
    const res = await api<{ error?: string }>("/api/review/site-right", "POST", { boutId: f.boutId, question: "place-venue", says: venueSays(f.held, f.says), label: f.held });
    setKeptDone((d) => ({ ...d, [`venue:${key}`]: res.ok ? "✓ " + t("Kept for the venue: the next run leaves its cards out") : t("Not saved: {why}", { why: String(res.data?.error ?? res.status) }) }));
    if (res.ok) loadKept();
  };
  const unkeep = async (k: KeptName) => {
    const res = await api<{ error?: string }>(`/api/review/site-right?id=${k.id}`, "DELETE");
    setKeptDone((d) => ({ ...d, [`undo:${k.id}`]: res.ok ? "✓ " + t("Undone: the next run lists it again") : t("Not undone: {why}", { why: String(res.data?.error ?? res.status) }) }));
  };
  const unteach = async (n: TaughtName) => {
    if (!window.confirm(t("Stop reading \"{box}\" as {held} for the surname {surname}? From the next run the boxes show under \"Boxes set aside\" again.", { box: n.box, held: n.held, surname: n.surname }))) return;
    const res = await api<{ error?: string }>(`/api/review/first-names?id=${n.id}`, "DELETE");
    setRemoved((d) => ({ ...d, [n.id]: res.ok ? "✓ " + t("Removed: the next run no longer reads it") : t("Not removed: {why}", { why: String(res.data?.error ?? res.status) }) }));
  };
  const namesSection = names && (
    <section id="sec-names" className="scroll-mt-24 space-y-3 border-t border-line pt-6">
      <h2 className="font-display text-3xl font-bold uppercase">{t("First names taught")}</h2>
      <p className="text-sm text-muted">{t("A summary box's first name read as the fighter the site holds under another, for one surname ({n}). The check reads them from its next run.", { n: names.list.length })}</p>
      {names.list.length ? <ScrollRegion label={t("First names taught")}>
        <table className="w-full text-sm">
          <caption className="sr-only">{t("First names taught")}</caption>
          <thead><tr className="text-xs uppercase tracking-widest text-muted">
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Surname")}</th>
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("The box says")}</th>
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Read as")}</th>
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Taught")}</th>
            {names.admin && <th scope="col" className="py-1 pe-3 text-start font-normal"><span className="sr-only">{t("Remove")}</span></th>}
          </tr></thead>
          <tbody>{names.list.map((n) => (
            <tr key={n.id} className="border-t border-line align-top">
              <th scope="row" className="py-2 pe-3 text-start font-normal" dir="ltr">{n.surname}</th>
              <td className="py-2 pe-3" dir="ltr">{n.box}</td>
              <td className="py-2 pe-3" dir="ltr">{n.held}</td>
              <td className="py-2 pe-3 text-xs text-muted">{n.added_by ? t("by {who}, {when}", { who: n.added_by, when: n.added_at.slice(0, 16).replace("T", " ") + " UTC" }) : n.added_at.slice(0, 16).replace("T", " ") + " UTC"}</td>
              {names.admin && <td className="py-2 pe-3">{removed[n.id]
                ? <p role="status" className="text-xs">{removed[n.id]}</p>
                : <button type="button" onClick={() => void unteach(n)} className="rounded-xl border border-line bg-panel2 px-3 py-1 text-xs hover:border-white/30">{t("Remove")}</button>}</td>}
            </tr>
          ))}</tbody>
        </table>
      </ScrollRegion> : <p className="text-sm text-muted">{t("None taught yet: \"the same fighter\" under \"Boxes set aside\" teaches one.")}</p>}
    </section>
  );
  const setAsideSection = (rows: SetAside[]) => (
    <section id="sec-setaside" className="scroll-mt-24 space-y-3 border-t border-line pt-6">
      <h2 className="font-display text-3xl font-bold uppercase">{t("Boxes set aside")}</h2>
      <p className="text-sm text-muted">{t("Fight articles whose summary box names both surnames but a first name that does not fit the one held, so nothing was read from them ({n}). Most are another fight between fighters of the same surnames; a ring name or another spelling of a first name shows here too: \"the same fighter\" teaches it to the check, from its next run.", { n: rows.length })}</p>
      {rows.length ? <ScrollRegion label={t("Boxes set aside")}>
        <table className="w-full text-sm">
          <caption className="sr-only">{t("Boxes set aside")}</caption>
          <thead><tr className="text-xs uppercase tracking-widest text-muted">
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Fight")}</th>
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("The box names")}</th>
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Same fighter?")}</th>
          </tr></thead>
          <tbody>{rows.map((x) => (
            <tr key={x.boutId} className="border-t border-line align-top">
              <th scope="row" className="py-2 pe-3 text-start font-normal"><Link href={`/bouts/${x.boutId}`} className="font-semibold underline decoration-dotted">{t.name(x.red)} v {t.name(x.blue)}</Link><div className="text-xs text-muted">{x.date}</div></th>
              <td className="py-2 pe-3"><span dir="ltr">{x.box}</span><div className="text-xs text-muted"><a href={x.url} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted">{x.article.replace(/_/g, " ")}</a></div></td>
              <td className="py-2 pe-3">{(x.names ?? []).map((n) => {
                const k = `${n.surname}|${n.held}|${n.box}`;
                return <div key={k} className="mb-1">{taught[k]
                  ? <p role="status" className="text-xs">{taught[k]}</p>
                  : <button type="button" onClick={() => void teach(n)} className="rounded-xl border border-line bg-panel2 px-3 py-1 text-xs hover:border-white/30">{t("{box} is {held}: the same fighter", { box: n.box, held: n.held })}</button>}</div>;
              })}</td>
            </tr>
          ))}</tbody>
        </table>
      </ScrollRegion> : <p className="text-sm text-muted">{t("None: every box naming the two surnames fits the first names held.")}</p>}
    </section>
  );

  // round 266 (the owner's option 1): the rows kept as the site has them, with who decided, and an undo
  const keptSection = keptList && keptList.length > 0 && (
    <section id="sec-kept" className="scroll-mt-24 space-y-3 border-t border-line pt-6">
      <h2 className="font-display text-3xl font-bold uppercase">{t("Kept as the site has them")}</h2>
      <p className="text-sm text-muted">{t("Rows an administrator decided the site has right ({n}); the check leaves them out from its next run, unless the article's words change.", { n: keptList.length })}</p>
      <ScrollRegion label={t("Kept as the site has them")}>
        <table className="w-full text-sm">
          <caption className="sr-only">{t("Kept as the site has them")}</caption>
          <thead><tr className="text-xs uppercase tracking-widest text-muted">
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Fight")}</th>
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("The article says")}</th>
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Decided")}</th>
            {names?.admin && <th scope="col" className="py-1 pe-3 text-start font-normal"><span className="sr-only">{t("Undo")}</span></th>}
          </tr></thead>
          <tbody>{keptList.map((k) => (
            <tr key={k.id} className="border-t border-line align-top">
              <th scope="row" className="py-2 pe-3 text-start font-normal"><Link href={`/bouts/${k.bout_id}`} className="underline decoration-dotted" dir="ltr">{k.label}</Link></th>
              <td className="py-2 pe-3" dir="ltr">{k.question}: {k.says}</td>
              <td className="py-2 pe-3 text-xs text-muted">{k.added_by ? t("by {who}, {when}", { who: k.added_by, when: k.added_at.slice(0, 16).replace("T", " ") + " UTC" }) : k.added_at.slice(0, 16).replace("T", " ") + " UTC"}</td>
              {names?.admin && <td className="py-2 pe-3">{keptDone[`undo:${k.id}`] ? <p role="status" className="text-xs">{keptDone[`undo:${k.id}`]}</p>
                : <button type="button" onClick={() => void unkeep(k)} className="rounded-xl border border-line bg-panel2 px-3 py-1 text-xs hover:border-white/30">{t("Undo")}</button>}</td>}
            </tr>
          ))}</tbody>
        </table>
      </ScrollRegion>
    </section>
  );
  // round 266 (the owner's option 3): fights whose English article gives no method, that other languages' fight articles describe otherwise
  const only = data.stoppage?.otherOnly ?? [];
  const onlySection = data.stoppage?.otherOnly && (
    <section id="sec-only" className="scroll-mt-24 space-y-3 border-t border-line pt-6">
      <h2 className="font-display text-3xl font-bold uppercase">{t("Only in another language")}</h2>
      <p className="text-sm text-muted">{t("Fights held as KO, TKO or DQ whose English fight article gives no method, where every other-language fight article read gives another ({n}). A single source in another language: open the article and check before correcting; nothing here is ticked.", { n: only.length })}</p>
      {only.length ? <ScrollRegion label={t("Only in another language")}>
        <table className="w-full text-sm">
          <caption className="sr-only">{t("Only in another language")}</caption>
          <thead><tr className="text-xs uppercase tracking-widest text-muted">
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Fight")}</th>
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("On the site")}</th>
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Other languages give")}</th>
          </tr></thead>
          <tbody>{only.map((x) => (
            <tr key={x.boutId} className="border-t border-line align-top">
              <th scope="row" className="py-2 pe-3 text-start font-normal"><Link href={`/bouts/${x.boutId}?${new URLSearchParams({ correct: "1", method: x.says, src: x.others[0].url }).toString()}#correct`} className="font-semibold underline decoration-dotted">{t.name(x.red)} v {t.name(x.blue)}</Link><div className="text-xs text-muted">{x.date}</div></th>
              <td className="py-2 pe-3">{x.held}</td>
              <td className="py-2 pe-3"><span className="font-semibold text-gold">{x.says}</span>{x.others.map((o) => <div key={o.lang} className="text-xs text-muted"><a href={o.url} target="_blank" rel="noopener noreferrer" lang={o.lang} className="underline decoration-dotted">{langName(o.lang)}</a></div>)}</td>
            </tr>
          ))}</tbody>
        </table>
      </ScrollRegion> : <p className="text-sm text-muted">{t("None: no other-language fight article read describes a held stoppage otherwise.")}</p>}
    </section>
  );
  // round 266 (the owner's option 5): how each source calls the knockouts it was compared on, so a source's habit shows (KO held, TKO said; and the reverse)
  const stopAll = data.stoppage ? [...data.stoppage.differ, ...data.stoppage.agreed] : [];
  const tally = (pairs: { held: string; says: string | null }[]) => ({ n: pairs.length, koTko: pairs.filter((p) => p.held === "KO" && p.says === "TKO").length, tkoKo: pairs.filter((p) => p.held === "TKO" && p.says === "KO").length, same: pairs.filter((p) => p.held === p.says).length });
  const overview = stopAll.length > 0 ? [
    { label: t("English summary boxes"), ...tally(stopAll.filter((f) => f.origin === "box").map((f) => ({ held: f.held, says: f.says }))) },
    { label: t("English words"), ...tally(stopAll.filter((f) => f.origin !== "box").map((f) => ({ held: f.held, says: f.says }))) },
    { label: t("Other-language fight articles"), ...tally(stopAll.flatMap((f) => (f.others ?? []).filter((o) => o.from !== "record").map((o) => ({ held: f.held, says: o.says })))) },
    { label: t("Other-language record tables"), ...tally(stopAll.flatMap((f) => (f.others ?? []).filter((o) => o.from === "record").map((o) => ({ held: f.held, says: o.says })))) },
  ].filter((x) => x.n > 0) : [];
  const overviewSection = overview.length > 0 && (
    <section id="sec-overview" className="scroll-mt-24 space-y-3 border-t border-line pt-6">
      <h2 className="font-display text-3xl font-bold uppercase">{t("KO or TKO, by source")}</h2>
      <p className="text-sm text-muted">{t("How each source calls the knockouts it was compared on. A source that says TKO for nearly every KO held may have a habit, not a list of mistakes.")}</p>
      <ScrollRegion label={t("KO or TKO, by source")}>
        <table className="w-full text-sm">
          <caption className="sr-only">{t("KO or TKO, by source")}</caption>
          <thead><tr className="text-xs uppercase tracking-widest text-muted">
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Source")}</th>
            <th scope="col" className="py-1 pe-3 text-end font-normal">{t("Compared")}</th>
            <th scope="col" className="py-1 pe-3 text-end font-normal">{t("Same as the site")}</th>
            <th scope="col" className="py-1 pe-3 text-end font-normal">{t("KO held, TKO said")}</th>
            <th scope="col" className="py-1 pe-3 text-end font-normal">{t("TKO held, KO said")}</th>
          </tr></thead>
          <tbody>{overview.map((x) => (
            <tr key={x.label} className="border-t border-line">
              <th scope="row" className="py-2 pe-3 text-start font-normal">{x.label}</th>
              <td className="py-2 pe-3 text-end">{x.n}</td><td className="py-2 pe-3 text-end">{x.same}</td><td className="py-2 pe-3 text-end">{x.koTko}</td><td className="py-2 pe-3 text-end">{x.tkoKo}</td>
            </tr>
          ))}</tbody>
        </table>
      </ScrollRegion>
    </section>
  );
  // round 266 (the owner's option 4): every section, how many rows differ, and a link to it
  const st0 = data.stoppage;
  const summary: { id: string; label: string; n: number }[] = [
    { id: "sec-rtd", label: t("Retirement rounds"), n: keep(r.differ).length },
    ...(st0 ? [{ id: "sec-stop", label: t("KO or TKO"), n: keep(st0.differ).length }] : []),
    ...(st0?.dq ? [{ id: "sec-dq", label: t("Disqualifications"), n: keep(st0.dq.differ).length }] : []),
    ...(st0?.box ? [{ id: "sec-box", label: t("Winner and round"), n: st0.box.differ.length }] : []),
    ...(st0?.otherOnly ? [{ id: "sec-only", label: t("Only in another language"), n: only.length }] : []),
    ...(st0?.setAside ? [{ id: "sec-setaside", label: t("Boxes set aside"), n: st0.setAside.length }] : []),
    ...(names ? [{ id: "sec-names", label: t("First names taught"), n: names.list.length }] : []),
    ...(st0?.titles ? [{ id: "sec-titles", label: t("Titles on the line"), n: st0.titles.differ.length }] : []),
    ...(st0?.place ? [{ id: "sec-place", label: t("Venue and city"), n: st0.place.differ.length }] : []),
    ...(st0?.scores ? [{ id: "sec-scores", label: t("Judges' scores"), n: st0.scores.differ.length }] : []),
    ...(st0?.referee ? [{ id: "sec-referee", label: t("Referee"), n: st0.referee.differ.length }] : []),
    ...(st0?.divisions ? [{ id: "sec-divisions", label: t("Division"), n: st0.divisions.listed.length }] : []),
    ...(overview.length ? [{ id: "sec-overview", label: t("KO or TKO, by source"), n: overview.length }] : []),
    ...(keptList?.length ? [{ id: "sec-kept", label: t("Kept as the site has them"), n: keptList.length }] : []),
  ];
  // round 269 (the owner's option 1): fights held in a division far from both fighters' own; those with a source are ticked, the rest opened one by one
  const divisionSection = (dv: NonNullable<StopReport["divisions"]>) => {
    const keys = divisionRows.filter((x) => !done[x.key]?.startsWith("✓")).map((x) => x.key), bare = dv.listed.filter((d) => !d.source);
    return (
      <section id="sec-divisions" className="scroll-mt-24 space-y-3 border-t border-line pt-6">
        <h2 className="font-display text-3xl font-bold uppercase">{t("Division")}</h2>
        <p className="text-sm text-muted">{t("Fights held in a division two or more away from both fighters' own (their other fights within three years, and their profiles): {c} read, {n} listed, {s} with a source outside the site. The vendor sends some lighter fights as Light Heavyweight in its own data. A tick corrects to the division the source gives, citing it.", { c: dv.checked, n: dv.listed.length, s: divisionRows.length })}</p>
        {dv.backed > 0 && <p className="text-xs text-muted">{t("{n} more were left out: a source gives the division the site holds.", { n: dv.backed })}</p>}
        {dv.listed.some((d) => d.fresh) && <p className="text-sm font-semibold text-gold">{t("{n} came in with the last load, which marked them; they are listed first.", { n: dv.listed.filter((d) => d.fresh).length })}</p>}
        {keys.length > 0 && <div className="flex flex-wrap items-center gap-3 text-sm">
          <button type="button" disabled={busy} onClick={() => setTicked((cur) => new Set([...cur, ...keys]))} className="rounded-xl border border-line bg-panel2 px-3 py-1">{t("Tick the {n} with a source", { n: keys.length })}</button>
          <button type="button" disabled={busy || !keys.some((k) => ticked.has(k))} onClick={() => setTicked((cur) => new Set([...cur].filter((k) => !keys.includes(k))))} className="rounded-xl border border-line bg-panel2 px-3 py-1 disabled:opacity-50">{t("Untick them")}</button>
        </div>}
        {divisionRows.length > 0 && table(divisionRows, t("Division: with a source"), true)}
        {bare.length > 0 && <details><summary className="cursor-pointer text-sm font-semibold">{t("No source found yet ({n})", { n: bare.length })}</summary>
          <p className="mt-2 text-xs text-muted">{t("The likely division is the fighters' own (the heavier of two neighbours). Find a source (a commission's or promoter's page, a record table) before correcting; the form opens with the likely division chosen.")}</p>
          <ScrollRegion label={t("Division: no source found yet")}>
            <table className="mt-2 w-full text-sm">
              <caption className="sr-only">{t("Division: no source found yet")}</caption>
              <thead><tr className="text-xs uppercase tracking-widest text-muted">
                <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Fight")}</th>
                <th scope="col" className="py-1 pe-3 text-start font-normal">{t("On the site")}</th>
                <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Likely")}</th>
                <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Their own divisions")}</th>
              </tr></thead>
              <tbody>{bare.map((d) => (
                <tr key={d.boutId} className="border-t border-line align-top">
                  <th scope="row" className="py-2 pe-3 text-start font-normal"><Link href={divisionLink(d)} className="font-semibold underline decoration-dotted">{t.name(d.red)} v {t.name(d.blue)}</Link><div className="text-xs text-muted">{d.date}</div>{d.fresh && <div className="text-xs font-semibold text-gold">{t("New in the last load")}</div>}</th>
                  <td className="py-2 pe-3 whitespace-nowrap">{divisionLabel(d.held, "male", t)}</td>
                  <td className="py-2 pe-3 whitespace-nowrap font-semibold text-gold">{divisionLabel(d.likely, "male", t)}</td>
                  <td className="py-2 pe-3 text-xs text-muted">{d.usual.map((u) => divisionLabel(u, "male", t)).join(", ")}</td>
                </tr>))}</tbody>
            </table>
          </ScrollRegion>
        </details>}
      </section>
    );
  };

  const summaryBox = (
    <nav aria-label={t("Sections of this page")} className="rounded-xl border border-line p-4">
      <h2 className="mb-2 text-xs uppercase tracking-widest text-muted">{t("On this page")}</h2>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">{summary.map((x) => <li key={x.id}><a href={`#${x.id}`} className="underline decoration-dotted hover:text-ink">{x.label}</a> <span className="text-muted">({x.n})</span></li>)}</ul>
      {(st0?.kept ?? 0) > 0 && <p className="mt-2 text-xs text-muted">{t("{n} rows were left out by the last run, kept as the site has them.", { n: st0!.kept! })}</p>}
    </nav>
  );

  return (
    <div className="space-y-6">
      {runBox}
      {summaryBox}
      <p className="text-sm text-muted">{t("Checked {when}: {n} corner retirements with a round; {w} described in words ({a} agree, {d} differ).", { when: r.at.slice(0, 16).replace("T", " ") + " UTC", n: r.checked, w: r.withText, a: r.agree, d: r.differ.length })}</p>
      <p className="text-xs text-muted">{t("Where the words came from: fighters' articles {f}, fights' own articles {g}, title-history lists {l}.", { f: r.bySource?.fighter ?? 0, g: r.bySource?.fight ?? 0, l: r.bySource?.list ?? 0 })}{r.bySource?.box ? " " + t("Fight articles' summary boxes: {n}.", { n: r.bySource.box }) : ""}{r.fetched ? " " + t("Fight articles fetched: {n} found, {m} titles Wikipedia does not have.", { n: r.fetched.found, m: r.fetched.missing }) : ""}</p>
      {r.articles && <p className="text-xs text-muted">{t("Fight articles held: {n}. Still to fetch: {l} linked from articles already read, then {g} guessed titles; each Monday fetches up to 500 found articles (which titles exist is asked 50 at a time first).", { n: r.articles.cached, l: r.articles.linkedLeft, g: r.articles.guessedLeft })}{r.articles.dropped ? " " + t("Guesses that could settle a question go first; {d} are no longer asked for, Wikipedia having had no article for the pair twice.", { d: r.articles.dropped }) : ""}{" " + t("Title fights with a question go first, then decisions without cards, then stoppages, then fights with no referee. To fetch more in one run, add --fetch-max 1500 to the server command (about 25 minutes; at most 2,000).")}</p>}
      {r.withdrawn && <p className="text-xs text-muted">{t("Withdrawn from the approval queue by this check, the readers no longer giving them: {f} fights, {s} judges' scores, {r} referees.", { f: r.withdrawn.fights, s: r.withdrawn.scores, r: r.withdrawn.referees })}</p>}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={onlyBox} onChange={(e) => setOnlyBox(e.target.checked)} />{t("Only what the fight articles' summary boxes say (the firmest source)")}</label>
      {all.length > 0 && <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-panel p-3 text-sm">
        <span>{t("{n} ticked", { n: chosen.length })}</span>
        <button type="button" disabled={busy || !chosen.length} onClick={() => void correctTicked()} className="rounded-xl border border-gold/60 bg-panel2 px-3 py-1.5 font-semibold disabled:opacity-50">{busy ? t("Correcting…") : t("Correct the ticked fights")}</button>
        <span className="text-xs text-muted">{t("Each ticked fight is corrected as its row says, citing its own article and sentence (cut to 300 characters around the name). Read the sentences first: the check reads words.")}</span>
      </div>}
      {r.recheck && r.recheck.length > 0 && <section className="space-y-2 rounded-xl border border-gold/50 p-4">
        <h2 className="font-display text-2xl font-bold uppercase">{t("Corrections to look at again")}</h2>
        <p className="text-sm text-muted">{t("These corrections were made from a fight article's summary box that seems to be another fight's: an undercard fight with no article of its own is sent to the main event's. Open each fight, check a second source and correct it again where it is wrong.")}</p>
        <ScrollRegion label={t("Corrections to look at again")}>
          <table className="w-full text-sm">
            <caption className="sr-only">{t("Corrections to look at again")}</caption>
            <thead><tr className="text-xs uppercase tracking-widest text-muted">
              <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Fight")}</th>
              <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Corrected to")}</th>
              <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Why it is listed")}</th>
            </tr></thead>
            <tbody>{r.recheck.map((x) => (
              <tr key={x.id} className="border-t border-line align-top">
                <th scope="row" className="py-2 pe-3 text-start font-normal"><Link href={`/bouts/${x.boutId}#correct`} className="font-semibold underline decoration-dotted">{t.name(x.red)} v {t.name(x.blue)}</Link><div className="text-xs text-muted">{x.date} · #{x.id}</div></th>
                <td className="py-2 pe-3 whitespace-nowrap" dir="ltr">{x.field}: {x.value}</td>
                <td className="py-2 pe-3"><span lang="en" dir="ltr">{x.why}</span><blockquote className="mt-1 border-s-2 border-gold/50 ps-3 text-ink/90">“{x.quote}”</blockquote>{x.url && <a href={x.url} target="_blank" rel="noopener noreferrer" className="text-xs text-muted underline decoration-dotted">{x.article}</a>}</td>
              </tr>
            ))}</tbody>
          </table>
        </ScrollRegion>
      </section>}
      <section id="sec-rtd" className="scroll-mt-24 space-y-2">
        <h2 className="font-display text-2xl font-bold uppercase">{t("Differ")}</h2>
        {keep(r.differ).length ? <>
          <p className="text-sm text-muted">{t("Read the sentence before correcting: the check reads words, and can misread a sentence that names more than one round.")}</p>
          {table(rtdRows(keep(r.differ)), t("Retirement rounds that differ"), true)}
        </> : <p className="text-sm text-muted">{t("None: every retirement described in words agrees with the site.")}</p>}
      </section>
      {r.agreed && keep(r.agreed).length > 0 && <section className="space-y-2">
        <h2 className="font-display text-2xl font-bold uppercase">{t("Agree")}</h2>
        {table(rtdRows(keep(r.agreed)), t("Retirement rounds that agree"), false)}
      </section>}
      {data.stoppage && methodSection(data.stoppage, "stop", t("KO or TKO"),
        t("A fighter counted out lost by KO; one the referee or the doctor stopped lost by TKO. Of {n} knockouts with an article, {w} are described in words next to the opponent's name: {a} agree, {d} differ. Most differences are fights the vendor's data calls KO that the articles say the referee stopped.", { n: data.stoppage.checked, w: data.stoppage.withText, a: data.stoppage.agree, d: data.stoppage.differ.length }),
        t("None: every knockout described in words agrees with the site."))}
      {data.stoppage?.dq && methodSection(data.stoppage.dq, "dq", t("Disqualifications"),
        t("Fights the articles say ended in a disqualification, beside the opponent's name or in the fight article's summary box, against how the site holds them: {w} described, {a} agree, {d} differ. Sentences about amateurs, trials, doping or a disqualification later undone are not read.", { w: data.stoppage.dq.withText, a: data.stoppage.dq.agree, d: data.stoppage.dq.differ.length }),
        t("None: every disqualification described agrees with the site."))}
      {data.stoppage?.box && methodSection(data.stoppage.box, "box", t("Winner and round"),
        t("What the fight articles' summary boxes say about who won, and the round a KO, TKO or disqualification ended in, against the site: {w} fights read, {a} agree, {d} differ. A corner retirement's round is the retirement check's above.", { w: data.stoppage.box.withText, a: data.stoppage.box.agree, d: data.stoppage.box.differ.length }),
        t("None: every summary box agrees with the site's winner and round."))}
      {onlySection}
      {data.stoppage?.setAside && setAsideSection(data.stoppage.setAside)}
      {namesSection}
      {data.stoppage?.titles && listSection(data.stoppage.titles, "titles", t("Titles on the line"),
        t("The belts a fight article's summary box says were at stake, against the one the site holds: {w} fights read, {a} agree, {d} listed. The site keeps one body per fight, so a fight is listed only when it holds none or one the box does not name. Ticking a row puts the box's words in as the fight's titles.", { w: data.stoppage.titles.withText, a: data.stoppage.titles.agree, d: data.stoppage.titles.differ.length }),
        t("None: every title the site holds is one the box names."))}
      {data.stoppage?.place && listSection(data.stoppage.place, "place", t("Venue and city"),
        t("Where the summary box says the fight took place, against the card: {w} fights read, {a} agree, {d} listed. A card is listed when it has no place, or its city is nowhere in the box (Las Vegas and Paradise, where the Strip's casinos stand, count as one). Ticking a row puts the box's venue, city and country on the whole card.", { w: data.stoppage.place.withText, a: data.stoppage.place.agree, d: data.stoppage.place.differ.length }),
        t("None: every card's city is in its fight article's box."))}
      {data.stoppage?.scores && listSection(data.stoppage.scores, "scores", t("Judges' scores"),
        t("Unanimous and majority decisions whose fight article gives the three scores, against the scores held: {w} compared, {a} agree, {d} differ (whichever fighter's score comes first). Decisions held without scores are proposed in the approval queue instead (Updates, judges' scores). The held scores are the vendor's official cards and are usually right: most differences have been the article's other cards (the press's, an undercard's). Listed only; correct a fight from its form after checking a second source.", { w: data.stoppage.scores.withText, a: data.stoppage.scores.agree, d: data.stoppage.scores.differ.length }),
        t("None: every set of scores held is the article's."))}
      {data.stoppage?.referee && listSection(data.stoppage.referee, "referee", t("Referee"),
        t("The referee the fight's own article names, against the one held: {w} compared, {a} agree, {d} differ. Fights held without a referee are proposed in the approval queue instead (Updates, referees). A different referee is listed only: look at the article.", { w: data.stoppage.referee.withText, a: data.stoppage.referee.agree, d: data.stoppage.referee.differ.length }),
        t("None: every referee held is the article's."))}
      {data.stoppage?.divisions && divisionSection(data.stoppage.divisions)}
      {overviewSection}
      {keptSection}
    </div>
  );
}

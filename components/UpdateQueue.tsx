"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "@/components/L";
import { useT } from "@/components/i18n";
import { api, useAccount } from "@/components/hooks/useAccount";
import { explain } from "@/lib/account-text";
import { MAX_TRIES, retryDelayMs, serverBusy } from "@/lib/review/busy";
import type { ProposalRow } from "@/lib/watch/proposals";
import type { Fit, TotalsSay } from "@/lib/watch/totals-say";
import { correctLink, HELD_NOTE } from "@/lib/watch/held";
import { METHOD_NAME, type Method } from "@/lib/methods";
import { UpdateGroups, fieldTitle } from "@/components/UpdateGroups";
import type { GroupView } from "@/lib/watch/groups";
import { kindTitle } from "@/components/kind-title";

type Status = "pending" | "approved" | "rejected" | "superseded";
interface SourceInfo { id: string; label: string; kind: string; terms: string }
interface Loaded { key: string; items: ProposalRow[]; total: number; kinds: Record<string, number>; counts: Record<string, number>; sources: SourceInfo[]; max: number }

/** Rows asked for at a time, and how many more "Show more" brings (round 356). */
const STEP = 100;
type Decide = (ids: number[], d: "approved" | "rejected", note: string, done: string) => void;

/**
 * Administrators' queue for changes that public sources seem to have made to data we hold. Nothing here is applied until an administrator approves it; approving writes
 * the change to the live data at once. A change that no longer fits what is held is refused and stays here until the next check replaces it.
 */
export function UpdateQueue() {
  const t = useT();
  const me = useAccount();
  const [status, setStatus] = useState<Status>("pending");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"groups" | "list">("groups");
  const [focus, setFocus] = useState<GroupView | null>(null);
  const isAdmin = me?.role === "admin";
  // round 356: the group and the search are applied by the server to every row, not to the first 500 here; the groups view needs the counts alone
  const [find, setFind] = useState(""), [q, setQ] = useState("");
  const [size, setSize] = useState(STEP);
  const listed = status !== "pending" || mode === "list" || !!focus;
  const key = new URLSearchParams({ status, ...(listed && focus ? { group: focus.key } : {}), ...(listed && q ? { q } : {}), ...(listed ? {} : { view: "counts" }) }).toString();
  const url = `/api/review/updates?${key}&limit=${listed ? size : 0}`;
  const data = loaded?.key === key ? loaded : null;

  // round 248: a busy server is tried again after a pause (see lib/review/busy.ts) instead of showing an empty list
  const tries = useRef(0), retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), again = useRef<() => void>(() => {}), asked = useRef(0);
  const load = useCallback(() => {
    clearTimeout(retry.current);
    const n = ++asked.current; // an answer to an older question never replaces a newer one
    void api<Omit<Loaded, "key">>(url, "GET").then((r) => {
      if (n !== asked.current) return;
      if (!r.ok && serverBusy(r) && ++tries.current < MAX_TRIES) { setMsg(t("The server is busy. Trying again in a moment…")); retry.current = setTimeout(() => again.current(), retryDelayMs(tries.current)); return; }
      tries.current = 0;
      if (r.ok) { setLoaded({ key, ...r.data }); setMsg((m) => (m === t("The server is busy. Trying again in a moment…") ? "" : m)); } else { setLoaded({ key, items: [], total: 0, kinds: {}, counts: {}, sources: [], max: 50 }); setMsg(serverBusy(r) ? t("The server has been busy for a long while. Reload the page in a few minutes.") : explain(t, r.data.error)); }
    });
  }, [t, key, url]);
  useEffect(() => { again.current = load; if (isAdmin) load(); return () => clearTimeout(retry.current); }, [isAdmin, load]);

  if (me === undefined) return <p className="text-sm text-muted">{t("Loading…")}</p>;
  if (!me || !isAdmin) return <div className="card p-6"><p className="text-muted">{me ? t("Only administrators can decide on source updates.") : t("Sign in as an administrator to decide on source updates.")}</p>{!me && <p className="mt-3"><Link href="/account" className="underline decoration-dotted hover:text-ink">{t("Sign in")}</Link></p>}</div>;

  async function decide(ids: number[], decision: "approved" | "rejected", note: string, done: string) {
    setBusy(true); setMsg("");
    const r = await api<{ approved: number; rejected: number; results: { id: number; ok: boolean; error?: string }[]; showsSoon?: boolean }>("/api/review/updates", "POST", { ids, decision, note });
    setBusy(false);
    // round 248: busy is not a refusal: the decision may have been written before the answer was lost, so it is not sent again and the list is read again in a moment
    if (!r.ok && serverBusy(r)) { setMsg(t("The server is busy and its answer did not come back. Your decision may already have gone through: the list is read again when the server answers.")); tries.current = 0; retry.current = setTimeout(() => again.current(), retryDelayMs(1)); return; }
    if (!r.ok) { setMsg(explain(t, r.data.error)); return; }
    const failed = (r.data.results ?? []).filter((x) => !x.ok);
    const soon = r.data.showsSoon ? ` ${t("The pages show it within a few minutes.")}` : "";
    setMsg(failed.length ? `${t("Done for {done} of {all}.", { done: ids.length - failed.length, all: ids.length })} ${[...new Set(failed.map((f) => explain(t, f.error)))].join(" ")}${soon}` : `${ids.length === 1 ? `${t("No. {n}", { n: ids[0] })}: ` : ""}${done}${soon}`);
    again.current();
  }

  // round 251 (option 2): write the other article's version of a disputed fight instead of the row's
  async function other(id: number) {
    setBusy(true); setMsg("");
    const r = await api<{ otherRow: number | null }>("/api/review/updates/other", "POST", { id });
    setBusy(false);
    if (!r.ok) { setMsg(serverBusy(r) ? t("The server is busy. Trying again in a moment…") : explain(t, r.data.error)); again.current(); return; }
    setMsg(`${t("No. {n}", { n: id })}: ${t("The other article's version is written; this row is closed.")} ${t("The pages show it within a few minutes.")}`);
    again.current();
  }

  // round 250 (option 4): checked and found unsourced: it stays waiting, in its group's checked part; null unmarks
  async function check(id: number, note: string | null) {
    setBusy(true); setMsg("");
    const r = await api<{ changed: number }>("/api/review/updates/checked", "POST", note === null ? { ids: [id], undo: true } : { ids: [id], note });
    setBusy(false);
    if (!r.ok) { setMsg(serverBusy(r) ? t("The server is busy. Trying again in a moment…") : explain(t, r.data.error)); return; }
    setMsg(note === null ? t("Back among the ones to decide.") : t("Marked as checked: it waits in the group's checked part."));
    again.current();
  }

  const tabs: [Status, string][] = [["pending", t("Waiting")], ["approved", t("Approved")], ["rejected", t("Not accepted")], ["superseded", t("No longer true")]];
  const items = data?.items ?? [], counts = data?.counts ?? loaded?.counts;
  const groups = [...new Set(items.map((i) => `${i.source}|${i.kind}`))].map((g) => ({ g, rows: items.filter((i) => `${i.source}|${i.kind}` === g) }));
  return (
    <div className="space-y-5">
      <div role="group" aria-label={t("Show")} className="flex flex-wrap gap-2 text-sm">
        {tabs.map(([k, text]) => <button key={k} aria-pressed={status === k} onClick={() => { setStatus(k); setMsg(""); setFocus(null); setSize(STEP); setFind(""); setQ(""); }} className={`rounded-full border px-3 py-1 ${status === k ? "border-gold/60 bg-gold/10 text-ink" : "border-line text-muted hover:text-ink"}`}>{text}{counts ? ` (${counts[k] ?? 0})` : ""}</button>)}
      </div>
      <form role="search" className="flex flex-wrap items-end gap-2 text-sm" onSubmit={(e) => { e.preventDefault(); setMsg(""); setSize(STEP); setQ(find.trim()); if (find.trim()) setMode("list"); }}>
        <div className="min-w-[14rem] flex-1">
          <label htmlFor="uq-find" className="mb-1 block text-xs uppercase tracking-widest text-muted">{t("Find an update by a name, a date or its number")}</label>
          <input id="uq-find" type="search" value={find} onChange={(e) => setFind(e.target.value)} maxLength={200} autoComplete="off" spellCheck={false} className="w-full rounded-xl border border-line bg-panel2 px-3 py-2 outline-none focus:border-gold/60" />
        </div>
        <button type="submit" className="rounded-xl border border-line bg-panel2 px-4 py-2 hover:border-white/30">{t("Search")}</button>
        {q && <button type="button" className="rounded-xl border border-line bg-panel2 px-4 py-2 hover:border-white/30" onClick={() => { setFind(""); setQ(""); setSize(STEP); }}>{t("Clear")}</button>}
      </form>
      {status === "pending" && (
        <div role="group" aria-label={t("View")} className="flex flex-wrap items-center gap-2 text-xs">
          <button aria-pressed={mode === "groups" && !focus} onClick={() => { setMode("groups"); setFocus(null); setFind(""); setQ(""); setSize(STEP); }} className={`rounded-full border px-2.5 py-0.5 ${mode === "groups" && !focus ? "border-gold/60 bg-gold/10 text-ink" : "border-line text-muted hover:text-ink"}`}>{t("By group")}</button>
          <button aria-pressed={mode === "list" || !!focus} onClick={() => { setMode("list"); setFocus(null); setSize(STEP); }} className={`rounded-full border px-2.5 py-0.5 ${mode === "list" || focus ? "border-gold/60 bg-gold/10 text-ink" : "border-line text-muted hover:text-ink"}`}>{t("One by one")}</button>
          {focus && <span className="text-muted">{fieldTitle(t, focus.kind, focus.field, focus.source)} · <button className="underline decoration-dotted hover:text-ink" onClick={() => { setFocus(null); setMode("groups"); setFind(""); setQ(""); setSize(STEP); }}>{t("Back to the groups")}</button></span>}
        </div>
      )}
      {status === "pending" && mode === "groups" && !focus ? (
        <UpdateGroups onFocus={(g) => { setFocus(g); setMode("list"); setSize(STEP); }} onChanged={() => again.current()} setMsg={setMsg} busy={busy} setBusy={setBusy} />
      ) : data === null ? <p className="text-sm text-muted">{t("Loading…")}</p> : items.length === 0 ? <p className="text-sm text-muted">{q ? t("Nothing matches that.") : status === "pending" ? t("Nothing is waiting.") : t("Nothing here yet.")}</p> : (
        <div className="space-y-8">
          {groups.map(({ g, rows }) => {
            const src = data.sources.find((s) => s.id === rows[0].source);
            return <Group key={g} rows={rows} total={data.kinds[g] ?? rows.length} source={src} max={data.max} pending={status === "pending"} busy={busy} decide={decide} check={check} other={other} />;
          })}
          {items.length < data.total && (
            <p className="flex flex-wrap items-center gap-3 text-sm text-muted">{t("Showing {n} of {all}.", { n: items.length, all: data.total })}
              {size < 1000 ? <button className="rounded-xl border border-line bg-panel2 px-4 py-2 text-ink hover:border-white/30 disabled:opacity-60" disabled={busy} onClick={() => setSize(size + STEP)}>{t("Show more")}</button> : t("Search to reach the rest.")}</p>
          )}
        </div>
      )}
      {/* round 356: at the foot of the window, wherever the list is scrolled to: at the top of the page nobody far down a long list saw that a decision was refused */}
      <div className="pointer-events-none sticky bottom-4 z-20">
        <p role="status" aria-live="polite" className={msg ? "pointer-events-auto rounded-xl border border-gold/60 bg-panel p-3 text-sm text-ink shadow-lg" : "sr-only"}>{msg}</p>
      </div>
    </div>
  );
}

type PhotoEv = { picture?: string; pageUrl?: string; nameRead?: string; headline?: string | null; kind?: string; doubts?: string[] };
/** Round 239: the picture itself, the name the page gave it, and where it was found. */
function PhotoEvidence({ ev, t }: { ev: PhotoEv; t: ReturnType<typeof useT> }) {
  const ok = !!ev.picture && /^\/api\/fighter-photo\/[a-f0-9]{16}\.webp$/.test(ev.picture);
  return (
    <div className="flex gap-4 text-xs text-muted">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {ok && <img src={ev.picture} alt="" width={120} height={150} className="h-[150px] w-[120px] rounded-xl object-cover object-top" />}
      <div className="space-y-1">
        {/* round 273: why it waited instead of going on by itself (lib/photos/web.ts pictureDoubts, written in English by the run) */}
        {ev.doubts?.length ? <p className="text-gold">{t("Waiting for a look:")} <span dir="ltr" lang="en">{ev.doubts.join("; ")}</span></p> : null}
        {ev.nameRead && <p>{t("Named on the page as")} <span dir="ltr" lang="en">{ev.nameRead}</span></p>}
        {ev.headline && <p dir="ltr" lang="en" className="[overflow-wrap:anywhere]">{ev.headline}</p>}
        {ev.pageUrl && /^https:\/\//.test(ev.pageUrl) && <p>{t("Read on")} <a href={ev.pageUrl} target="_blank" rel="noopener noreferrer nofollow" className="underline decoration-dotted hover:text-gold" dir="ltr" lang="en">{new URL(ev.pageUrl).hostname.replace(/^www\./, "")}</a></p>}
        <p>{t("Not licensed: the picture belongs to the site that published it. Approve it only if it shows this fighter alone.")}</p>
      </div>
    </div>
  );
}

type ScheduledEv = { lines?: string[]; urls?: string[]; spelled?: string[]; corroboration?: string; newFighter?: { name: string; opponent: string } };
/** Round 238: where a coming fight was read, and any name read as one of ours spelled differently. */
function ScheduledEvidence({ ev, t }: { ev: ScheduledEv; t: ReturnType<typeof useT> }) {
  return (
    <div className="space-y-1 text-xs text-muted">
      {(ev.lines ?? []).map((l) => <p key={l} dir="ltr" lang="en" className="[overflow-wrap:anywhere]">{l}</p>)}
      {(ev.spelled ?? []).map((l) => <p key={l} className="text-gold" dir="ltr" lang="en">{l}</p>)}
      {ev.newFighter && <p className="text-gold">{t("New fighter profile: {name} (against {opponent})", { name: ev.newFighter.name, opponent: ev.newFighter.opponent })}</p>}
      <p>{t("Read on")} {(ev.urls ?? []).map((u, i) => <span key={u}>{i ? " · " : ""}<a href={/^https:\/\//.test(u) ? u : "#"} target="_blank" rel="noopener noreferrer nofollow" className="underline decoration-dotted hover:text-gold" dir="ltr" lang="en">{new URL(u).hostname.replace(/^www\./, "")}</a></span>)} · {t("A coming fight, with no result: it is taken away when the vendor brings it, or three days after its date.")}</p>
    </div>
  );
}


function Group({ rows, total, source, max, pending, busy, decide, check, other }: { rows: ProposalRow[]; total: number; source?: SourceInfo; max: number; pending: boolean; busy: boolean; decide: Decide; check: (id: number, note: string | null) => void; other: (id: number) => void }) {
  const t = useT();
  const [confirm, setConfirm] = useState(false);
  const shown = rows.slice(0, max);
  return (
    <section aria-labelledby={`g-${rows[0].id}`} className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id={`g-${rows[0].id}`} className="font-display text-2xl font-bold">{rows[0].source === "wikidata:boxers" ? t("Hall of Famers and world champions we do not hold, from Wikidata (a new fighter is written)") : rows[0].source === "wikipedia:history" ? t("Fights on nights we hold no card for, from Wikipedia records (a new card is written)") : kindTitle(t, rows[0].kind)} <span className="text-muted">({total})</span></h2>
          {source && <p className="text-xs text-muted">{source.label} · {source.terms}</p>}
        </div>
        {/* both versions of a disputed fight are in the list, so never all at once (as in the groups view, round 245) */}
        {pending && rows.length > 1 && !rows.some((r) => (r.evidence as { disputed?: unknown } | null)?.disputed) && (confirm ? (
          <div className="flex items-center gap-2 text-sm">
            <span>{t("Approve {n} changes?", { n: shown.length })}</span>
            <button className="rounded-xl bg-red-btn px-4 py-2 font-bold text-white hover:brightness-90 disabled:opacity-60" disabled={busy} onClick={() => { setConfirm(false); decide(shown.map((r) => r.id), "approved", "", t("Approved.")); }}>{t("Yes, approve")}</button>
            <button className="rounded-xl border border-line bg-panel2 px-4 py-2 hover:border-white/30" onClick={() => setConfirm(false)}>{t("Cancel")}</button>
          </div>
        ) : <button className="rounded-xl border border-line bg-panel2 px-4 py-2 text-sm hover:border-white/30 disabled:opacity-60" disabled={busy} onClick={() => setConfirm(true)}>{total > shown.length ? t("Approve the first {n}", { n: shown.length }) : t("Approve all {n}", { n: rows.length })}</button>)}
      </div>
      <ul className="space-y-4">{rows.map((r) => <Item key={r.id} r={r} pending={pending} busy={busy} decide={decide} check={check} other={other} />)}</ul>
    </section>
  );
}

const KNOWN = ["name", "status", "start", "end", "current", "wonVs", "defences", "endNote"];
function fieldLabel(t: ReturnType<typeof useT>, k: string): string {
  switch (k) {
    case "name": return t("Holder");
    case "status": return t("Kind of champion");
    case "start": return t("Reign began");
    case "end": return t("Reign ended");
    case "current": return t("Current champion");
    case "wonVs": return t("Won it from");
    case "defences": return t("Defences");
    default: return t("How it ended");
  }
}

function Item({ r, pending, busy, decide, check, other }: { r: ProposalRow; pending: boolean; busy: boolean; decide: Decide; check: (id: number, note: string | null) => void; other: (id: number) => void }) {
  const t = useT();
  const [note, setNote] = useState("");
  // round 356: a missing note is said at the field itself, and nothing is sent
  const [missing, setMissing] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const withNote = (go: () => void) => { if (note.trim()) { setMissing(false); go(); } else { setMissing(true); field.current?.focus(); } };
  const ev = (r.evidence ?? {}) as { url?: string; site?: string; sources?: { site: string; url: string }[]; page?: string; revision?: string; seen?: string; held?: string; quote?: string; divisionFrom?: string; corroboration?: string; roundsQuote?: string; notes?: string; vendor?: { outcome?: string | null }; others?: { lang: string; url: string; agrees: boolean; says: string | null }[] };
  const old = (r.old ?? {}) as Record<string, unknown>, now = (r.new ?? {}) as Record<string, unknown>;
  // round 265 (the owner's options 2 and 3): the other Wikipedias' fight articles read for this proposal, each linked, agreeing or not
  const langName = (l: string) => (l === "es" ? t("Spanish Wikipedia") : l === "de" ? t("German Wikipedia") : l === "fr" ? t("French Wikipedia") : l === "it" ? t("Italian Wikipedia") : l === "pt" ? t("Portuguese Wikipedia") : l);
  const otherLinks = (os?: { lang: string; url: string; agrees: boolean; says: string | null }[]) => (os?.length ? <> · {os.map((o, i) => <span key={o.lang}>{i ? ", " : ""}<a href={/^https:\/\//.test(o.url) ? o.url : "#"} target="_blank" rel="noopener noreferrer nofollow" lang={o.lang} className="underline decoration-dotted hover:text-gold">{langName(o.lang)}</a>: {o.agrees ? t("agrees") : t("gives {x}", { x: o.says ?? "?" })}</span>)}</> : null);
  const show = (v: unknown) => (v === null || v === undefined || v === "" ? "–" : v === true ? t("Yes") : v === false ? t("No") : String(v));
  const record = (o: Record<string, unknown>) => { const w = o.vendor_wins, l = o.vendor_losses, d = o.vendor_draws; return [w, l, d].every((x) => x === undefined) ? "–" : `${w ?? "?"}-${l ?? "?"}-${d ?? "?"}${o.vendor_ko_wins !== undefined ? ` (${o.vendor_ko_wins} KO)` : ""}`; };
  type V = { k: string; label: string; o: string; n: string };
  let view: V[];
  if (r.kind === "field_change") {
    const col = Object.keys(now)[0] ?? "", sh = (r.evidence as { shown?: { old: string | null; new: string | null } } | null)?.shown;
    view = [{ k: col, label: col, o: show(sh ? sh.old : old[col]), n: show(sh ? sh.new : now[col]) }];
  } else if (r.kind === "result_change") {
    const e = (r.evidence ?? {}) as { shown?: { old: string; new: string }; totals?: { name: string; old: Record<string, unknown>; new: Record<string, unknown> }[] };
    view = [{ k: "result", label: t("Result"), o: e.shown?.old ?? "–", n: e.shown?.new ?? "–" },
      ...["round_time", "vendor_scores", "kd_red", "kd_blue", "status"].filter((c) => c in now && old[c] !== now[c]).map((c) => ({ k: c, label: c, o: show(old[c]), n: show(now[c]) })),
      ...(e.totals ?? []).map((x) => ({ k: `t-${x.name}`, label: `${x.name}: ${t("Career totals")}`, o: record(x.old), n: record(x.new) }))];
  } else if (r.kind === "fight_added") {
    view = [{ k: "winner", label: t("Winner"), o: "–", n: now.winner ? String(now.winner) : t("No winner (draw or no contest)") }, { k: "method", label: t("Method"), o: "–", n: show(now.method) },
      { k: "round", label: t("Ended in round"), o: "–", n: show(now.endRound) }, { k: "rounds", label: t("Scheduled rounds"), o: "–", n: show(now.rounds) }, { k: "division", label: t("Division"), o: "–", n: show(now.division) },
      ...(now.card ? [{ k: "card", label: t("New card"), o: "–", n: show(now.card) }] : [])];
  } else if (r.kind === "scores_added") {
    // round 256 (option 3): the three judges' scores from the fight's own article
    view = [{ k: "scores", label: t("Judges' scores (red's first)"), o: "–", n: Array.isArray(now.scores) ? (now.scores as string[]).join(", ") : "–" }];
  } else if (r.kind === "referee_added") {
    // round 257 (option 5): the referee from the fight's own article
    view = [{ k: "referee", label: t("Referee"), o: "–", n: show(now.referee) }];
  } else if (r.kind === "photo_found") {
    // round 239: a picture for a fighter with none
    view = [{ k: "from", label: t("Source"), o: "–", n: show(now.from) }];
  } else if (r.kind === "fight_scheduled") {
    // round 238: a coming fight from the online schedules
    view = [{ k: "date", label: t("Date"), o: "–", n: show(now.date) }, { k: "card", label: t("Card"), o: "–", n: show(now.card) }, { k: "venue", label: t("Venue"), o: "–", n: show(now.venue) },
      { k: "division", label: t("Division"), o: "–", n: show(now.division) }, { k: "rounds", label: t("Scheduled rounds"), o: "–", n: show(now.rounds) }];
  } else if (r.kind === "boxer_linked") {
    // round 237: a fighter we hold, linked to the Wikidata person they are
    const ev = (r.evidence ?? {}) as { held?: string; why?: string[] };
    view = [{ k: "held", label: t("Our fighter"), o: show(ev.held), n: show(now.name) }, { k: "born", label: t("Born"), o: "–", n: show(now.born) },
      { k: "item", label: t("Wikidata"), o: "–", n: show(now.wikidata) }, { k: "why", label: t("Why"), o: "–", n: (ev.why ?? []).join("; ") || "–" }];
  } else if (r.kind === "boxer_added") {
    // round 235: a fighter we do not hold, from Wikidata
    view = [{ k: "name", label: t("Name"), o: "–", n: show(now.name) }, { k: "sex", label: t("Sex"), o: "–", n: now.sex === "female" ? t("Female") : t("Male") },
      { k: "born", label: t("Born"), o: "–", n: show(now.birthDate ?? now.birthYear) }, { k: "country", label: t("Country"), o: "–", n: show(now.country) },
      { k: "why", label: t("Why"), o: "–", n: ((r.evidence as { why?: string[] } | null)?.why ?? []).join("; ") || "–" }];
  } else if (r.kind.startsWith("result_set")) {
    view = [{ k: "method", label: t("Method"), o: show(old.method), n: show(now.method) }, { k: "winner", label: t("Winner"), o: show(old.winner), n: now.winner ? String(now.winner) : t("No winner (draw or no contest)") }, { k: "round", label: t("Ended in round"), o: show(old.endRound), n: show(now.endRound) }];
  } else if (r.kind === "team_dated" || r.kind === "team_ended") {
    view = [{ k: "name", label: t("Trainer"), o: "–", n: show(now.name) }, { k: "date", label: r.kind === "team_dated" ? t("From about") : t("Until about"), o: "–", n: show(now.date) }];
  } else if (r.kind === "team_added") {
    view = [{ k: "role", label: t("Role"), o: "–", n: show(now.role === "head_trainer" ? t("Trainer") : now.role === "manager" ? t("Manager") : now.role === "gym" ? t("Gym") : t("Promoter")) }, { k: "name", label: t("Name"), o: "–", n: show(now.name) }];
  } else if (r.kind === "list_change") {
    const names = (rows: unknown) => (Array.isArray(rows) ? (rows as { kind: string; rank: number | null; who?: string | null; name?: string | null; vacant?: number }[]) : []);
    const fmt = (rows: unknown, kind: string) => names(rows).filter((x) => x.kind === kind).map((x) => (x.vacant ? t("Vacant") : `${kind === "contender" && x.rank ? `${x.rank}. ` : ""}${x.who ?? x.name ?? "?"}`)).join(", ") || "–";
    view = [{ k: "champion", label: t("Champion"), o: fmt(old.rows, "champion"), n: fmt(now.rows, "champion") }, { k: "contenders", label: t("Contenders"), o: fmt(old.rows, "contender"), n: fmt(now.rows, "contender") }];
  } else {
    const fields = [...new Set([...Object.keys(old), ...Object.keys(now)])].filter((k) => KNOWN.includes(k));
    view = fields.map((k) => ({ k, label: fieldLabel(t, k), o: r.kind === "reign_added" ? "–" : show(old[k]), n: r.kind === "reign_removed" ? t("Not on the page") : show(now[k]) }));
  }
  const wiki = r.source.startsWith("wikipedia:") && ev.page;
  const btn = "rounded-xl border border-line bg-panel2 px-4 py-2 transition hover:border-white/30 disabled:opacity-60";
  return (
    <li className="card space-y-3 p-5 text-sm">
      <p className="text-xs text-muted">{t("No. {n}", { n: r.id })}</p>
      <div {...(r.kind.startsWith("result_set") || r.kind === "fight_added" || r.kind.startsWith("team_") ? { lang: "en", dir: "ltr" as const } : {})} className="font-display text-xl font-bold">{r.kind === "reign_changed" ? r.label.split(": ").slice(0, -1).join(": ") : r.label}</div>
      <table className="w-full text-start">
        <caption className="sr-only">{r.label}</caption>
        <thead><tr className="text-xs uppercase tracking-widest text-muted"><th scope="col" className="py-1 pe-3 text-start font-normal">{t("Detail")}</th><th scope="col" className="py-1 pe-3 text-start font-normal">{t("Held now")}</th><th scope="col" className="py-1 text-start font-normal">{t("Source says")}</th></tr></thead>
        <tbody>
          {view.map((v) => <tr key={v.k} className="border-t border-line"><th scope="row" className="py-1 pe-3 text-start font-normal text-muted">{v.label}</th><td className="py-1 pe-3 [overflow-wrap:anywhere]">{v.o}</td><td className="py-1 font-semibold [overflow-wrap:anywhere]">{v.n}</td></tr>)}
        </tbody>
      </table>
      {r.source === "news:team" && ev.url ? <p className="text-muted">{t("Read on")} <a href={/^https:\/\//.test(ev.url) ? ev.url : "#"} target="_blank" rel="noopener noreferrer nofollow" className="underline decoration-dotted hover:text-gold" dir="ltr" lang="en">{ev.site ?? ev.url}</a></p> : null}
      {r.source === "news:results" && ev.sources?.length ? <p className="text-muted">{t("Read on")} {ev.sources.map((x, i) => <span key={x.url}>{i ? " · " : ""}<a href={/^https:\/\//.test(x.url) ? x.url : "#"} target="_blank" rel="noopener noreferrer nofollow" className="underline decoration-dotted hover:text-gold" dir="ltr" lang="en">{x.site}</a></span>)}</p> : null}
      {wiki && <p className="text-muted">{t("Read on")} <a href={`https://en.wikipedia.org/wiki/${encodeURIComponent(ev.page!)}`} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted hover:text-gold">{ev.page!.replace(/_/g, " ")}</a>{ev.revision && <> · <a href={`https://en.wikipedia.org/w/index.php?oldid=${encodeURIComponent(ev.revision)}`} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted hover:text-gold">{t("revision {n}", { n: ev.revision })}</a></>}</p>}
      {(r.kind === "team_dated" || r.kind === "team_ended") && ev.quote && <p className="text-xs text-muted"><span dir="ltr" lang="en" className="[overflow-wrap:anywhere]">{ev.quote}</span> · {t("The date is the story's: the change happened on or a few days before it. Approve it only if the sentence says this fighter and this trainer.")}</p>}
      {r.kind === "team_added" && ev.quote && <p className="text-xs text-muted"><span dir="ltr" lang="en" className="[overflow-wrap:anywhere]">{ev.quote}</span> · {t("Read from a sentence of the fighter's own article, which can be about someone else (an opponent's trainer, a former one): approve it only if the sentence says it.")}</p>}
      {r.kind === "referee_added" && ev.quote && <p className="text-xs text-muted"><span dir="ltr" lang="en" className="[overflow-wrap:anywhere]">{ev.quote}</span> · {ev.corroboration === "another Wikipedia agrees" ? t("The fight's own Wikipedia article, and the same fight's article in another language naming the same referee.") : t("Single unofficial source: the fight's own Wikipedia article. Check the referee is this fight's before approving.")}{otherLinks(ev.others)}</p>}
      {r.kind === "scores_added" && ev.quote && <p className="text-xs text-muted"><span dir="ltr" lang="en" className="[overflow-wrap:anywhere]">{ev.quote}</span> · {ev.corroboration === "another Wikipedia agrees" ? t("The fight's own Wikipedia article, and the same fight's article in another language giving the same three scores.") : t("Single unofficial source: the fight's own Wikipedia article. Check the scores are this fight's before approving.")}{otherLinks(ev.others)}</p>}
      {r.kind === "photo_found" && <PhotoEvidence ev={ev as PhotoEv} t={t} />}
      {r.kind === "fight_scheduled" && <ScheduledEvidence ev={ev as ScheduledEv} t={t} />}
      {r.kind === "fight_added" && ev.quote && <p className="text-xs text-muted"><span dir="ltr" lang="en" className="[overflow-wrap:anywhere]">{ev.quote}</span> · {ev.corroboration === "both fighters' articles agree" ? t("Both fighters' Wikipedia articles tell this fight the same way.") : ev.corroboration === "the fight's own article only (the distance from its text)" ? <>{t("Single unofficial source: the fight's own Wikipedia article, with no fighter's record row giving the scheduled rounds; the distance comes from the article's own words.")}{ev.roundsQuote ? <> <q dir="ltr" lang="en" className="[overflow-wrap:anywhere]">{ev.roundsQuote}</q></> : null}</> : ev.corroboration === "the fight's own article and a fighter's record agree" ? t("The fight's own Wikipedia article, and a fighter's record table agreeing on the winner and round (the scheduled rounds come from the record). The fight is added on a new card and counted in both records once approved.") : t("Single unofficial source: one fighter's Wikipedia article. The fight is added to the card and counted in both records once approved.")} {(ev.divisionFrom === "title note" ? t("The division is the one the title in the article's notes is at.") : ev.divisionFrom === "the article's box (titles)" ? t("The division is the one the titles in the article's summary box are at.") : ev.divisionFrom === "both fighters' weights in the article's box" ? t("The division is the one both fighters' weights in the article's summary box fall in.") : ev.divisionFrom === "heavier neighbour" ? t("The two fighters' nearest held fights are in neighbouring divisions; the heavier is used, as for the vendor's catchweight fights.") : t("The division is the one both fighters' nearest held fights are in."))}</p>}
      {r.kind === "fight_added" && ((ev as { apply?: { titles?: { name: string; title: string }[] } }).apply?.titles ?? []).map((x) => <p key={x.title} className="text-xs text-muted">{t("Approving also stores {title} as {name}'s Wikipedia article: it was found by the name, not taken from a stored link.", { title: x.title.replace(/_/g, " "), name: t.name(x.name) })}</p>)}
      {r.kind.startsWith("result_set") && ev.quote && <p className="text-xs text-muted"><span dir="ltr" lang="en" className="[overflow-wrap:anywhere]">{ev.quote}</span>{ev.corroboration && <> · {t("Single unofficial source: a result is the commission's or the sanctioning body's to state, so approve it only if you can check it.")}</>}{ev.notes && <> · <span dir="ltr" lang="en">{ev.notes}</span></>}{ev.vendor?.outcome && <> · {t("The vendor's own copy says: {outcome}", { outcome: ev.vendor.outcome })}</>}</p>}
      <p className="text-xs text-muted">{t("First seen {date}", { date: r.firstSeen.slice(0, 10) })}{r.lastSeen !== r.firstSeen ? ` · ${t("last seen {date}", { date: r.lastSeen.slice(0, 10) })}` : ""}</p>
      {/* round 251 (the owner's option 3): the weekly re-check found a source that settles a row once checked and found unsourced */}
      {(ev as { recheck?: { at: string; origin: string; url: string; quote: string; says: { method: string; endRound: number | null; rounds: number | null }; supports: "this" | "other"; also?: string[] } }).recheck && (() => {
        const f = (ev as { recheck: { at: string; origin: string; url: string; quote: string; says: { method: string; endRound: number | null; rounds: number | null }; supports: "this" | "other"; also?: string[] } }).recheck;
        return (
          <p className="rounded-lg border border-gold/40 bg-panel2 px-3 py-2 text-xs text-muted">
            {t("Looked at again on {date}:", { date: f.at.slice(0, 10) })}{" "}
            <a href={/^https:\/\//.test(f.url) ? f.url : "#"} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted hover:text-gold" dir="ltr" lang="en">{f.origin}</a>{" "}
            <span dir="ltr" lang="en">{`${f.says.method}${f.says.endRound ? ` R${f.says.endRound}` : ""}${f.says.rounds ? ` / ${f.says.rounds}` : ""}`}</span>
            {" · "}{f.supports === "this" ? t("it agrees with this row's version") : t("it agrees with the other article's version")}
            {f.also?.length ? <>{" · "}{t("so do:")} <span dir="ltr" lang="en">{f.also.join(", ")}</span></> : null}
            {f.quote && <> · <span dir="ltr" lang="en" className="[overflow-wrap:anywhere]">{f.quote}</span></>}
          </p>
        );
      })()}
      {/* round 251 (the owner's option 1): the fight is already on the site; the same: close it; different: correct the held fight instead */}
      {pending && r.held && (
        <p className="rounded-lg border border-gold/40 bg-panel2 px-3 py-2 text-xs text-muted">
          {r.held.same ? t("Already on the site, exactly as this row says:") : t("Already on the site, told differently:")}{" "}
          <Link href={`/bouts/${r.held.boutId}`} className="underline decoration-dotted hover:text-gold"><span dir="ltr" lang="en">{`${r.held.method ? t(METHOD_NAME[r.held.method as Method] ?? r.held.method) : "–"}${r.held.endRound ? ` R${r.held.endRound}` : ""}${r.held.rounds ? ` / ${r.held.rounds}` : ""}`}</span> · {r.held.date}</Link>
          {!r.held.same && <> · {t("differs in: {fields}", { fields: r.held.differs.map((d) => (d === "result" ? t("Result") : d === "method" ? t("Method") : d === "endRound" ? t("Ended in round") : t("Scheduled rounds"))).join(", ") })}</>}
        </p>
      )}
      {r.checked && <p className="rounded-lg border border-line bg-panel2 px-3 py-2 text-xs text-muted">{t("Checked by {name} on {date}: {note}", { name: r.checked.by ?? "?", date: (r.checked.at ?? "").slice(0, 10), note: r.checked.note })}</p>}
      {pending && r.totals && <TotalsLine say={r.totals} t={t} />}
      {pending ? (
        <div className="flex flex-wrap items-end gap-3 border-t border-line pt-3">
          {!r.held && <button className="rounded-xl bg-red-btn px-4 py-2 font-bold text-white hover:brightness-90 disabled:opacity-60" disabled={busy} onClick={() => decide([r.id], "approved", note, t("Approved."))}>{t("Approve")}</button>}
          <div className="min-w-[12rem] flex-1">
            <label htmlFor={`un-${r.id}`} className="mb-1 block text-xs uppercase tracking-widest text-muted">{t("Note (needed to reject or to mark checked)")}</label>
            <input ref={field} id={`un-${r.id}`} value={note} onChange={(e) => { setNote(e.target.value); setMissing(false); }} maxLength={500} aria-invalid={missing || undefined} aria-describedby={missing ? `um-${r.id}` : undefined} className={`w-full rounded-xl border bg-panel2 px-3 py-2 outline-none ${missing ? "border-red" : "border-line focus:border-gold/60"}`} />
            {missing && <p id={`um-${r.id}`} role="alert" className="mt-1 font-semibold text-ink">{t("Nothing was saved: write a note here first, then press the button again.")}</p>}
          </div>
          <button className={`${btn} hover:!border-red/60`} disabled={busy} onClick={() => withNote(() => decide([r.id], "rejected", note, t("Not accepted. It will not be raised again unless the source says something different.")))}>{t("Reject")}</button>
          {r.held?.same && <button className={btn} disabled={busy} onClick={() => decide([r.id], "rejected", HELD_NOTE, t("Closed: that fight is already on the site."))}>{t("Reject: already held")}</button>}
          {r.held && !r.held.same && <Link href={correctLink(r.held, ev)} className={btn}>{t("Correct the held fight instead")}</Link>}
          {!r.held && !!(ev as { disputed?: unknown }).disputed && <button className={btn} disabled={busy} onClick={() => other(r.id)} title={t("Writes the version the other fighter's article gives, and closes this row")}>{t("Approve the other article's version")}</button>}
          {r.checked ? <button className={btn} disabled={busy} onClick={() => check(r.id, null)}>{t("Back to deciding")}</button>
            : <button className={btn} disabled={busy} onClick={() => withNote(() => check(r.id, note))} title={t("It stays waiting, in its group's checked part; the note says what was looked at")}>{t("Checked: no source")}</button>}
        </div>
      ) : r.decidedAt ? (
        <p className="border-t border-line pt-3 text-xs text-muted">{t("Decided by {name} on {date}", { name: r.decidedBy ?? "?", date: r.decidedAt.slice(0, 10) })}{r.note ? ` · ${r.note}` : ""}</p>
      ) : null}
    </li>
  );
}

/** Round 275 (the owner's option 5): what the fighters' official totals make of a disputed fight's two versions, and for a checked row what is new since. */
function TotalsLine({ say, t }: { say: TotalsSay; t: ReturnType<typeof useT> }) {
  const head = {
    row: t("The official totals fit this row's version, not the other article's."),
    other: t("The official totals fit the other article's version, not this row's."),
    both: t("Both versions fit the official totals, so they cannot choose."),
    neither: t("Neither version fits the official totals."),
    same_result: t("Both versions give the same result (they differ in the method or the round), so the official totals cannot choose."),
    no_totals: t("No official totals to compare the versions with."),
    no_other: t("The other article's version is not held, so there is nothing to compare."),
  }[say.verdict];
  const why = { "not held": t("is not held"), "has no official total": t("has no official total"), "has a disputed official total": t("has a disputed official total"), "has an official total of nothing": t("has an official total of nothing") } as const;
  const word = (k: "w" | "l" | "d", n: number) => (k === "w" ? t("{n} wins missing", { n }) : k === "l" ? t("{n} losses missing", { n }) : t("{n} draws missing", { n }));
  const fit = (f: Fit | undefined) => !f ? "" : f.blocked === "not counted" ? t("a result the totals do not count") : f.blocked ? `${f.blocked.name} ${why[f.blocked.why]}` : f.sides.map((x) => `${x.name}: ${word(x.result, x.left)}`).join("; ");
  return (
    <p className={`rounded-lg border px-3 py-2 text-xs ${say.verdict === "row" || say.verdict === "other" ? "border-gold/40 bg-panel2 text-ink" : "border-line bg-panel2 text-muted"}`}>
      {head}
      {say.row && <> {t("This row: {fit}.", { fit: fit(say.row) })} {t("The other: {fit}.", { fit: fit(say.other) })}</>}
      {say.sinceChecked !== undefined && <> {say.sinceChecked ? [say.sinceChecked.otherArrived ? t("Since it was checked, the other article's version has arrived.") : "", say.sinceChecked.totalsChoose ? t("Since it was checked, the totals choose a version.") : ""].filter(Boolean).join(" ") : t("Nothing new since it was checked.")}</>}
    </p>
  );
}

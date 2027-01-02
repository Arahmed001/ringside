"use client";
import { baseField, isChecked } from "@/lib/watch/group-key";
import { useCallback, useEffect, useState, useRef } from "react";
import { useT } from "@/components/i18n";
import { api } from "@/components/hooks/useAccount";
import { explain } from "@/lib/account-text";
import { MAX_TRIES, retryDelayMs, serverBusy } from "@/lib/review/busy";
import type { GroupView } from "@/lib/watch/groups";
import type { Rule } from "@/lib/watch/rules";
import type { NightFound } from "@/lib/watch/last-night";
import type { Backlog } from "@/lib/watch/backlog";
import { kindTitle } from "@/components/kind-title";
import { ScrollRegion } from "@/components/ScrollRegion";

type T = ReturnType<typeof useT>;
interface Loaded { groups: GroupView[]; rules: Rule[]; /** round 272 (option 4) */ backlog?: Backlog | null; lastNight?: NightFound | null; /** round 264 (option 5) */ vendorWait?: { until: string | null; asked: boolean; at: string } | null; sources?: { id: string; label: string }[]; cpu?: { stealPct: number; short: boolean } | null; cleaning?: boolean; machine?: { cpus: number; memoryMb: number | null; expected: { cpus: number | null; memoryMb: number | null }; matches: boolean | null } }

/** The table words of a field such as `boxers.height_cm`, in the reader's language; the column stays as the data calls it. */
/** Round 250: the words for a fight group's summary ("new card", "held card", a decade). */
const breakdownLabel = (t: T, label: string): string => (label === "new card" ? t("new cards written") : label === "held card" ? t("on cards we hold") : label);

export function fieldTitle(t: T, kind: string, field: string, source?: string): string {
  // round 250 (option 4): the part of a group an administrator checked and found no trustworthy source for
  if (isChecked(field)) return t("Checked, no trustworthy source found: {group}", { group: fieldTitle(t, kind, baseField(field), source) });
  if (source === "news:results") {
    if (kind === "result_set") return t("News-site results the vendor's outcome agrees with");
    if (kind === "result_set_alone") return t("News-site results with no vendor outcome to compare");
    if (kind === "result_set_conflict") return t("News-site results the vendor's outcome contradicts");
  }
  if (kind === "photo_found" && field === "photo.doubt") return t("Fighter pictures with something against them (the file name says two people or names another fighter): look at each one");
  if (kind === "photo_found" && field === "photo.commons") return t("Free pictures from the fighter's own Wikimedia Commons category (check it shows them alone)");
  if (kind === "photo_found" && field === "photo.body") return t("Fighter pictures from the sanctioning bodies' own pages (WBA, WBC, WBO), labelled with the fighter's name");
  if (kind === "photo_found") return field === "photo.news" ? t("Fighter pictures from news stories naming only them (check the face: a story's picture can show someone else)") : t("Fighter pictures from the promoters' own fighter pages");
  if (kind === "fight_scheduled") return field === "scheduled.both" ? t("Coming fights told by both online schedules (Boxing News 24 and BBC Sport)") : field === "scheduled.spelled" ? t("Coming fights where a name is spelled differently from ours: check the fighter") : field === "scheduled.new" ? t("Coming fights with a fighter we hold nothing of: approving makes a profile for them") : t("Coming fights told by one online schedule");
  if (kind === "scores_added") return t("Judges' scores from the fights' own Wikipedia articles, for unanimous and majority decisions we hold without them");
  if (kind === "referee_added") return field === "referee.box" ? t("Referees from the summary box of the fight's own Wikipedia article (its referee field), for fights we hold without one") : field === "referee.prose" ? t("Referees named in a sentence of the fight's own Wikipedia article (read each: the check reads words)") : t("Referees from the fights' own Wikipedia articles, for fights we hold without one");
  if (kind === "boxer_linked") return t("Fighters we hold who are Hall of Famers or world champions on Wikidata (the profile is linked, no new fighter)");
  if (kind === "boxer_added" && field === "boxer_added.opponent") return t("Opponents in our legends' Wikipedia records whom we do not hold (a new fighter is written; then their fights can be read)");
  if (kind === "boxer_added") return t("Hall of Famers and world champions we do not hold, from Wikidata (a new fighter is written)");
  if (kind === "fight_added" && field === "fight.disputed") return t("Fights the two fighters' Wikipedia articles tell differently: each version is here, pick the one to trust");
  if (kind === "fight_added" && field === "fight.fight_article") return t("Fights we do not hold, from the fight's own Wikipedia article, matching a fighter's record (a new card is written)");
  if (kind === "fight_added" && source === "wikipedia:history") return field === "fight.both_articles" ? t("Fights on nights we hold no card for, told the same way by both fighters' Wikipedia articles (a new card is written)") : t("Fights on nights we hold no card for, from one fighter's Wikipedia article (a new card is written)");
  if (kind === "fight_added" && field === "fight.both_articles") return t("Main events the vendor does not have, told the same way by both fighters' Wikipedia articles");
  if (kind === "fight_added") return t("Main events the vendor does not have, from Wikipedia records");
  if (kind === "result_change") return t("Results");
  if (kind === "result_set") return t("Wikipedia results the vendor's outcome agrees with");
  if (kind === "result_set_alone") return t("Wikipedia results with no vendor outcome to compare");
  if (kind === "result_set_conflict") return t("Wikipedia results the vendor's outcome contradicts");
  if (kind === "team_added") return t("Trainers, managers, gyms and promoters named in Wikipedia articles");
  if (kind === "team_dated") return t("Trainers a news story says a fighter started with");
  if (kind === "team_ended") return t("Trainers a news story says a fighter split with");
  if (kind === "list_change") return t("Official ranking lists");
  if (kind === "reign_added") return t("New title reigns");
  if (kind === "reign_removed") return t("Title reigns no longer on the page");
  if (kind === "reign_changed") return t("Changed title reigns");
  const [table, column] = field.split(".");
  const word = table === "boxers" ? t("Fighters") : table === "events" ? t("Cards") : table === "bouts" ? t("Fights") : table === "orgs" ? t("Organisations") : table === "people" ? t("People") : table;
  return `${word}: ${column ?? field}`;
}
/** Round 244 (the owner's option 4): what approving the whole group does, in one line, so a big group can be decided without opening it. */
export function approveNote(t: T, kind: string, field: string, source?: string): string | null {
  if (isChecked(field)) return t("Each of these was checked and nothing trustworthy settled it; each row's note says what was looked at. They wait here, out of the way, until a source turns up: approve or reject one by one, or put one back among the ones to decide.");
  if (kind === "scores_added") return t("Approving writes the three scores on the fight's page where it has none; the vendor's own, when they come, are kept over them.");
  if (kind === "referee_added") return t("Approving names the referee on the fight's page where it has none, and adds them to the people the site knows if it did not.");
  if (kind === "fight_added" && field === "fight.fight_article") return t("Approving writes each fight and a card for its night; ratings are worked out again.");
  if (kind === "reign_added") return t("Approving adds these reigns to the champions pages and the fighters' honours, as the bodies' Wikipedia lists give them.");
  if (kind === "reign_changed") return t("Approving changes the stored reign to what the list says now (the columns named); the fighter and the title stay.");
  if (kind === "reign_removed") return t("Approving takes these reigns off: the list no longer has them (often a reign moved to another page or merged).");
  if (kind === "boxer_added" && field === "boxer_added.opponent") return t("Approving makes a profile for each (no fights yet); run the fights reader with --boxer or --unrated afterwards to bring their fights.");
  if (kind === "boxer_added") return t("Approving makes a profile for each, with no fights; the fights reader then brings their fights against fighters we hold.");
  if (kind === "boxer_linked") return t("Approving links our profile to the Wikidata item: its birth date, Hall of Fame mark, reigns and picture come with it. No new fighter.");
  if (kind === "fight_added" && field === "fight.disputed") return t("Each fight comes twice, as each fighter's article tells it. Review one by one and approve the version you trust; the other is then refused as no longer true.");
  if (kind === "fight_added" && source === "wikipedia:history") return field === "fight.both_articles" ? t("Approving writes each fight and a card for its night; ratings are worked out again.") : t("Approving writes each fight and a card for its night on one article's word (the line says why only one); ratings are worked out again.");
  if (kind === "fight_added") return t("Approving adds each fight to the card we hold for that night; ratings are worked out again.");
  if (kind === "fight_scheduled") return t("Approving puts each fight on the coming fights and the fighters' pages; it goes again when the vendor lists it or three days after its date.");
  if (kind === "photo_found" && field === "photo.doubt") return t("Approve a picture only if it shows this fighter alone; the reason it waited is under each one.");
  if (kind === "photo_found" && field === "photo.commons") return t("Approving puts each picture on the fighter's page with its author and free licence. A category also holds fight photos: approve only those showing this fighter alone.");
  if (kind === "photo_found" && field === "photo.body") return t("Approving puts each picture on the fighter's page, credited to the body that published it (not licensed, as the promoters' pictures).");
  if (kind === "photo_found") return t("Approving puts each picture on the fighter's page with its credit; a fighter who already has a photo keeps it.");
  if (kind === "team_added" || kind === "team_dated" || kind === "team_ended") return t("Approving adds each to the fighter's corner and team history, with the article or story as its source.");
  if (kind === "field_change") return t("Approving writes the new value over the one held; the next vendor load does not undo it.");
  if (kind === "result_change" || kind.startsWith("result_set")) return t("Approving writes each result; ratings are worked out again.");
  return null;
}
const compact = (v: unknown) => (v && typeof v === "object" ? Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${x === null || x === undefined || x === "" ? "–" : String(x)}`).join("; ").slice(0, 140) || "–" : v === null || v === undefined || v === "" ? "–" : String(v));
const rest = (label: string) => { const i = label.indexOf(": "); return i < 0 ? "–" : label.slice(i + 2); };
const show = (v: unknown) => (v === null || v === undefined || v === "" ? "–" : typeof v === "object" ? JSON.stringify(v).slice(0, 80) : String(v));
const conditionText = (t: T, c: string, amount: number | null) => c === "any" ? t("any change") : c === "fills" ? t("a blank being filled") : t("a change of at most {n}", { n: amount ?? 0 });

/**
 * The waiting changes by group (for administrators): how many, how big, ten samples, and one decision for the whole group. The count the page shows is sent back with the
 * decision, so a change that arrived after the page loaded is never approved unseen. Also the baseline action and the standing rules.
 */
export function UpdateGroups({ onFocus, onChanged, setMsg, busy, setBusy }: { onFocus: (g: GroupView) => void; onChanged: () => void; setMsg: (m: string) => void; busy: boolean; setBusy: (b: boolean) => void }) {
  const t = useT();
  const [data, setData] = useState<Loaded | null>(null);
  // round 247 (option 6): every sampled row shown for a group, over every draw, sent with the decision so the log records what was looked at
  const shown = useRef(new Map<string, Set<number>>());
  // round 248: a busy server (a 503 page, no answer) is tried again after a pause instead of leaving the list on "Loading…"; a real refusal is said at once
  const tries = useRef(0), retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), again = useRef<() => void>(() => {});
  const [waiting, setWaiting] = useState(false);
  const load = useCallback(() => { clearTimeout(retry.current); void api<Loaded>("/api/review/updates/groups?status=pending", "GET").then((r) => {
    if (!r.ok && serverBusy(r)) {
      tries.current++;
      if (tries.current >= MAX_TRIES) { setWaiting(false); setMsg(t("The server has been busy for a long while. Reload the page in a few minutes.")); return; }
      setWaiting(true); retry.current = setTimeout(() => again.current(), retryDelayMs(tries.current)); return;
    }
    tries.current = 0; setWaiting(false);
    if (!r.ok) { setMsg(explain(t, r.data.error)); return; }
    for (const g of r.data.groups) { const s = shown.current.get(g.key) ?? new Set<number>(); for (const x of g.samples) s.add(x.id); shown.current.set(g.key, s); }
    setData(r.data);
  }); }, [t, setMsg]);
  useEffect(() => { again.current = load; load(); return () => clearTimeout(retry.current); }, [load]);

  async function decide(body: Record<string, unknown>, done: string) {
    setBusy(true); setMsg("");
    const r = await api<{ approved: number; rejected: number; failed: Record<string, number>; showsSoon?: boolean }>("/api/review/updates/groups", "POST", body);
    setBusy(false);
    // busy: the decision may well have been written before the answer was lost, so it is not sent again; the list is read again (with its counts) once the server answers
    if (!r.ok && serverBusy(r)) { setMsg(t("The server is busy and its answer did not come back. Your decision may already have gone through: the list is read again when the server answers.")); tries.current = 0; retry.current = setTimeout(load, retryDelayMs(1)); onChanged(); return; }
    if (!r.ok) { setMsg(explain(t, r.data.error)); load(); return; }
    const failed = Object.entries(r.data.failed ?? {});
    const soon = r.data.showsSoon ? ` ${t("The pages show it within a few minutes.")}` : "";
    setMsg(failed.length ? `${t("Done for {done} of {all}.", { done: (r.data.approved ?? 0) + (r.data.rejected ?? 0), all: (r.data.approved ?? 0) + (r.data.rejected ?? 0) + failed.reduce((n, [, c]) => n + c, 0) })} ${failed.map(([e]) => explain(t, e)).join(" ")}${soon}` : `${done}${soon}`);
    load(); onChanged();
  }

  if (data === null) return <p className="text-sm text-muted" role="status">{waiting ? t("The server is busy. Trying again in a moment…") : t("Loading…")}</p>;
  const vendorTotal = data.groups.filter((g) => g.source.startsWith("vendor:")).reduce((n, g) => n + g.count, 0);
  return (
    <div className="space-y-8">
      {data.machine?.matches === false && <p role="status" className="rounded-lg border border-gold/40 bg-panel2 p-3 text-sm text-muted">{t("The server is not the size it was set to: it has {cpus} CPU(s) and {mem} MB, where fly.toml says {ecpus} CPU(s) and {emem} MB. Someone has scaled it since; the next deploy will refuse until fly.toml and the machine agree.", { cpus: data.machine.cpus, mem: data.machine.memoryMb ?? "?", ecpus: data.machine.expected.cpus ?? "?", emem: data.machine.expected.memoryMb ?? "?" })}</p>}
      {(data.cpu?.short || data.cleaning) && <p role="status" className="rounded-lg border border-line bg-panel2 p-3 text-sm text-muted">{data.cpu?.short ? t("The server is short of processor time right now (the host is holding it back, {pct}% of the time), so pages and approvals may be slow. Nothing is wrong with the data.", { pct: data.cpu.stealPct }) : ""}{data.cpu?.short && data.cleaning ? " " : ""}{data.cleaning ? t("The last approval is still being tidied up (ratings and corrections); the pages show it within a few minutes.") : ""}</p>}
      {/* round 264 (the owner's option 5): no vendor finds last night because its allowance is used up, not a fault */}
      {data.vendorWait && <p role="status" className="rounded-lg border border-line bg-panel2 p-3 text-sm text-muted">{data.vendorWait.until
        ? t("Last night ({date} UTC) loaded nothing from the vendor: its request allowance is used up until {until} UTC, so {how}. Nightly loads start again by themselves after that; the other sources below were checked as usual.", { date: data.vendorWait.at.slice(0, 16).replace("T", " "), until: data.vendorWait.until.slice(0, 16).replace("T", " "), how: data.vendorWait.asked ? t("the vendor refused when asked") : t("it was not asked") })
        : t("Last night ({date} UTC) loaded nothing from the vendor: its request allowance is used up. Nightly loads start again by themselves once it resets; the other sources below were checked as usual.", { date: data.vendorWait.at.slice(0, 16).replace("T", " ") })}</p>}
      {data.backlog && data.backlog.total > 0 && <BacklogSummary b={data.backlog} sources={data.sources ?? []} />}
      {/* round 251 (the owner's option 5): what last night's watch found, at a glance */}
      {data.lastNight && (
        <section aria-labelledby="last-night" className="rounded-xl border border-line bg-panel2 p-4 text-sm">
          <h2 id="last-night" className="font-semibold">{t("Found last night ({date} UTC)", { date: data.lastNight.startedAt.slice(0, 16).replace("T", " ") })}</h2>
          <ul className="mt-1 space-y-0.5 text-muted">
            {data.lastNight.sources.map((x) => (
              <li key={x.source}>
                <span className="text-ink">{data.sources?.find((s) => s.id === x.source)?.label ?? x.source}</span>: {t("{n} found, from {a} articles", { n: x.found, a: x.articles })}
                {` · ${t("{n} still waiting", { n: x.waiting })}`}{x.decided ? ` · ${t("{n} decided", { n: x.decided })}` : ""}{x.alreadyThere ? ` · ${t("{n} already on the site (the vendor or an earlier approval has them)", { n: x.alreadyThere })}` : ""}
              </li>
            ))}
          </ul>
        </section>
      )}
      {vendorTotal > 0 && <Baseline total={vendorTotal} busy={busy} decide={(note) => decide({ action: "baseline", note, expectCount: vendorTotal }, t("Accepted. What the vendor’s feed said is now what the site shows."))} />}
      {data.groups.length === 0 ? <p className="text-sm text-muted">{t("Nothing is waiting.")}</p> : (
        <ul className="space-y-4">{data.groups.map((g) => <GroupCard key={g.key} g={g} busy={busy} onFocus={() => onFocus(g)} decide={(decision, note) => decide({ action: "decide", source: g.source, kind: g.kind, field: g.field, decision, note, expectCount: g.count, shown: [...(shown.current.get(g.key) ?? [])].slice(0, 500) }, decision === "approved" ? t("Approved.") : t("Not accepted. It will not be raised again unless the source says something different."))} reload={load} setMsg={setMsg} />)}</ul>
      )}
      <Rules rules={data.rules} reload={load} setMsg={setMsg} />
    </div>
  );
}

function Baseline({ total, busy, decide }: { total: number; busy: boolean; decide: (note: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  return (
    <div className="card space-y-3 p-5 text-sm">
      <h2 className="font-display text-xl font-bold">{t("Accept the present state of the vendor’s feed")}</h2>
      <p className="text-muted">{t("The first nights of holding leave a pile of changes that are not news. Look at the groups below, then accept all {n} waiting at once, in one logged step. What arrives afterwards is the real news.", { n: total })}</p>
      {open ? (
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[14rem] flex-1">
            <label htmlFor="bl-note" className="mb-1 block text-xs uppercase tracking-widest text-muted">{t("Why (logged)")}</label>
            <input id="bl-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className="w-full rounded-xl border border-line bg-panel2 px-3 py-2 outline-none focus:border-gold/60" />
          </div>
          <button className="rounded-xl bg-red-btn px-4 py-2 font-bold text-white hover:brightness-90 disabled:opacity-60" disabled={busy || !note.trim()} onClick={() => { setOpen(false); decide(note); }}>{t("Yes, accept all {n}", { n: total })}</button>
          <button className="rounded-xl border border-line bg-panel2 px-4 py-2 hover:border-white/30" onClick={() => setOpen(false)}>{t("Cancel")}</button>
        </div>
      ) : <button className="rounded-xl border border-line bg-panel2 px-4 py-2 hover:border-white/30 disabled:opacity-60" disabled={busy} onClick={() => setOpen(true)}>{t("Accept everything waiting ({n})", { n: total })}</button>}
    </div>
  );
}

function GroupCard({ g, busy, onFocus, decide, reload, setMsg }: { g: GroupView; busy: boolean; onFocus: () => void; decide: (d: "approved" | "rejected", note: string) => void; reload: () => void; setMsg: (m: string) => void }) {
  const t = useT();
  const [ask, setAsk] = useState<"approve" | "reject" | "gap" | null>(null);
  const [note, setNote] = useState("");
  const [rule, setRule] = useState(false);
  const [cond, setCond] = useState<"any" | "fills" | "max_delta">("any");
  const [amount, setAmount] = useState("");
  const btn = "rounded-xl border border-line bg-panel2 px-4 py-2 transition hover:border-white/30 disabled:opacity-60";
  const title = fieldTitle(t, g.kind, g.field, g.source);
  const vendor = g.source.startsWith("vendor:");
  const canRule = vendor && g.kind !== "reign_added";
  async function rejectHeld() {
    const r = await api<{ rejected: number }>("/api/review/updates/held", "POST", { source: g.source, kind: g.kind, field: g.field, expectCount: g.heldSame });
    setMsg(r.ok ? t("{n} rows closed: those fights are already on the site.", { n: r.data.rejected }) : explain(t, r.data.error));
    reload();
  }
  // round 273 (the owner's option 4): the rows filling a gap in both fighters' official records, approved together after a confirm
  async function approveGap() {
    const r = await api<{ approved: number; failed: number }>("/api/review/updates/gap", "POST", { source: g.source, kind: g.kind, field: g.field, expectCount: g.fillsGap });
    setMsg(r.ok ? t("{n} fights approved: each filled a gap in both fighters' records.", { n: r.data.approved }) : explain(t, r.data.error));
    reload();
  }
  async function saveRule() {
    const field = g.field;
    const r = await api("/api/review/updates/rules", "POST", { field, condition: cond, ...(cond === "max_delta" ? { amount: Number(amount) } : {}) });
    if (!r.ok) { setMsg(explain(t, r.data.error)); return; }
    setMsg(t("The rule is saved. It applies from the next update.")); setRule(false); reload();
  }
  return (
    <li className="card space-y-3 p-5 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold">{title} <span className="text-muted">({g.count})</span></h2>
          <p className="text-xs text-muted">
            {g.kind === "field_change" && <>{t("{a} filled, {b} replaced, {c} cleared", { a: g.fills, b: g.replaces, c: g.clears })}{g.medianDelta !== undefined ? ` · ${t("median change {a}, largest {b}", { a: g.medianDelta, b: g.maxDelta ?? 0 })}` : ""} · </>}
            {t("Oldest waiting since {date}", { date: g.oldestSeen.slice(0, 10) })}
          </p>
          {approveNote(t, g.kind, g.field, g.source) && <p className="mt-1 text-xs text-ink/80">{approveNote(t, g.kind, g.field, g.source)}</p>}
          {g.breakdown?.length ? <p className="mt-1 text-xs text-muted">{g.kind === "fight_added" ? t("In short:") : t("By title:")} {g.breakdown.map((b) => `${g.kind === "fight_added" ? breakdownLabel(t, b.label) : b.label} ${b.count}`).join(" · ")}</p> : null}
        </div>
      </div>
      <table className="w-full text-start">
        <caption className="sr-only">{title}</caption>
        <thead><tr className="text-xs uppercase tracking-widest text-muted"><th scope="col" className="py-1 pe-3 text-start font-normal">{t("Detail")}</th><th scope="col" className="py-1 pe-3 text-start font-normal">{t("Held now")}</th><th scope="col" className="py-1 text-start font-normal">{t("Source says")}</th></tr></thead>
        <tbody>{g.samples.map((s) => <tr key={s.id} className="border-t border-line"><th scope="row" className="py-1 pe-3 text-start font-normal text-muted [overflow-wrap:anywhere]"><span className="me-2 whitespace-nowrap text-xs">{t("No. {n}", { n: s.id })}</span>{s.label.split(": ")[0]}{s.links?.length ? <span className="ms-2 whitespace-nowrap">{s.links.map((u, i) => <a key={u} href={u} target="_blank" rel="noopener noreferrer" className="me-2 text-xs underline">{s.links!.length > 1 ? t("article {n}", { n: i + 1 }) : t("article")}</a>)}</span> : null}</th><td className="py-1 pe-3 [overflow-wrap:anywhere]">{g.kind === "field_change" ? show(s.old) : g.kind === "result_change" ? show((s.old as Record<string, unknown> | null)?.method ?? "") : g.kind === "reign_changed" ? compact(s.old) : s.old ? compact(s.old) : "–"}</td><td className="py-1 font-semibold [overflow-wrap:anywhere]">{g.kind === "field_change" ? show(s.new) : g.kind === "result_change" ? show((s.new as Record<string, unknown> | null)?.method ?? "") : g.kind === "reign_changed" ? compact(s.new) : rest(s.label)}</td></tr>)}</tbody>
      </table>
      {/* round 246 (the owner's option 4): a big group shows a random draw, so a check of these says something about all of it */}
      {g.spot ? <p className="flex flex-wrap items-center gap-3 text-xs text-muted">{t("A random {n} of {all}: check them against the articles, then decide on the group.", { n: g.samples.length, all: g.count })}<button className={btn} disabled={busy} onClick={reload}>{t("Draw another {n}", { n: g.samples.length })}</button></p>
        : g.count > g.samples.length && <p className="text-xs text-muted">{t("Showing {n} of {all}.", { n: g.samples.length, all: g.count })}</p>}
      <div className="flex flex-wrap items-end gap-3 border-t border-line pt-3">
        {ask === "approve" ? (
          <><span>{t("Approve {n} changes?", { n: g.count })}</span><button className="rounded-xl bg-red-btn px-4 py-2 font-bold text-white hover:brightness-90 disabled:opacity-60" disabled={busy} onClick={() => { setAsk(null); decide("approved", ""); }}>{t("Yes, approve")}</button><button className={btn} onClick={() => setAsk(null)}>{t("Cancel")}</button></>
        ) : ask === "gap" ? (
          <><span>{t("Approve the {n} fights that fill a gap in both fighters' records? This checks the result against their official totals, not the round or method.", { n: g.fillsGap ?? 0 })}</span><button className="rounded-xl bg-red-btn px-4 py-2 font-bold text-white hover:brightness-90 disabled:opacity-60" disabled={busy} onClick={() => { setAsk(null); void approveGap(); }}>{t("Yes, approve")}</button><button className={btn} onClick={() => setAsk(null)}>{t("Cancel")}</button></>
        ) : ask === "reject" ? (
          <>
            <div className="min-w-[14rem] flex-1"><label htmlFor={`gn-${g.key}`} className="mb-1 block text-xs uppercase tracking-widest text-muted">{t("Note (needed to reject)")}</label><input id={`gn-${g.key}`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className="w-full rounded-xl border border-line bg-panel2 px-3 py-2 outline-none focus:border-gold/60" /></div>
            <button className={`${btn} hover:!border-red/60`} disabled={busy || !note.trim()} onClick={() => { setAsk(null); decide("rejected", note); }}>{t("Yes, reject {n}", { n: g.count })}</button><button className={btn} onClick={() => setAsk(null)}>{t("Cancel")}</button>
          </>
        ) : (
          <>
            {/* round 245: two versions of each disputed fight: never all at once */}
            {baseField(g.field) !== "fight.disputed" && !isChecked(g.field) && <button className="rounded-xl bg-red-btn px-4 py-2 font-bold text-white hover:brightness-90 disabled:opacity-60" disabled={busy} onClick={() => setAsk("approve")}>{t("Approve all {n}", { n: g.count })}</button>}
            <button className={`${btn} hover:!border-red/60`} disabled={busy} onClick={() => setAsk("reject")}>{t("Reject all {n}", { n: g.count })}</button>
            <button className={btn} disabled={busy} onClick={onFocus}>{t("Review one by one")}</button>
            {/* round 251 (the owner's option 1): rows about a fight the site already holds exactly as they say: closed in one step, nothing on the site changes */}
            {!!g.heldSame && <button className={btn} disabled={busy} onClick={() => void rejectHeld()} title={t("These fights are already on the site exactly as the rows say; rejecting them changes nothing on the site")}>{t("Reject the {n} already on the site", { n: g.heldSame })}</button>}
            {!!g.fillsGap && <button className={btn} disabled={busy} onClick={() => setAsk("gap")} title={t("Both fighters' official records have more fights of this result than we hold, so this fight is missing from both")}>{t("Approve the {n} that fill a gap", { n: g.fillsGap })}</button>}
            {canRule && <button className={btn} disabled={busy} onClick={() => setRule(!rule)} aria-expanded={rule}>{t("Always accept changes like this")}</button>}
          </>
        )}
      </div>
      {rule && (
        <div className="flex flex-wrap items-end gap-3 rounded-xl border border-line p-3">
          <div><label htmlFor={`rc-${g.key}`} className="mb-1 block text-xs uppercase tracking-widest text-muted">{t("Accept")}</label>
            <select id={`rc-${g.key}`} value={cond} onChange={(e) => setCond(e.target.value as typeof cond)} className="rounded-xl border border-line bg-panel2 px-3 py-2">
              <option value="any">{t("any change")}</option>
              {g.kind === "field_change" && <option value="fills">{t("a blank being filled")}</option>}
              {g.numeric && <option value="max_delta">{t("a change of at most…")}</option>}
            </select></div>
          {cond === "max_delta" && <div><label htmlFor={`ra-${g.key}`} className="mb-1 block text-xs uppercase tracking-widest text-muted">{t("At most")}</label><input id={`ra-${g.key}`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className="w-24 rounded-xl border border-line bg-panel2 px-3 py-2" /></div>}
          <button className={btn} disabled={cond === "max_delta" && amount.trim() === ""} onClick={() => void saveRule()}>{t("Save the rule")}</button>
        </div>
      )}
    </li>
  );
}

function Rules({ rules, reload, setMsg }: { rules: Rule[]; reload: () => void; setMsg: (m: string) => void }) {
  const t = useT();
  async function remove(id: number) {
    const r = await api(`/api/review/updates/rules?id=${id}`, "DELETE");
    if (!r.ok) { setMsg(explain(t, r.data.error)); return; }
    setMsg(t("The rule is removed.")); reload();
  }
  return (
    <section aria-labelledby="rules-h" className="space-y-3">
      <h2 id="rules-h" className="font-display text-2xl font-bold">{t("Standing rules")}</h2>
      <p className="text-sm text-muted">{t("A change a rule accepts needs no approval. A rule applies from the next update and every use is logged. A rule cannot hide a changed format: the flood guard looks at the whole night first.")}</p>
      {rules.length === 0 ? <p className="text-sm text-muted">{t("No standing rules yet.")}</p> : (
        <ul className="space-y-2">{rules.map((r) => (
          <li key={r.id} className="card flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
            <div><span className="font-semibold">{fieldTitle(t, r.field === "result" ? "result_change" : r.field === "lists" ? "list_change" : "field_change", r.field)}</span>: {conditionText(t, r.condition, r.amount)}
              <div className="text-xs text-muted">{r.usedCount ? t("Used {n} times, last {date}", { n: r.usedCount, date: (r.lastUsed ?? "").slice(0, 10) }) : t("Not used yet")}{r.createdBy ? ` · ${t("made by {name}", { name: r.createdBy })}` : ""}</div></div>
            <button className="rounded-xl border border-line bg-panel2 px-4 py-2 hover:!border-red/60" onClick={() => void remove(r.id)}>{t("Remove")}</button>
          </li>))}</ul>
      )}
    </section>
  );
}

/** Round 272 (the owner's option 4): what is waiting, by source and kind, and for how long. */
export function BacklogSummary({ b, sources }: { b: Backlog; sources: { id: string; label: string }[] }) {
  const t = useT();
  const nf = new Intl.NumberFormat("en-US");
  const label = (source: string, kind: string) => { const k = kindTitle(t, kind); const s = sources.find((x) => x.id === source)?.label ?? source; return k === kind ? s : `${k} (${s})`; };
  return (
    <section aria-labelledby="backlog" className="rounded-xl border border-line bg-panel2 p-4 text-sm">
      <h2 id="backlog" className="font-semibold">{t("Waiting: {n} changes", { n: nf.format(b.total) })}</h2>
      <p className="mt-1 text-muted">{t("{week} arrived in the last week, {month} one to four weeks ago and {older} earlier; the oldest has waited since {date}.", { week: nf.format(b.week), month: nf.format(b.month), older: nf.format(b.older), date: (b.oldest ?? "").slice(0, 10) })}</p>
      <ScrollRegion label={t("Changes waiting, by kind and age")} className="mt-3">
        <table className="w-full text-start text-xs">
          <caption className="sr-only">{t("Changes waiting, by kind and age")}</caption>
          <thead className="text-muted"><tr><th scope="col" className="py-1 pe-3 text-start font-normal">{t("Kind")}</th><th scope="col" className="px-2 text-end font-normal">{t("Waiting")}</th><th scope="col" className="px-2 text-end font-normal">{t("Last week")}</th><th scope="col" className="px-2 text-end font-normal">{t("1-4 weeks")}</th><th scope="col" className="px-2 text-end font-normal">{t("Older")}</th><th scope="col" className="ps-2 text-end font-normal">{t("Waiting since")}</th></tr></thead>
          <tbody>{b.rows.map((r) => (
            <tr key={`${r.source}|${r.kind}`} className="border-t border-line">
              <th scope="row" className="py-1 pe-3 text-start font-normal">{label(r.source, r.kind)}{r.checked ? <span className="text-muted"> · {t("{n} checked", { n: nf.format(r.checked) })}</span> : null}</th>
              <td className="px-2 text-end tabular-nums">{nf.format(r.count)}</td><td className="px-2 text-end tabular-nums">{nf.format(r.week)}</td><td className="px-2 text-end tabular-nums">{nf.format(r.month)}</td><td className="px-2 text-end tabular-nums">{nf.format(r.older)}</td>
              <td className="ps-2 text-end tabular-nums" dir="ltr">{r.oldest.slice(0, 10)}</td>
            </tr>
          ))}</tbody>
        </table>
      </ScrollRegion>
    </section>
  );
}

"use client";
import { useEffect, useState } from "react";
import { useT } from "@/components/i18n";
import { api, useAccount } from "@/components/hooks/useAccount";
import { explain } from "@/lib/account-text";
import { METHODS, METHOD_NAME, type Method } from "@/lib/methods";
import { DIVISION_NAMES, divisionLabel } from "@/lib/divisions";

const input = "w-full rounded-xl border border-line bg-panel2 px-3 py-2 text-sm outline-none placeholder:text-muted focus:border-gold/60";
const label = "mb-1 block text-xs uppercase tracking-widest text-muted";

export interface FightNow {
  id: number; result: "red" | "blue" | "draw" | "nc"; method: string; endRound: number | null; rounds: number | null; red: string; blue: string;
  /** round 257 (options 1-3): the titles on the line, the card's place and the judges' scores (red's first) */
  title?: string | null; venue?: string | null; city?: string | null; country?: string | null; scores?: string[] | null;
  /** round 269 (option 1): the division */
  division?: string | null;
}
/** Round 257: the fields of the second part of the form, sent only when changed from what the site shows. */
const DETAILS = ["title", "venue", "city", "country", "scores", "division"] as const;

/**
 * Round 249: an administrator corrects a fight already on the site, from a source (the result, how it ended, the round it ended in, the scheduled rounds), with
 * a link, the exact words from that page and a reason. Only administrators see it; the server checks again. The change shows on the pages a minute or two later.
 */
export function FightCorrection({ now }: { now: FightNow }) {
  const t = useT();
  const me = useAccount();
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  // round 251 (option 1): "Correct the held fight instead" on the updates page opens this form filled in with the waiting row's version and its source
  const [pre, setPre] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("correct") !== "1") return;
    const v: Record<string, string> = {};
    for (const k of ["result", "method", "endRound", "rounds", "src", "quote", "reason", ...DETAILS]) { const x = q.get(k); if (x !== null && (x || DETAILS.includes(k as (typeof DETAILS)[number]))) v[k] = x.slice(0, 600); }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from the address the review page opened
    setPre(v);
  }, []);
  if (me?.role !== "admin") return null;
  const held: Record<(typeof DETAILS)[number], string> = { title: now.title ?? "", venue: now.venue ?? "", city: now.city ?? "", country: now.country ?? "", scores: (now.scores ?? []).join(", "), division: now.division ?? "" };

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setMsg("");
    // round 257: titles, place and scores go only when changed, so a fight whose held scores the form cannot read back is still correctable otherwise
    const details = Object.fromEntries(DETAILS.flatMap((k) => { const v = String(f.get(k) ?? "").trim(); return v !== held[k] ? [[k, v]] : []; }));
    const r = await api<{ fields: string[] }>("/api/review/correct", "POST", {
      boutId: now.id, result: f.get("result"), method: f.get("method"), endRound: f.get("endRound"), rounds: f.get("rounds"), ...details,
      sourceUrl: f.get("sourceUrl"), quote: f.get("quote"), reason: f.get("reason"),
    });
    setBusy(false);
    setMsg(r.ok ? t("Corrected. The fight's page shows it within a few minutes.") : r.data.error === "no_change" ? t("That is what the site already shows.") : explain(t, r.data.error));
  }

  return (
    <details id="correct" open={pre ? true : undefined} className="mt-3 rounded-xl border border-line/60 p-3 text-start text-sm">
      <summary className="cursor-pointer text-xs text-muted hover:text-ink">{t("Correct this fight (administrators)")}</summary>
      <form key={pre ? "pre" : "now"} onSubmit={submit} className="mt-3 grid gap-3 sm:grid-cols-2" aria-label={t("Correct this fight")}>
        <label><span className={label}>{t("Who won")}</span>
          <select name="result" defaultValue={pre?.result ?? now.result} className={input}>
            <option value="red">{now.red}</option><option value="blue">{now.blue}</option><option value="draw">{t("Draw")}</option><option value="nc">{t("No contest")}</option>
          </select>
        </label>
        <label><span className={label}>{t("How it ended")}</span>
          <select name="method" defaultValue={pre?.method ?? now.method} className={input}>{METHODS.map((m) => <option key={m} value={m}>{t(METHOD_NAME[m as Method])}</option>)}</select>
        </label>
        <label><span className={label}>{t("Round it ended")}</span>
          <input name="endRound" type="number" inputMode="numeric" min={1} max={99} defaultValue={pre?.endRound ?? now.endRound ?? ""} className={input} />
        </label>
        <label><span className={label}>{t("Scheduled rounds")}</span>
          <input name="rounds" type="number" inputMode="numeric" min={1} max={99} defaultValue={pre?.rounds ?? now.rounds ?? ""} className={input} />
        </label>
        <fieldset className="grid gap-3 sm:col-span-2 sm:grid-cols-2">
          <legend className="mb-2 text-xs text-muted">{t("Titles, place, division and judges' scores: change only what the source gives.")}</legend>
          <label className="sm:col-span-2"><span className={label}>{t("Titles on the line")}</span>
            <input name="title" maxLength={160} defaultValue={pre?.title ?? held.title} className={input} dir="auto" />
          </label>
          <label><span className={label}>{t("Venue")}</span>
            <input name="venue" maxLength={120} defaultValue={pre?.venue ?? held.venue} className={input} dir="auto" />
          </label>
          <label><span className={label}>{t("City")}</span>
            <input name="city" maxLength={120} defaultValue={pre?.city ?? held.city} className={input} dir="auto" />
          </label>
          <label><span className={label}>{t("Country")}</span>
            <input name="country" maxLength={120} defaultValue={pre?.country ?? held.country} className={input} dir="auto" />
          </label>
          <label><span className={label}>{t("Division")}</span>
            <select name="division" defaultValue={pre?.division ?? held.division} className={input}>{!held.division && <option value="">—</option>}{DIVISION_NAMES.map((d) => <option key={d} value={d}>{divisionLabel(d, "male", t)}</option>)}</select>
          </label>
          <label><span className={label}>{t("Judges' scores, {name}'s first", { name: now.red })}</span>
            <input name="scores" maxLength={60} placeholder="115-113, 116-112, 114-114" defaultValue={pre?.scores ?? held.scores} className={input} dir="ltr" />
          </label>
        </fieldset>
        <label className="sm:col-span-2"><span className={label}>{t("Source (link)")}</span>
          <input name="sourceUrl" type="url" required maxLength={600} placeholder="https://" defaultValue={pre?.src && /^https:\/\//.test(pre.src) ? pre.src : undefined} className={input} dir="ltr" />
        </label>
        <label className="sm:col-span-2"><span className={label}>{t("The exact words from that page")}</span>
          <input name="quote" required minLength={12} maxLength={300} defaultValue={pre?.quote} className={input} />
        </label>
        <label className="sm:col-span-2"><span className={label}>{t("Why (shown on the fight's page)")}</span>
          <input name="reason" required minLength={10} maxLength={600} defaultValue={pre?.reason} className={input} />
        </label>
        <div className="flex items-center gap-3 sm:col-span-2">
          <button type="submit" disabled={busy} className="rounded-full border border-gold/60 px-4 py-1.5 text-sm hover:bg-gold/10 disabled:opacity-50">{t("Correct it")}</button>
          <p role="status" className="text-xs text-muted">{msg}</p>
        </div>
      </form>
    </details>
  );
}

"use client";
import { useEffect, useState } from "react";
import Link from "@/components/L";
import { ScrollRegion } from "@/components/ScrollRegion";
import { useT } from "@/components/i18n";
import { api } from "@/components/hooks/useAccount";
import type { RtdFinding, RtdReport } from "@/lib/rtd-check";
import type { StopFinding, StopReport } from "@/lib/stoppage-check";

/** The fight's correction form, filled in with the round the article's words give and the article as the source (round 251's `?correct=1`). */
export const rtdCorrectLink = (f: RtdFinding) => {
  const q = new URLSearchParams({ correct: "1", method: "RTD", endRound: String(f.says), src: f.url, quote: f.sentence.slice(0, 300) });
  return `/bouts/${f.boutId}?${q.toString()}#correct`;
};

/** Round 253 (the owner's option 4): the same form, filled in with the method the words give. */
export const stopCorrectLink = (f: StopFinding) => {
  const q = new URLSearchParams({ correct: "1", method: f.says, src: f.url, quote: f.sentence.slice(0, 300) });
  return `/bouts/${f.boutId}?${q.toString()}#correct`;
};

/** Round 252 (the owner's option 2): the last retirement-round check, the differences first, each with a link to correct the fight. */
export function RetirementCheck() {
  const t = useT();
  const [data, setData] = useState<{ report: RtdReport | null; stoppage?: StopReport | null } | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { void api<{ report: RtdReport | null; stoppage?: StopReport | null }>("/api/review/retirements", "GET").then((r) => { if (r.ok) setData(r.data); else setErr(r.status === 401 ? t("Sign in as an administrator or editor to see this.") : t("Not allowed.")); }); }, [t]);
  if (err) return <p className="text-muted">{err}</p>;
  if (!data) return <p className="text-muted">{t("Loading…")}</p>;
  const r = data.report;
  if (!r) return <p className="text-muted">{t("No check has been run yet. It runs with the nightly job on Mondays; on the server: npm run rtd:check -- --fetch")}</p>;
  const origin = (o: RtdFinding["origin"]) => (o === "fight" ? t("The fight's own article") : o === "list" ? t("A title-history list") : t("A fighter's article"));
  const table = (rows: RtdFinding[], caption: string, differ: boolean) => (
    <ScrollRegion label={caption}>
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead><tr className="text-xs uppercase tracking-widest text-muted">
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Fight")}</th>
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("On the site")}</th>
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("The words give")}</th>
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("What the article says")}</th>
        </tr></thead>
        <tbody>{rows.map((f) => (
          <tr key={f.boutId} className="border-t border-line align-top">
            <th scope="row" className="py-2 pe-3 text-start font-normal"><Link href={`/bouts/${f.boutId}`} className="font-semibold underline decoration-dotted">{t.name(f.red)} v {t.name(f.blue)}</Link><div className="text-xs text-muted">{f.date}</div></th>
            <td className="py-2 pe-3 whitespace-nowrap">{t("RTD {n}", { n: f.held })}</td>
            <td className={`py-2 pe-3 whitespace-nowrap ${differ ? "font-semibold text-gold" : ""}`}>{t("RTD {n}", { n: f.says })}</td>
            <td className="py-2 pe-3">
              <blockquote className="border-s-2 border-gold/50 ps-3 text-ink/90">“{f.sentence}”</blockquote>
              <div className="mt-1 text-xs text-muted">{origin(f.origin)}: <a href={f.url} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted">{f.article.replace(/_/g, " ")}</a></div>
              {differ && <Link href={rtdCorrectLink(f)} className="mt-2 inline-block rounded-xl border border-line bg-panel2 px-3 py-1.5 text-xs hover:border-white/30">{t("Correct this fight to RTD {n}", { n: f.says })}</Link>}
            </td>
          </tr>
        ))}</tbody>
      </table>
    </ScrollRegion>
  );
  return (
    <div className="space-y-6">
      <p className="text-sm text-muted">{t("Checked {when}: {n} corner retirements with a round; {w} described in words ({a} agree, {d} differ).", { when: r.at.slice(0, 16).replace("T", " ") + " UTC", n: r.checked, w: r.withText, a: r.agree, d: r.differ.length })}</p>
      <p className="text-xs text-muted">{t("Where the words came from: fighters' articles {f}, fights' own articles {g}, title-history lists {l}.", { f: r.bySource?.fighter ?? 0, g: r.bySource?.fight ?? 0, l: r.bySource?.list ?? 0 })}{r.fetched ? " " + t("Fight articles fetched: {n} found, {m} titles Wikipedia does not have.", { n: r.fetched.found, m: r.fetched.missing }) : ""}</p>
      <section className="space-y-2">
        <h2 className="font-display text-2xl font-bold uppercase">{t("Differ")}</h2>
        {r.differ.length ? <>
          <p className="text-sm text-muted">{t("Read the sentence before correcting: the check reads words, and can misread a sentence that names more than one round.")}</p>
          {table(r.differ, t("Retirement rounds that differ"), true)}
        </> : <p className="text-sm text-muted">{t("None: every retirement described in words agrees with the site.")}</p>}
      </section>
      {r.agreed && r.agreed.length > 0 && <section className="space-y-2">
        <h2 className="font-display text-2xl font-bold uppercase">{t("Agree")}</h2>
        {table(r.agreed, t("Retirement rounds that agree"), false)}
      </section>}
      {data.stoppage && <StoppageSection s={data.stoppage} origin={origin} />}
    </div>
  );
}

/** Round 253 (the owner's option 4): KO or TKO as the words tell it. The vendor's data often says KO where the articles say the referee stopped it. */
function StoppageSection({ s, origin }: { s: StopReport; origin: (o: StopFinding["origin"]) => string }) {
  const t = useT();
  const table = (rows: StopFinding[], caption: string, differ: boolean) => (
    <ScrollRegion label={caption}>
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead><tr className="text-xs uppercase tracking-widest text-muted">
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Fight")}</th>
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("On the site")}</th>
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("The words give")}</th>
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("What the article says")}</th>
        </tr></thead>
        <tbody>{rows.map((f) => (
          <tr key={f.boutId} className="border-t border-line align-top">
            <th scope="row" className="py-2 pe-3 text-start font-normal"><Link href={`/bouts/${f.boutId}`} className="font-semibold underline decoration-dotted">{t.name(f.red)} v {t.name(f.blue)}</Link><div className="text-xs text-muted">{f.date}</div></th>
            <td className="py-2 pe-3 whitespace-nowrap">{f.held}</td>
            <td className={`py-2 pe-3 whitespace-nowrap ${differ ? "font-semibold text-gold" : ""}`}>{f.says}</td>
            <td className="py-2 pe-3">
              <blockquote className="border-s-2 border-gold/50 ps-3 text-ink/90">“{f.sentence}”</blockquote>
              <div className="mt-1 text-xs text-muted">{origin(f.origin)}: <a href={f.url} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted">{f.article.replace(/_/g, " ")}</a></div>
              {differ && <Link href={stopCorrectLink(f)} className="mt-2 inline-block rounded-xl border border-line bg-panel2 px-3 py-1.5 text-xs hover:border-white/30">{t("Correct this fight to {m}", { m: f.says })}</Link>}
            </td>
          </tr>
        ))}</tbody>
      </table>
    </ScrollRegion>
  );
  return (
    <section className="space-y-3 border-t border-line pt-6">
      <h2 className="font-display text-3xl font-bold uppercase">{t("KO or TKO")}</h2>
      <p className="text-sm text-muted">{t("A fighter counted out lost by KO; one the referee or the doctor stopped lost by TKO. Of {n} knockouts with an article, {w} are described in words next to the opponent's name: {a} agree, {d} differ. Most differences are fights the vendor's data calls KO that the articles say the referee stopped.", { n: s.checked, w: s.withText, a: s.agree, d: s.differ.length })}</p>
      {s.differ.length ? table(s.differ, t("KO or TKO: differ"), true) : <p className="text-sm text-muted">{t("None: every knockout described in words agrees with the site.")}</p>}
      {s.agreed.length > 0 && <details><summary className="cursor-pointer text-sm text-muted">{t("Agree ({n})", { n: s.agreed.length })}</summary><div className="mt-2">{table(s.agreed, t("KO or TKO: agree"), false)}</div></details>}
    </section>
  );
}

"use client";
import { useEffect, useState } from "react";
import Link from "@/components/L";
import { ScrollRegion } from "@/components/ScrollRegion";
import { useT } from "@/components/i18n";
import { api } from "@/components/hooks/useAccount";
import { divisionLabel } from "@/lib/divisions";
import type { CheckReport } from "@/lib/titles/bodies-check";

/** Round 247: the last champions check, the differences first. */
export function TitlesCheck() {
  const t = useT();
  const [data, setData] = useState<{ report: CheckReport | null } | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { void api<{ report: CheckReport | null }>("/api/review/titles/check", "GET").then((r) => { if (r.ok) setData(r.data); else setErr(r.status === 401 ? t("Sign in as an administrator or editor to see this.") : t("Not allowed.")); }); }, [t]);
  if (err) return <p className="text-muted">{err}</p>;
  if (!data) return <p className="text-muted">{t("Loading…")}</p>;
  const r = data.report;
  if (!r) return <p className="text-muted">{t("No check has been run yet. On the server: npm run champions:check")}</p>;
  const title = (x: string) => (x === "Super champion" ? t("Super champion") : t("World champion"));
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">{t("Checked {when}: {a} divisions agree, {d} differ.", { when: r.checkedAt.slice(0, 16).replace("T", " ") + " UTC", a: r.agree, d: r.differ })}</p>
      {r.failed.length > 0 && <p className="text-sm text-muted">{t("Not read: {list}", { list: r.failed.join("; ") })}</p>}
      <ScrollRegion label={t("Champions check by division")}>
        <table className="w-full text-sm">
          <caption className="sr-only">{t("Champions check by division")}</caption>
          <thead><tr className="text-start text-xs uppercase tracking-widest text-muted">
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Body")}</th><th scope="col" className="py-1 pe-3 text-start font-normal">{t("Division")}</th>
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("The body's page")}</th><th scope="col" className="py-1 pe-3 text-start font-normal">{t("Our reigns")}</th>
            <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Agree")}</th>
          </tr></thead>
          <tbody>{r.rows.map((x) => (
            <tr key={`${x.org}|${x.division}`} className={`border-t border-line ${x.agree ? "text-muted" : ""}`}>
              <th scope="row" className="py-2 pe-3 text-start font-semibold"><a href={x.page} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted">{x.org}</a></th>
              <td className="py-2 pe-3">{divisionLabel(x.division, "male", t)}</td>
              <td className="py-2 pe-3">{x.body.map((b, i) => <div key={i}>{b.name ? t.name(b.name) : t("Vacant")} <span className="text-xs text-muted">{title(b.title)}</span></div>)}</td>
              <td className="py-2 pe-3">{x.ours.length ? x.ours.map((o, i) => <div key={i}>{t.name(o.name)}{o.since ? <span className="text-xs text-muted"> {t("since {date}", { date: o.since })}</span> : null}</div>) : <span className="text-muted">{t("No current reign")}</span>}</td>
              <td className="py-2 pe-3">{x.agree ? t("Yes") : <strong>{t("No")}</strong>}</td>
            </tr>
          ))}</tbody>
        </table>
      </ScrollRegion>
      {r.ratings && <section className="space-y-2">
        <h2 className="font-display text-2xl font-bold uppercase">{t("Rated by the WBC in another division")}</h2>
        <p className="text-sm text-muted">{t("{read} fighters in the WBC's ratings, {held} of them on the site; {n} are rated in a division other than the one we give them (a fighter moving between divisions, or our division out of date). The widest gaps come first.", { read: r.ratings.read, held: r.ratings.held, n: r.ratings.elsewhere.length })}</p>
        <table className="w-full text-sm"><caption className="sr-only">{t("Rated by the WBC in another division")}</caption><thead><tr className="text-xs uppercase tracking-widest text-muted">
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Fighter")}</th><th scope="col" className="py-1 pe-3 text-start font-normal">{t("WBC rating")}</th><th scope="col" className="py-1 pe-3 text-start font-normal">{t("Our division")}</th>
        </tr></thead><tbody>{r.ratings.elsewhere.map((x) => (
          <tr key={`${x.name}|${x.wbcDivision}`} className="border-t border-line">
            <th scope="row" className="py-1 pe-3 text-start font-normal">{x.slug ? <Link href={`/boxers/${x.slug}`} className="underline decoration-dotted">{t.name(x.name)}</Link> : t.name(x.name)}</th>
            <td className="py-1 pe-3">{t("No. {n} at {division}", { n: x.wbcRank, division: divisionLabel(x.wbcDivision, "male", t) })}</td>
            <td className="py-1 pe-3">{x.ours ? divisionLabel(x.ours, "male", t) : <span className="text-muted">{t("Not known")}</span>}{x.gap && x.gap >= 3 ? <strong className="ms-2 text-xs">{t("{n} divisions apart", { n: x.gap })}</strong> : null}</td>
          </tr>
        ))}</tbody></table>
      </section>}
    </div>
  );
}

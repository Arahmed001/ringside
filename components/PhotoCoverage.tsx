"use client";
import { useEffect, useState } from "react";
import Link from "@/components/L";
import { useT } from "@/components/i18n";
import { api } from "@/components/hooks/useAccount";
import { divisionLabel } from "@/lib/divisions";

type Source = "commons" | "promoter" | "body" | "news" | "recorded" | "none";
interface Row { division: string; sex: "male" | "female"; ranked: number; withPhoto: number; by: Record<Source, number>; missing: { slug: string; name: string; rank: number }[] }
interface Data { rows: Row[]; totals: { ranked: number; withPhoto: number; by: Record<Source, number> }; allFighters: { total: number; withPhoto: number } }

/** Round 244: picture coverage of the rankings (top 25 a division), by source, with the ranked fighters still drawn. */
export function PhotoCoverage() {
  const t = useT();
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { void api<Data>("/api/review/photos/coverage", "GET").then((r) => { if (r.ok) setData(r.data); else setErr(r.status === 401 ? t("Sign in as an administrator or editor to see this.") : t("Not allowed.")); }); }, [t]);
  if (err) return <p className="text-muted">{err}</p>;
  if (!data) return <p className="text-muted">{t("Loading…")}</p>;
  const label: Record<Source, string> = { commons: t("Wikimedia Commons"), promoter: t("Promoters' sites"), body: t("Sanctioning bodies' sites"), news: t("News stories"), recorded: t("Recorded by an editor"), none: t("Drawn portrait") };
  const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) : 0);
  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="card p-4"><div className="text-xs uppercase tracking-widest text-muted">{t("Ranked fighters with a picture")}</div><div className="font-display text-3xl font-bold">{data.totals.withPhoto} / {data.totals.ranked} <span className="text-muted">({pct(data.totals.withPhoto, data.totals.ranked)}%)</span></div></div>
        <div className="card p-4"><div className="text-xs uppercase tracking-widest text-muted">{t("All fighters with a picture")}</div><div className="font-display text-3xl font-bold">{data.allFighters.withPhoto.toLocaleString("en-US")} / {data.allFighters.total.toLocaleString("en-US")}</div></div>
        <div className="card p-4 text-sm"><div className="text-xs uppercase tracking-widest text-muted">{t("Where the ranked pictures came from")}</div>
          {(["commons", "promoter", "body", "news", "recorded"] as Source[]).map((s) => <div key={s} className="flex justify-between"><span>{label[s]}</span><span className="font-semibold">{data.totals.by[s]}</span></div>)}
        </div>
      </div>
      <table className="w-full text-start text-sm">
        <caption className="sr-only">{t("Picture coverage by division")}</caption>
        <thead><tr className="text-xs uppercase tracking-widest text-muted">
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Division")}</th>
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("With a picture")}</th>
          {(["commons", "promoter", "body", "news", "recorded"] as Source[]).map((s) => <th key={s} scope="col" className="py-1 pe-3 text-start font-normal">{label[s]}</th>)}
          <th scope="col" className="py-1 text-start font-normal">{t("Still drawn (rank)")}</th>
        </tr></thead>
        <tbody>{data.rows.map((r) => (
          <tr key={`${r.sex}-${r.division}`} className="border-t border-line align-top">
            <th scope="row" className="py-2 pe-3 text-start font-normal">{divisionLabel(r.division, r.sex, t)}</th>
            <td className="py-2 pe-3 font-semibold">{r.withPhoto} / {r.ranked}</td>
            {(["commons", "promoter", "body", "news", "recorded"] as Source[]).map((s) => <td key={s} className="py-2 pe-3">{r.by[s] || "–"}</td>)}
            <td className="py-2 [overflow-wrap:anywhere]">{r.missing.length ? r.missing.map((m, i) => <span key={m.slug}>{i ? ", " : ""}<Link href={`/boxers/${m.slug}`} className="underline decoration-dotted hover:text-ink">{t.name(m.name)}</Link> <span className="text-muted">#{m.rank}</span></span>) : <span className="text-muted">{t("none")}</span>}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

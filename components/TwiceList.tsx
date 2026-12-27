"use client";
import { useEffect, useState } from "react";
import Link from "@/components/L";
import { useT } from "@/components/i18n";
import { ScrollRegion } from "@/components/ScrollRegion";
import { api } from "@/components/hooks/useAccount";
import type { StandIn, TwiceReportItem } from "@/lib/bouts-twice";

/** Round 281 (the owner's option 2): the pairs, newest first, each with Wikipedia's word and the copy to keep; the drafted entries together at the end. */
export function TwiceList() {
  const t = useT();
  const [data, setData] = useState<{ items: TwiceReportItem[]; standIns: StandIn[] } | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { void api<{ items: TwiceReportItem[]; standIns: StandIn[] }>("/api/review/twice", "GET").then((r) => { if (r.ok) setData(r.data); else setErr(r.status === 401 ? t("Sign in as an administrator or editor to see this.") : t("Not allowed.")); }); }, [t]);
  if (err) return <p className="text-muted">{err}</p>;
  if (!data) return <p className="text-muted">{t("Loading…")}</p>;
  if (!data.items.length) return <p className="text-muted">{t("No held fight looks like the same fight twice.")}</p>;
  const drafts = data.items.map((x) => x.draft).filter(Boolean);
  const outcome: Record<string, string> = { win: t("win"), loss: t("loss"), draw: t("draw") };
  return (
    <div className="space-y-8">
      <ul className="space-y-4">
        {data.items.map(({ pair: p, advice: a }) => (
          <li key={`${p.a.bout}-${p.b.bout}`} className="rounded border border-line p-4">
            <div className="font-semibold">{p.fighterSlug ? <Link href={`/boxers/${p.fighterSlug}`} className="underline decoration-dotted">{t.name(p.fighter)}</Link> : t.name(p.fighter)} · {outcome[p.outcome]}</div>
            <ul className="mt-2 space-y-1 text-sm">
              {([["a", p.a], ["b", p.b]] as const).map(([k, x]) => (
                <li key={k}>
                  <Link href={`/bouts/${x.bout}`} className="underline decoration-dotted">{t("v {name}", { name: t.name(x.opponent) })}</Link> <span dir="ltr">{x.method ?? "?"} · {x.date}</span>
                  {a.keep === k && <span className="ms-2 text-xs font-semibold text-gold">{t("keep")}</span>}
                  {a.wiki[k] !== null && <div className="text-xs text-muted" dir="ltr">{t("Wikipedia:")} {a.wiki[k]}</div>}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-sm text-muted" dir="ltr">{a.why}</p>
            {a.dateNote && <p className="mt-1 text-xs text-muted" dir="ltr">{a.dateNote}</p>}
          </li>
        ))}
      </ul>
      {data.standIns.length > 0 && <section className="space-y-2">
        <h2 className="font-display text-2xl font-bold uppercase">{t("Profiles that stand in for each other")}</h2>
        <p className="text-sm text-muted">{t("Two opponent profiles that turn up together on one day for more than one fighter: one is likely credited with the other's fights.")}</p>
        <ul className="space-y-1 text-sm">{data.standIns.map((s) => <li key={`${s.a}|${s.b}`} dir="ltr">{s.a} / {s.b} ({s.fighters.join(", ")}): {s.standIn ? `${s.standIn}: ${s.why}` : s.why}</li>)}</ul>
      </section>}
      <section className="space-y-2">
        <h2 className="font-display text-2xl font-bold uppercase">{t("Drafted corrections")}</h2>
        <p className="text-sm text-muted">{t("Entries for the site's fight correction file, for the pairs with a suggested copy. Nothing is written: an entry goes in only on the owner's word.")}</p>
        {drafts.length ? <ScrollRegion label={t("Drafted corrections")}><pre className="rounded border border-line p-3 text-xs" dir="ltr">{JSON.stringify(drafts, null, 1)}</pre></ScrollRegion> : <p className="text-sm text-muted">{t("None: no pair has a suggested copy.")}</p>}
      </section>
    </div>
  );
}

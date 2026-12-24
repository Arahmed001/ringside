"use client";
import { useEffect, useState } from "react";
import Link from "@/components/L";
import { ScrollRegion } from "@/components/ScrollRegion";
import { useT } from "@/components/i18n";
import { api } from "@/components/hooks/useAccount";
import type { HandOver, Side } from "@/lib/watch/handover";

/** Round 253 (the owner's option 1): the hand-overs, those the vendor tells differently first. */
export function HandoverList() {
  const t = useT();
  const [items, setItems] = useState<HandOver[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { void api<{ items: HandOver[] }>("/api/review/handover", "GET").then((r) => { if (r.ok) setItems(r.data.items); else setErr(r.status === 401 ? t("Sign in as an administrator or editor to see this.") : t("Not allowed.")); }); }, [t]);
  if (err) return <p className="text-muted">{err}</p>;
  if (!items) return <p className="text-muted">{t("Loading…")}</p>;
  if (!items.length) return <p className="text-muted">{t("Nothing has been handed over yet. It happens after a vendor update that brings a fight added from Wikipedia.")}</p>;
  const label: Record<string, string> = { winner: t("Winner"), method: t("Method"), endRound: t("Round it ended"), rounds: t("Scheduled rounds"), result: t("Result"), end_round: t("Round it ended") };
  const show = (s: Side) => `${s.winner ? t.name(s.winner) : t("No winner")} · ${s.method ?? "?"}${s.endRound ? ` R${s.endRound}` : ""}${s.rounds ? ` / ${s.rounds}` : ""}`;
  const differ = items.filter((h) => h.differs.length), same = items.filter((h) => !h.differs.length);
  const table = (rows: HandOver[], caption: string) => (
    <ScrollRegion label={caption}>
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead><tr className="text-xs uppercase tracking-widest text-muted">
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Fight")}</th>
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Approved from Wikipedia")}</th>
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("The vendor's")}</th>
          <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Corrections moved (they stand over the vendor's)")}</th>
        </tr></thead>
        <tbody>{rows.map((h) => (
          <tr key={`${h.wikiBoutId}-${h.at}`} className="border-t border-line align-top">
            <th scope="row" className="py-2 pe-3 text-start font-normal"><Link href={`/bouts/${h.vendorBoutId}`} className="font-semibold underline decoration-dotted">{h.fight}</Link><div className="text-xs text-muted">{h.vendorDate}{h.date !== h.vendorDate ? ` (${t("Wikipedia: {date}", { date: h.date })})` : ""} · {t("handed over {when}", { when: h.at.slice(0, 10) })}</div></th>
            <td className="py-2 pe-3" dir="ltr">{show(h.wiki)}</td>
            <td className="py-2 pe-3" dir="ltr">{show(h.vendor)}{h.differs.length > 0 && <div className="mt-1 text-xs font-semibold text-gold" dir="auto">{t("differs in: {list}", { list: h.differs.map((d) => label[d] ?? d).join(", ") })}</div>}</td>
            <td className="py-2 pe-3">{h.carried.length ? h.carried.map((c) => label[c] ?? c).join(", ") : <span className="text-muted">{t("None")}</span>}</td>
          </tr>
        ))}</tbody>
      </table>
    </ScrollRegion>
  );
  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h2 className="font-display text-2xl font-bold uppercase">{t("Told differently")}</h2>
        {differ.length ? table(differ, t("Hand-overs where the vendor tells the fight differently")) : <p className="text-sm text-muted">{t("None: the vendor tells every handed-over fight as it was approved.")}</p>}
      </section>
      {same.length > 0 && <section className="space-y-2">
        <h2 className="font-display text-2xl font-bold uppercase">{t("The same")}</h2>
        {table(same, t("Hand-overs where the two agree"))}
      </section>}
    </div>
  );
}

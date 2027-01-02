import { notFound } from "next/navigation";
import Link from "@/components/L";
import { getWorld } from "@/lib/world";
import { beltBySlug, beltLabel, beltStats, type Belt, type Reign } from "@/lib/lineage";
import { divisionLabel, listKey, rankedIn, slugifyDivision } from "@/lib/divisions";
import { Headshot } from "@/components/Portrait";
import { ReignTimeline } from "@/components/ReignTimeline";
import { SectionTitle, Stat } from "@/components/ui";
import { fmtDate, methodLabel } from "@/lib/format";
import { getT } from "@/lib/i18n/server";
import { msg } from "@/lib/i18n/t";
import { metaFor } from "@/lib/seo-server";
import { BreadcrumbLd, JsonLd } from "@/components/JsonLd";
import type { World } from "@/lib/world";
import type { T } from "@/lib/i18n/t";
import { CreditedPicture } from "@/components/CreditedPicture";
import { bodyCode } from "@/lib/bodies";
import { abs } from "@/lib/seo";
import { localePath } from "@/lib/i18n/config";

export const generateMetadata = ({ params }: { params: Promise<{ locale: string; slug: string }> }) =>
  metaFor(params, async ({ slug }, t) => {
    const w = await getWorld();
    const b = beltBySlug(w, slug);
    if (!b) return { path: `/titles/${slug}`, title: t("Title lineage"), description: t("The line of champions for one belt.") };
    return { path: `/titles/${b.slug}`, title: t("{belt}: {division} champions", { belt: beltLabel(b, t), division: divisionLabel(b.division, b.sex, t) }), description: beltDescription(w, b, t) };
  });

/** What the page is, in a sentence: the search snippet and the dataset's description say the same thing. */
function beltDescription(w: World, b: Belt, t: T): string {
  const s = beltStats(w, b);
  const champ = b.current ? w.byId.get(b.current.boxerId) : undefined;
  return t("Every {division} champion of the {belt}: {n} reigns by {champions} fighters, {defences} title defences{current}.", {
    division: divisionLabel(b.division, b.sex, t), belt: beltLabel(b, t), n: b.reigns.length, champions: s.champions, defences: s.totalDefenses,
    current: b.listed || (champ && !b.stale) ? t(", current champion {name}", { name: t.name(b.listed?.name ?? champ!.name) }) : "",
  });
}

const HOW = { second: msg("Champion beside another: the WBA had two at the time"), listed: msg("Champion by Wikipedia's list: no fight on this site shows how"), awarded: msg("Awarded the title with no fight"), raised: msg("Interim champion, made champion with no fight"), won: msg("Won the belt"), vacant: msg("Won the vacant belt"), first: msg("First champion on record"), inherited: msg("Champion from this fight at the latest") } as const;
const ENDED = { second: msg("The WBA had a second champion"), died: msg("Died as champion"), discontinued: msg("The Ring stopped naming a champion"), dropped: msg("The body did away with the division"), lost: msg("Lost it in the ring"), vacated: msg("Belt vacated"), passed: msg("No longer champion by the next fight for the title"), promoted: msg("Won the full title"), stripped: msg("Stripped of the title"), retired: msg("Retired as champion"), gaveup: msg("Gave up the title"), recess: msg("Made champion in recess"), raised: msg("Moved up to a higher title"), elsewhere: msg("Reign over by Wikipedia's list") } as const;

export default async function BeltPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const t = await getT();
  const w = await getWorld();
  const belt = beltBySlug(w, slug);
  if (!belt) notFound();
  const s = beltStats(w, belt);
  const champ = belt.current ? w.byId.get(belt.current.boxerId) : undefined;
  const name = (id: number | null) => (id === null ? "" : t.name(w.byId.get(id)?.name ?? ""));
  const reigns = [...belt.reigns].reverse();
  const code = bodyCode(belt.orgName), beltPicture = code ? w.beltPicture(code) : null;
  const named = belt.listed && belt.listed.boxerId !== null ? w.byId.get(belt.listed.boxerId) : undefined;
  const listSource = w.listedReigns?.get(listKey(code ?? belt.orgName, belt.division, belt.sex))?.[0]?.source;
  const bout = (r: Reign) => (r.boutId === null ? undefined : w.boutById.get(r.boutId));
  const days = (n: number) => (n >= 730 ? t("{n} years", { n: (n / 365.25).toFixed(1) }) : n >= 60 ? t("{n} months", { n: Math.round(n / 30.4) }) : t.n(n, "{n} day", "{n} days"));

  return (
    <div className="space-y-10">
      <BreadcrumbLd locale={t.locale} trail={[{ name: t("Title lineages"), path: "/titles" }, { name: beltLabel(belt, t), path: `/titles/${belt.slug}` }]} />
      <JsonLd data={{ "@type": "Dataset", name: `${beltLabel(belt, t)} · ${divisionLabel(belt.division, belt.sex, t)}`, description: beltDescription(w, belt, t), url: abs(localePath(t.locale, `/titles/${belt.slug}`)), inLanguage: t.locale, creator: { "@type": "Organization", name: "Ringside" } }} />
      <div className="flex flex-wrap items-start justify-between gap-6">
       <div>
        <div className="eyebrow mb-2"><Link href="/titles" className="inline-block py-1 hover:text-ink">{t("Title lineages")}</Link> · {divisionLabel(belt.division, belt.sex, t)}</div>
        <h1 className="font-display text-5xl font-extrabold uppercase leading-none">{beltLabel(belt, t)}</h1>
        <p className="mt-2 text-muted">{divisionLabel(belt.division, belt.sex, t)} · {t("{from} to {to}", { from: fmtDate(belt.firstDate, { month: "short", year: "numeric" }, t.locale), to: fmtDate(belt.lastDate, { month: "short", year: "numeric" }, t.locale) })} · <Link href={`/rankings/${slugifyDivision(rankedIn(belt.division))}${belt.sex === "female" ? "?sex=female" : ""}`} className="hover:text-ink">{t("Division rankings")}</Link></p>
       </div>
       {beltPicture && code && <CreditedPicture picture={beltPicture} alt={t("A {body} championship belt", { body: code })} imgClassName="max-h-28" />}
      </div>

      {belt.listed && (
        <div className="card flex flex-wrap items-center gap-5 p-5">
          {named && <Headshot boxer={named} size={88} />}
          <div className="min-w-0">
            <div className="eyebrow mb-1">{t("Current champion")}</div>
            <div className="font-display text-4xl font-extrabold leading-tight">{named ? <Link href={`/boxers/${named.slug}`} className="hover:text-gold">{t.name(named.name)}</Link> : t.name(belt.listed.name)}</div>
            <div className="text-sm text-muted">{t("since {date}", { date: fmtDate(belt.listed.start, undefined, t.locale) })}</div>
            {listSource && <p className="mt-1 text-xs text-muted">{t("The fights on this site do not show how they became champion. From Wikipedia (CC BY-SA 4.0):")}{" "}
              <a href={`https://en.wikipedia.org/wiki/${listSource}`} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted hover:text-ink"><span lang="en" dir="ltr">{listSource.replace(/_/g, " ")}</span></a></p>}
          </div>
        </div>
      )}

      {!belt.listed && champ && belt.current && (
        <Link href={`/boxers/${champ.slug}`} className="card card-hover flex flex-wrap items-center gap-5 p-5">
          <Headshot boxer={champ} size={88} />
          <div className="min-w-0">
            <div className="eyebrow mb-1">{belt.stale ? t("Last champion on record (the belt looks dormant)") : t("Current champion")}</div>
            <div className="font-display text-4xl font-extrabold leading-tight">{t.name(champ.name)}</div>
            <div className="text-sm text-muted">{t("since {date}", { date: fmtDate(belt.current.start, undefined, t.locale) })} · {days(belt.current.days)} · {t.n(belt.current.defenses.length, "{n} defence", "{n} defences")}</div>
          </div>
        </Link>
      )}

      <section className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label={t("Champions")} value={s.champions} sub={t.n(belt.reigns.length, "{n} reign", "{n} reigns")} />
        <Stat label={t("Title fights")} value={belt.titleFights} sub={t("decided or drawn")} />
        <Stat label={t("Total defences")} value={s.totalDefenses} />
        <Stat label={t("Longest reign")} value={s.longest ? days(s.longest.days) : "–"} sub={s.longest ? name(s.longest.boxerId) : undefined} />
        <Stat label={t("Most defences")} value={s.mostDefenses?.defenses.length ?? 0} sub={s.mostDefenses ? name(s.mostDefenses.boxerId) : undefined} />
      </section>

      <section>
        <SectionTitle eyebrow={t("Through time")} title={t("The line of champions")} />
        <div className="card p-5"><ReignTimeline w={w} belt={belt} /><p className="mt-3 text-xs text-muted">{t("Each bar is one reign; gaps are periods when the belt was vacant, or when it is not known who held it. Hover for dates and defences.")}</p></div>
      </section>

      <section>
        <SectionTitle eyebrow={t("Newest first")} title={t("Every reign")} />
        {listSource && belt.reigns.some((r) => r.boutId === null || (r.end && r.endedByBoutId === null)) && (
          <p className="-mt-3 mb-4 text-xs text-muted">{t("Reigns that ended outside the ring, champions made without a fight, and champions whom no fight on this site shows are from Wikipedia (CC BY-SA 4.0):")}{" "}
            <a href={`https://en.wikipedia.org/wiki/${listSource}`} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted hover:text-ink"><span lang="en" dir="ltr">{listSource.replace(/_/g, " ")}</span></a>
          </p>
        )}
        <div className="space-y-3">
          {reigns.map((r) => {
            const who = w.byId.get(r.boxerId);
            const b = bout(r);
            const lostTo = r.endedBy === "lost" && r.endedByBoutId ? w.boutById.get(r.endedByBoutId) : null;
            const winnerName = lostTo?.winnerId ? name(lostTo.winnerId) : "";
            return (
              <article key={r.n} className="card min-w-0 p-4">
                <div className="flex flex-wrap items-center gap-4">
                  <span className="w-8 font-display text-2xl font-bold text-gold tabular">{r.n}</span>
                  {who && <Headshot boxer={who} size={52} />}
                  <div className="min-w-[11rem] flex-1">
                    <Link href={`/boxers/${who?.slug ?? ""}`} className="font-display text-2xl font-bold leading-tight hover:text-gold">{name(r.boxerId)}</Link>
                    <div className="text-xs text-muted">
                      {t(HOW[r.how])}{r.opponentId ? ` · ${t("beat {name}", { name: name(r.opponentId) })}` : ""}{b ? <> · <Link href={`/bouts/${b.id}`} className="hover:text-ink">{fmtDate(r.start, { month: "short", day: "numeric", year: "numeric" }, t.locale)}, {methodLabel(b.method, b.endRound, t)}</Link></> : ` · ${fmtDate(r.start, { month: "short", day: "numeric", year: "numeric" }, t.locale)}`}
                    </div>
                  </div>
                  <div className="w-full text-sm sm:w-auto sm:text-end">
                    <div className="tabular"><b>{!r.endBy ? days(r.days) : r.days ? t("at least {time}", { time: days(r.days) }) : t("length not known")}</b> · {t.n(r.defenses.length, "{n} defence", "{n} defences")}{r.draws ? ` · ${t.n(r.draws, "{n} draw", "{n} draws")}` : ""}</div>
                    <div className="text-xs text-muted">
                      {r.end ? `${t(ENDED[r.endedBy!])}${winnerName ? ` · ${t("to {name}", { name: winnerName })}` : ""} · ${r.endBy ? t("by {date}", { date: fmtDate(r.end, { month: "short", year: "numeric" }, t.locale) }) : fmtDate(r.end, r.endYearOnly ? { year: "numeric" } : { month: "short", year: "numeric" }, t.locale)}` : belt.stale ? t("reign still on the books") : t("current champion")}
                    </div>
                  </div>
                </div>
                {r.defenses.length > 0 && (
                  <details className="mt-3 text-sm">
                    <summary className="cursor-pointer py-1.5 text-muted hover:text-ink">{t.n(r.defenses.length, "{n} defence", "{n} defences")}</summary>
                    <ul className="mt-2 grid gap-1 sm:grid-cols-2">
                      {r.defenses.map((d) => (
                        <li key={d.boutId}><Link href={`/bouts/${d.boutId}`} className="hover:text-gold">{fmtDate(d.date, { month: "short", year: "numeric" }, t.locale)} · {t("beat {name}", { name: name(d.opponentId) })} · {methodLabel(d.method, d.endRound, t)}</Link></li>
                      ))}
                    </ul>
                  </details>
                )}
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}

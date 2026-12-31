import { careerStrip } from "@/lib/career-strip";
import { CareerStrip } from "@/components/CareerStrip";
import { ScrollRegion } from "@/components/ScrollRegion";
import Link from "@/components/L";
import { localePath } from "@/lib/i18n/config";
import { abs } from "@/lib/seo";
import { BreadcrumbLd, JsonLd } from "@/components/JsonLd";
import { isListedBoxer } from "@/lib/sitemap";
import { CareerMoneyCard } from "@/components/Money";
import { TitlesCard, NextFightCard } from "@/components/TitlesCard";
import { BoxerRecords } from "@/components/Awards";
import { notFound, permanentRedirect } from "next/navigation";
import { careerView, getWorld, knockouts, koView, recordStr } from "@/lib/world";
import { countrySlug } from "@/lib/countries";
import { getDb } from "@/lib/db";
import { accountEmbeds } from "@/lib/importers/social";
import { SocialPosts } from "@/components/SocialPosts";
import { isKnown, orDash, wikipediaUrl } from "@/lib/facts";
import { boxerPageNotes } from "@/lib/accounts/corrections";
import { CorrectionNotes, type NoteRow } from "@/components/CorrectionNotes";
import { rankOf } from "@/lib/rankings";
import { similarTo, archetype, ARCH_COLOR } from "@/lib/style";
import { rulesReport } from "@/lib/ai";
import { predict } from "@/lib/predict";
import { divisionInfo, divisionLabel, limitLabel, slugifyDivision } from "@/lib/divisions";
import { Headshot } from "@/components/Portrait";
import { Sparkline, Radar, Donut } from "@/components/charts";
import { PhotoSubmit } from "@/components/PhotoSubmit";
import { ScoutingReport } from "@/components/ScoutingReport";
import { WatchButton } from "@/components/Watch";
import { ShareButton } from "@/components/ShareButton";
import { PrintButton } from "@/components/PrintButton";
import { FighterPrintSheet, type PrintRow } from "@/components/FighterPrintSheet";
import { BoutLine, BoxerCard, ResultPill, SectionTitle, Stat } from "@/components/ui";
import { JumpNav } from "@/components/JumpNav";
import { Discussion } from "@/components/Discussion";
import { NewsList } from "@/components/NewsList";
import { newsForFighter, videosForFighter } from "@/lib/news/read";
import { suppliesTotals } from "@/lib/supplier-totals";
import { Videos } from "@/components/Videos";
import { Social } from "@/components/Social";
import { postsFor } from "@/lib/social/store";
import { form as formOf, goingIn, resultFor, since, type Since } from "@/lib/glance";
import { highlightsOf } from "@/lib/highlights";
import { numbersOf } from "@/lib/by-the-numbers";
import { outcomesByYear } from "@/lib/outcomes-by-year";
import { OutcomesByYear } from "@/components/OutcomesByYear";
import { lateRoundsOf, clearDecisionsOf } from "@/lib/late-rounds";
import { opponentsLastFive } from "@/lib/opponents-last-five";
import { reachIndex } from "@/lib/reach";
import { finishRoundsOf } from "@/lib/finish-rounds";
import { oppositionOf } from "@/lib/opposition";
import { countryName, flag, fmtDate, fmtPartialDate, hasCountry, methodLabel, pct } from "@/lib/format";
import { msg } from "@/lib/i18n/t";
import { countsInRecord, isDecision, isStoppage } from "@/lib/methods";
import { EDIT_SOURCE } from "@/lib/accounts/edit-source";
import { boxerTeam, currentOf, monthsWithCurrentTrainer, ROLE_LABEL } from "@/lib/team";
import { avgRehydration, missCount, weightHistory } from "@/lib/weights";
import { TeamTimeline, type TimelineRow } from "@/components/TeamTimeline";
import { WeightChart } from "@/components/WeightChart";
import { getT } from "@/lib/i18n/server";
import { metaFor } from "@/lib/seo-server";

export const generateMetadata = ({ params }: { params: Promise<{ locale: string; slug: string }> }) =>
  metaFor(params, async ({ slug }, t) => {
    const b = (await getWorld()).bySlug.get(slug);
    if (!b) return { path: `/boxers/${slug}`, title: t("Fighter"), description: t("Fighter profile on Ringside: record, ratings, team and fight history.") };
    return {
      path: `/boxers/${b.slug}`, type: "profile" as const, title: t.name(b.name), noindex: !isListedBoxer(b), // a fighter with no fights on record is a name and nothing else
      // round 237: a profile with no fights held (a Hall of Famer added from Wikidata) is not described by a record and a rating it does not have
      description: b.bouts === 0 ? t("{name}: profile, title history and honours on Ringside. No fights of theirs are held yet.", { name: t.name(b.name) }) : ((v) => !knockouts(b) // a career held in part whose knockouts the supplier does not give: the record alone
        ? (hasCountry(b.country)
          ? t("{name}: {division} boxer from {country}. Record {record} and a {rating} Elo rating. Fight history, team, weigh-ins and scouting report.", v)
          : t("{name}: {division} boxer. Record {record} and a {rating} Elo rating. Fight history, team, weigh-ins and scouting report.", v))
        : hasCountry(b.country) // a fighter stored as "Unknown" is never "from Unknown"
        ? t("{name}: {division} boxer from {country}. Record {record} with {kos} KOs and a {rating} Elo rating. Fight history, team, weigh-ins and scouting report.", v)
        : t("{name}: {division} boxer. Record {record} with {kos} KOs and a {rating} Elo rating. Fight history, team, weigh-ins and scouting report.", v))({
        name: t.name(b.name), division: divisionLabel(b.weightClass, b.sex, t), country: countryName(b.country, t.locale), record: recordStr(b), kos: koView(b).kos, rating: Math.round(b.rating),
      }),
    };
  });

const ROLE_WORD: Record<string, string> = { trainer: "Trainer", referee: "Referee", promoter: "Promoter", manager: "Manager", writer: "Writer", official: "Official" };

export default async function BoxerPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const t = await getT();
  const w = await getWorld();
  const b = w.bySlug.get(slug);
  if (!b) notFound();
  if (b.slug !== slug) permanentRedirect(localePath(t.locale, `/boxers/${b.slug}`)); // a profile merged into this one (data/corrections/fighters.json)
  const career = careerView(b);
  const ko = koView(b);
  // no knockout figure to show: the career is held in part, the supplier gives no knockouts, and none of the wins are held (0 of 0 is not "0% of wins")
  const koUnknown = knockouts(b) === null && b.wins === 0;
  const koStat = koUnknown ? { value: "–", sub: t("No wins held") } : { value: String(ko.kos), sub: t("{p} of wins", { p: pct(ko.rate) }) };
  const bouts = w.boutsByBoxer.get(b.id) ?? [];
  const done = bouts.filter((x) => !x.upcoming).slice().reverse(); // includes cancelled bouts, shown with a chip
  const completed = done.filter((x) => countsInRecord(x.method));
  const upcoming = bouts.find((x) => x.upcoming);
  // the facts a fan looks for first: how the last five went, how long ago the last fight was, and each opponent as they were going into the fight
  const recent = formOf(bouts, b.id);
  const lastDone = [...bouts].reverse().find((x) => resultFor(x, b.id) !== null);
  const ago = lastDone ? since(w.today, lastDone.date) : null;
  const lastFought = (x: Since) => x.n === 0 && x.unit === "days" ? t("Last fought today") : x.unit === "days" ? t.n(x.n, "Last fought {n} day ago", "Last fought {n} days ago") : x.unit === "months" ? t.n(x.n, "Last fought {n} month ago", "Last fought {n} months ago") : t.n(x.n, "Last fought {n} year ago", "Last fought {n} years ago");
  const highlights = highlightsOf(bouts, b.id, w.boutPre);
  // counted from every fight, so only for a career held whole (from part of one these would be wrong in a way that reads as right)
  const careerStripOf = career.source !== "loaded" ? careerStrip({ dates: completed.map((x) => x.date), total: career.total, turnedPro: b.turnedPro, debutDate: b.debutDate }) : null;
  const numbers = career.source === "loaded" ? numbersOf(bouts, b.id, (id) => w.eventById.get(id)) : null;
  const yearsOut = career.source === "loaded" ? outcomesByYear(bouts, b.id) : [];
  const late = career.source === "loaded" ? lateRoundsOf(bouts, b.id) : null;
  const clearDec = career.source === "loaded" ? clearDecisionsOf(bouts, b.id) : null;
  const lastFive = career.source === "loaded" ? opponentsLastFive(bouts, b.id, (id) => w.boutsByBoxer.get(id) ?? [], (id) => { const o = w.byId.get(id); return !!o && careerView(o).source === "loaded"; }) : null;
  const finish = career.source === "loaded" ? finishRoundsOf(bouts, b.id) : null;
  const opposition = career.source === "loaded" ? oppositionOf(bouts, b.id, (id) => w.boutPre.get(id)) : null;
  const duration = (days: number) => (days >= 730 ? t("{n} years", { n: (days / 365.25).toFixed(1) }) : days >= 60 ? t("{n} months", { n: Math.round(days / 30.4) }) : t.n(days, "{n} day", "{n} days"));
  const hl = (id: number) => { const x = w.boutById.get(id); return x ? fmtDate(x.date, { month: "short", year: "numeric" }, t.locale) : ""; };
  const hasHighlights = !!(highlights.bestWin || highlights.biggestUpset || highlights.longestStreak);
  const opponentThen = new Map<number, React.ReactNode>();
  for (const x of done) {
    if (resultFor(x, b.id) === null) continue;
    const oppId = x.redId === b.id ? x.blueId : x.redId;
    const opp = w.byId.get(oppId);
    if (!opp) continue;
    const pre = w.boutPre.get(x.id);
    const g = goingIn(w.boutsByBoxer.get(oppId) ?? [], x.id, oppId, Math.round((oppId === x.redId ? pre?.red : pre?.blue) ?? 1500), careerView(opp).source === "loaded");
    opponentThen.set(x.id, g.record ? t.rich("then <r>{record}</r>, rated {rating}", { record: g.record, rating: g.rating, r: (c) => <bdi dir="ltr">{c}</bdi> }) : g.debut ? t("then on debut, rated {rating}", { rating: g.rating }) : t("then rated {rating}", { rating: g.rating }));
  }
  const history = w.history.get(b.id) ?? [];
  const rank = rankOf(w, b);
  const div = divisionInfo(b.weightClass); // none for a fighter added from Wikidata whose division is not known (round 236)
  const a = archetype(b);
  const similar = similarTo(b, w, 4);
  const news = await newsForFighter(w, b.id);
  const videos = await videosForFighter(w, b.id);
  const earliestHeld = completed.length ? Math.min(...completed.map((x) => Number(String(x.date).slice(0, 4)))) : null; // the year of the earliest fight held, for a record counted from the fights alone
  const posts = postsFor("boxer", b.slug);
  const ownEmbeds = accountEmbeds(w.socialByBoxer.get(b.id) ?? []); // round 234
  const divBoxers = w.boxers.filter((x) => x.sex === b.sex && x.weightClass === b.weightClass && x.bouts >= 5);
  const ape = reachIndex(b, divBoxers);
  const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `\u2212${-n}` : "0");
  const norm = (v: number, arr: number[]) => { if (!arr.length) return 0.5; const mn = Math.min(...arr), mx = Math.max(...arr); return mx === mn ? 0.5 : (v - mn) / (mx - mn); };
  const radar = [
    { label: t("KO rate"), v: norm(b.koRate, divBoxers.map((x) => x.koRate)) },
    { label: t("Win rate"), v: norm(b.winRate, divBoxers.map((x) => x.winRate)) },
    { label: t("Stoppage resistance"), v: 1 - norm(b.bouts ? b.koLosses / b.bouts : 0, divBoxers.map((x) => (x.bouts ? x.koLosses / x.bouts : 0))) },
    ...(isKnown(b.reachCm) ? [{ label: t("Reach"), v: norm(b.reachCm, divBoxers.map((x) => x.reachCm).filter(isKnown)) }] : []), // an unknown reach is left off the chart, not drawn as short
    { label: t("Fights"), v: norm(b.bouts, divBoxers.map((x) => x.bouts)) },
    { label: t("Rating"), v: norm(b.rating, divBoxers.map((x) => x.rating)) },
  ];
  const methods = { KO: 0, Decision: 0, Other: 0 };
  for (const x of completed) if (x.winnerId === b.id) { if (isStoppage(x.method)) methods.KO++; else if (isDecision(x.method)) methods.Decision++; else methods.Other++; }
  // team history, weigh-ins
  const team = boxerTeam(w, b.id);
  const wHist = weightHistory(w, b.id);
  const rehydration = avgRehydration(w, b.id);
  const misses = missCount(w, b.id);
  const monthsWithTrainer = monthsWithCurrentTrainer(w, b.id);
  // the head trainer is the one honour (gold); every other role is muted and told apart by its lane label (DESIGN.md: blue is the second fighter, archetype colours are for the style map)
  const ROLE_COLOR: Record<string, string> = { head_trainer: "#d9b25f", gym: "#8d8d99", manager: "#8d8d99", promoter: "#8d8d99", strength_coach: "#8d8d99" };
  const timelineRows: TimelineRow[] = (["head_trainer", "gym", "manager", "promoter", "strength_coach"] as const)
    .filter((r) => team.get(r)?.length)
    .map((r) => ({
      label: r === "strength_coach" ? t("Strength") : t(ROLE_LABEL[r]), color: ROLE_COLOR[r],
      segments: team.get(r)!.map((v) => {
        const name = v.person ? t.name(v.person.name) : v.org ? t.name(v.org.name) : t("Unknown");
        const href = v.person ? `/people/${v.person.slug}` : v.org ? `/orgs/${v.org.slug}` : undefined;
        return { from: v.stint.start, to: v.stint.end, label: name, sub: v.record.bouts ? `${v.record.wins}-${v.record.losses}-${v.record.draws}` : undefined, href, current: v.current };
      }),
    }));
  const noted = boxerPageNotes(await getDb(), b.id);
  const noteRows: NoteRow[] = [
    ...noted.boxer,
    ...noted.bouts.map((n) => { const x = w.boutById.get(n.boutId), r = x && w.byId.get(x.redId), u = x && w.byId.get(x.blueId); return { ...n, about: { href: `/bouts/${n.boutId}`, label: r && u ? t("{a} vs {b}", { a: t.name(r.name), b: t.name(u.name) }) : t("Fight") }, names: (r && u ? [t.name(r.name), t.name(u.name)] : undefined) as [string, string] | undefined }; }),
  ];
  const community = (w.stintsByBoxer.get(b.id) ?? []).filter((x) => x.source === EDIT_SOURCE && x.personId).map((x) => ({ id: x.id, person: w.people.get(x.personId!)?.name ?? "", role: x.role, start: x.start, sourceUrl: x.sourceUrl ?? null })).filter((x) => x.person);
  const teamNow = (["head_trainer", "gym", "manager", "promoter"] as const).map((r) => ({ role: r, v: currentOf(team, r) })).filter((x) => x.v);
  const honours = w.honoursByBoxer.get(b.id) ?? [];
  const reigns = w.reignsByBoxer.get(b.id) ?? [];
  const REIGN_STATUS: Record<string, string> = {
  "super champion": msg("Super champion"), "unified champion": msg("Unified champion"), "undisputed champion": msg("Undisputed champion"),
  "regular champion": msg("Regular champion"), "interim champion": msg("Interim champion"),
};
const HONOURS_SHOWN = 8;
  const bioAge = b.birthDate ? Math.floor((Date.parse(b.deathDate ?? w.today) - Date.parse(b.birthDate)) / (365.25 * 86400000)) : null;
  let nextBlock = null as React.ReactNode;
  if (upcoming) {
    const oppId = upcoming.redId === b.id ? upcoming.blueId : upcoming.redId;
    const opp = w.byId.get(oppId)!;
    const p = predict(b, opp, t);
    nextBlock = (
      <Link href={`/compare?a=${b.slug}&b=${opp.slug}`} className="card card-hover mt-6 flex flex-wrap items-center gap-4 p-4">
        <span className="chip !border-gold/40 !text-gold live">{t("Next fight")}</span>
        <span className="text-sm">{t.rich("{date} vs <b>{name}</b>", { date: fmtDate(upcoming.date, undefined, t.locale), name: t.name(opp.name), b: (c) => <b>{c}</b> })} <span className="text-muted">(<bdi dir="ltr">{recordStr(opp)}</bdi>)</span></span>
        <span className="ms-auto text-sm">{t.rich("Model: <b>{p}%</b> win", { p: Math.round(p.pA * 100), b: (c) => <b className="text-gold">{c}</b> })}</span>
      </Link>
    );
  }

  // the one-page print version: the five latest results with how each ended, the next fight, the belts and the headline numbers
  const printRows: PrintRow[] = done.filter((x) => !x.offRecord).flatMap((x) => {
    const r = resultFor(x, b.id);
    return r === null ? [] : [{ date: fmtDate(x.date, { month: "short", day: "numeric", year: "numeric" }, t.locale), opponent: t.name(x.redId === b.id ? x.blueName : x.redName), result: r, how: methodLabel(x.method, x.endRound, t) }];
  }).slice(0, 5);
  const printNext = upcoming ? t("{date} vs {name}", { date: fmtDate(upcoming.date, undefined, t.locale), name: t.name(upcoming.redId === b.id ? upcoming.blueName : upcoming.redName) }) : null;
  const printBelts = (w.official.byBoxer.get(b.id) ?? []).filter((p) => p.sex === "male" && p.place === "champion")
    .map((p) => (p.titleType === "interim" ? t("{body} interim champion", { body: p.body }) : p.titleType === "regular" ? t("{body} regular champion", { body: p.body }) : t("{body} champion", { body: p.body })));

  // the line under the name; a fighter with no country shows the white flag alone (a link, read out as "Unknown"), never the word
  // round 236: a fighter with no fights held (added from Wikidata) shows no style, rating, scouting report or look-alikes, which would all be made of nothing
  const noRecord = b.bouts === 0;
  // round 237: the Hall of Fame's trainers, referees, promoters and writers are shown by their work outside the ring
  const roles = b.roles ?? [];
  const died = b.deathDate ?? null;
  const headFacts = [died ? t("Died {date}", { date: fmtDate(died, undefined, t.locale) }) : b.age !== null ? t("Age {age}", { age: b.age }) : null, b.stance ? t(b.stance) : null, b.turnedPro !== null ? t("Pro since {year}", { year: b.turnedPro }) : null].filter((x): x is string => !!x);
  return (
    <>
    <div className="space-y-10 no-print">
      <BreadcrumbLd locale={t.locale} trail={[{ name: t("Fighters"), path: "/boxers" }, { name: t.name(b.name), path: `/boxers/${b.slug}` }]} />
      <JsonLd data={{
        "@type": "Person", name: t.name(b.name), ...(t.name(b.name) !== b.name ? { alternateName: [b.name] } : {}), jobTitle: "Professional boxer",
        nationality: { "@type": "Country", name: b.country }, ...(b.birthDate ? { birthDate: b.birthDate } : {}), ...(b.photoUrl ? { image: b.photoUrl.startsWith("/") ? abs(b.photoUrl) : b.photoUrl } : {}),
        ...(isKnown(b.heightCm) ? { height: { "@type": "QuantitativeValue", value: b.heightCm, unitCode: "CMT" } } : {}), url: abs(localePath(t.locale, `/boxers/${b.slug}`)), inLanguage: t.locale,
        ...(b.wikidataId ? { sameAs: [`https://www.wikidata.org/wiki/${b.wikidataId}`] } : {}),
      }} />
      <section className="rise grid gap-8 md:grid-cols-[auto_1fr]">
        <div className="mx-auto md:mx-0">
          <Headshot boxer={b} size={200} priority className="shadow-2xl shadow-black/60" />
          {b.photoCredit && (
            <p className="mt-1.5 max-w-[200px] text-xs leading-snug text-muted">
              {t("Photo:")} <a href={b.photoCredit.pageUrl} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted hover:text-ink"><span lang="en" dir="ltr">{b.photoCredit.text}</span></a>
              {" · "}{b.photoCredit.source === "Recorded by the editors" ? t("Recorded by the editors") : <span lang="en" dir="ltr">{b.photoCredit.source}</span>}
            </p>
          )}
        </div>
        <div>
          <div className="flex flex-wrap items-center gap-2">
            {div ? <Link href={`/rankings/${slugifyDivision(b.weightClass)}${b.sex === "female" ? "?sex=female" : ""}`} className="chip transition hover:text-ink">{divisionLabel(b.weightClass, b.sex, t)}</Link>
              : noRecord && roles.length ? roles.map((r) => <span key={r} className="chip">{t(ROLE_WORD[r] ?? r)}</span>)
              : <span className="chip text-muted">{b.birthYear && b.birthYear < 1860 ? t("Bare-knuckle era") : t("Division not known")}</span>}
            {rank && <Link href={`/rankings/${slugifyDivision(b.weightClass)}${b.sex === "female" ? "?sex=female" : ""}`} className="chip !border-gold/50 !text-gold">{t("#{rank} {division}", { rank, division: divisionLabel(b.weightClass, b.sex, t) })}</Link>}
            {!noRecord && <span className="chip" style={{ borderColor: ARCH_COLOR[a] + "55", color: ARCH_COLOR[a] }}>{t(a)}</span>}
            {(w.official.byBoxer.get(b.id) ?? []).filter((p) => p.sex === "male").map((p) => (
              <Link key={`${p.body}${p.division}`} href={`/rankings/${slugifyDivision(p.division)}?list=${p.body.toLowerCase()}`} className="chip !border-gold/50 !text-gold" title={t("The {body} list as relayed by Boxing Data API", { body: p.body })}>
                {p.place === "champion" ? (p.titleType === "interim" ? t("{body} interim champion", { body: p.body }) : p.titleType === "regular" ? t("{body} regular champion", { body: p.body }) : t("{body} champion", { body: p.body })) : t("#{rank} {body}", { rank: p.place, body: p.body })}
              </Link>
            ))}
            {!b.active && <span className="chip">{t("Retired")}</span>}
            <span className="flex w-full gap-2 sm:ms-auto sm:w-auto"><ShareButton title={t.name(b.name)} /><PrintButton /><WatchButton slug={b.slug} /></span>
          </div>
          <h1 className="mt-3 font-display text-6xl font-extrabold uppercase leading-[.95] sm:text-7xl">{t.name(b.name)}</h1>
          {b.nickname && <div className="mt-1 font-serif text-3xl italic text-gold">“{t.name(b.nickname)}”</div>}
          <div className="mt-2 text-muted">{hasCountry(b.country)
            ? <>{flag(b.country)} <Link href={`/countries/${countrySlug(b.country)}`} className="hover:text-ink">{countryName(b.country, t.locale)}</Link>{headFacts.map((x) => ` · ${x}`).join("")}</>
            : <><Link href={`/countries/${countrySlug(b.country)}`} aria-label={countryName(b.country, t.locale)} title={countryName(b.country, t.locale)} className="hover:text-ink">{flag(b.country)}</Link>{headFacts.length ? ` ${headFacts.join(" · ")}` : ""}</>}</div>
          <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label={t("Record")} value={recordStr(b)} sub={career.source !== "loaded" ? t.n(career.total, "{n} fight in all", "{n} fights in all") : t.n(b.bouts, "{n} fight", "{n} fights")} />
            <Stat label={t("Knockouts")} value={koUnknown ? koStat.value : ko.kos} sub={koStat.sub} />
            {noRecord ? <Stat label={t("Rating")} value="–" sub={t("No fights held yet")} /> : <Stat label={t("Rating")} value={Math.round(b.rating)} sub={t("Elo-style")} countUp />}
            <Stat label={t("Reach")} value={orDash(b.reachCm, (n) => t("{n}cm", { n }))} sub={isKnown(b.heightCm) ? t("{h}cm tall · {limit}", { h: b.heightCm, limit: (div ? limitLabel(div, t) : "–") }) : (div ? limitLabel(div, t) : "–")} />
          </div>
          {recent.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              <span className="flex items-center gap-1.5">
                <span className="me-1 text-muted">{t.n(recent.length, "Last fight", "Last {n} fights")}</span>
                {recent.map((r, i) => <ResultPill key={i} r={r} />)}
              </span>
              {ago && <span className="text-muted">{lastFought(ago)}</span>}
            </div>
          )}
          {career.source === "supplier" && (
            <p className="mt-3 max-w-2xl text-xs leading-snug text-muted">
              {career.held === 0
                ? (ko.source === "supplier"
                  ? t("The record and the knockouts are the career totals from the data supplier. Ringside holds none of those {total} fights yet, so there is no fight list, and the rating is the starting one.", { total: career.total })
                  : t("The record is the career total from the data supplier. Ringside holds none of those {total} fights yet, so there is no fight list, and the rating is the starting one.", { total: career.total }))
                : ko.source === "supplier"
                ? t("The record and the knockouts are the career totals from the data supplier. Ringside holds {held} of those {total} fights, so the fight list, rating and rates on this page are built from those {held} only.", { held: career.held, total: career.total })
                : t("The record is the career total from the data supplier. Ringside holds {held} of those {total} fights, so the fight list, knockouts, rating and rates on this page are built from those {held} only.", { held: career.held, total: career.total })}
            </p>
          )}
          {b.amateurTotal && (
            <p className="mt-3 max-w-2xl text-xs leading-snug text-muted">{t("The record counts professional fights only. The data supplier’s total for this fighter, {total}, appears to count amateur bouts, so it is not shown as the record. The amateur bouts held are in the list below.", { total: `${b.amateurTotal.wins}-${b.amateurTotal.losses}-${b.amateurTotal.draws}` })}</p>
          )}
          {career.source === "loaded" && b.vendorRecord === null && b.bouts > 0 && suppliesTotals(w) && (
            <p className="mt-3 max-w-2xl text-xs leading-snug text-muted">
              {t("The data supplier gives no career total for this fighter, so the record is counted from the fights Ringside holds ({held}). Earlier fights, if there were any, are not in it.", { held: b.bouts })}
              {earliestHeld !== null && b.turnedPro !== null && earliestHeld > b.turnedPro && <> {t("Turned professional in {year}; the earliest fight held is from {first}, so earlier fights are missing.", { year: b.turnedPro, first: earliestHeld })}</>}
            </p>
          )}
          {career.source === "disputed" && (
            <p className="mt-3 max-w-2xl text-xs leading-snug text-muted">
              {t("The data supplier's career total ({total} fights) and its own fight list disagree: the list holds {held} fights, with more wins, losses or draws than that total allows. The record shown is the supplier's total; the fight list, rating and rates on this page are built from the fights held.", { held: career.held, total: career.total })}
            </p>
          )}
          {career.source !== "loaded" && careerStripOf && <CareerStrip strip={careerStripOf} />}
          {nextBlock}
        </div>
      </section>

      <JumpNav sections={[
        ...(numbers && numbers.fights >= 5 ? [{ id: "numbers", label: t("By the numbers") }] : []),
        ...(hasHighlights ? [{ id: "highlights", label: t("Career highlights") }] : []),
        { id: "profile", label: t("Profile") }, ...(noRecord ? [] : [{ id: "scouting", label: t("Scouting report") }, { id: "form", label: t("Rating history") },
        { id: "similar", label: t("Style similarity") }]), ...(news.length ? [{ id: "news", label: t("In the news") }] : []), ...(videos.length ? [{ id: "videos", label: t("Official videos") }] : []), ...(posts.length ? [{ id: "posts", label: t("Posts") }] : []), { id: "record", label: t("Fight record") }, { id: "discussion", label: t("Discussion") },
      ]} />

      {numbers && numbers.fights >= 5 && (
        <section id="numbers">
          <SectionTitle eyebrow={t("By the numbers")} title={t("Counted from every fight we hold")} />
          <div className="fill-row fill-4">
            {numbers.rounds !== null && <Stat label={t("Rounds boxed")} value={numbers.rounds} sub={t.n(numbers.fights, "{n} fight", "{n} fights")} />}
            {opposition && <Stat label={t("Opposition faced")} value={Math.round(opposition.average)} sub={t("Average rating going in · toughest: {name}, {rating}", { name: t.name(w.byId.get(opposition.strongest.opponentId)?.name ?? ""), rating: Math.round(opposition.strongest.rating) })} />}
            <Stat label={t("Went the distance")} value={pct(numbers.distance.n / numbers.distance.of)} sub={t("{n} of {of} fights", { n: numbers.distance.n, of: numbers.distance.of })} />
            {lastFive && <Stat label={t("Last five opponents")} value={`\u2066${lastFive.wins}-${lastFive.losses}${lastFive.draws ? `-${lastFive.draws}` : ""}\u2069`} sub={t("Their combined record going in: {w} wins, {l} losses", { w: lastFive.wins, l: lastFive.losses })} />}
            {numbers.quick !== null && numbers.quick > 0 && <Stat label={t("Quick wins")} value={numbers.quick} sub={t("Stopped an opponent in three rounds or fewer")} />}
            {numbers.countries.length > 0 && <Stat label={t("Fought in")} value={t.n(numbers.countries.length, "{n} country", "{n} countries")} sub={numbers.countries.slice(0, 3).map((c) => countryName(c.name, t.locale)).join(", ")} />}
            {numbers.venue && <Stat label={t("Most-fought venue")} value={t.n(numbers.venue.n, "{n} fight", "{n} fights")} sub={`${t.name(numbers.venue.name)}${numbers.venue.city ? `, ${t.name(numbers.venue.city)}` : ""}`} />}
            {numbers.busiestYear && <Stat label={t("Busiest year")} value={numbers.busiestYear.year} sub={t.n(numbers.busiestYear.n, "{n} fight", "{n} fights")} />}
            {late && <Stat label={t("Record in late rounds")} value={`\u2066${late.wins}-${late.losses}${late.draws ? `-${late.draws}` : ""}\u2069`} sub={t.n(late.fights, "{n} fight that reached round 8", "{n} fights that reached round 8")} />}
            {clearDec && <Stat label={t("Clear decisions")} value={pct(clearDec.unanimous / clearDec.wins)} sub={t("{u} of {w} decision wins were unanimous", { u: clearDec.unanimous, w: clearDec.wins })} />}
            {numbers.layoff && <Stat label={t("Longest layoff")} value={duration(numbers.layoff.days)} sub={t("{from} to {to}", { from: fmtDate(numbers.layoff.from, { month: "short", year: "numeric" }, t.locale), to: fmtDate(numbers.layoff.to, { month: "short", year: "numeric" }, t.locale) })} />}
          </div>
          {yearsOut.length >= 3 && <div className="mt-3"><OutcomesByYear years={yearsOut} /></div>}
          {finish && (
            <div className="card mt-3 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <div className="text-xs uppercase tracking-widest text-muted">{t("When the stoppages come")}</div>
                <div className="text-sm text-muted">{t("Average finish: round {avg} · most often round {round}", { avg: finish.average, round: finish.commonRound })}</div>
              </div>
              <ol className="ltr-fixed mt-3 flex h-24 items-end gap-1.5" aria-label={t("Stoppage wins by round")}>
                {finish.byRound.map((n, i) => (
                  <li key={i} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1 text-xs tabular text-muted" aria-label={t("Round {round}: {n}", { round: i + 1, n })}>
                    <span className={n ? "text-ink" : "opacity-40"}>{n}</span>
                    <span className={`w-full rounded-sm ${i + 1 === finish.commonRound ? "bg-red" : "bg-line"}`} style={{ height: `${Math.max(n ? 6 : 2, (n / Math.max(...finish.byRound)) * 52)}px` }} />
                    <span>{i + 1}</span>
                  </li>
                ))}
              </ol>
              <div className="mt-2 text-xs text-muted">{finish.finishes < finish.stoppageWins ? t("{n} of {of} stoppage wins; the others have no round on record.", { n: finish.finishes, of: finish.stoppageWins }) : t.n(finish.finishes, "{n} stoppage win", "{n} stoppage wins")}</div>
            </div>
          )}
        </section>
      )}

      {hasHighlights && (
        <section id="highlights">
          <SectionTitle eyebrow={t("Career highlights")} title={t("The best of the fights we hold")} />
          <div className="fill-row fill-3">
            {highlights.bestWin && (() => { const o = w.byId.get(highlights.bestWin!.opponentId); return o ? (
              <Link href={`/bouts/${highlights.bestWin.boutId}`} className="card card-hover p-4">
                <div className="eyebrow mb-1">{t("Best win")}</div>
                <div className="font-display text-xl font-bold leading-tight">{t.name(o.name)}</div>
                <div className="text-xs text-muted">{t("Rated {rating} going in", { rating: highlights.bestWin.opponentRating })} · {hl(highlights.bestWin.boutId)}</div>
              </Link>) : null; })()}
            {highlights.biggestUpset && (() => { const o = w.byId.get(highlights.biggestUpset!.opponentId); return o ? (
              <Link href={`/bouts/${highlights.biggestUpset.boutId}`} className="card card-hover p-4">
                <div className="eyebrow mb-1">{t("Biggest upset")}</div>
                <div className="font-display text-xl font-bold leading-tight">{t.name(o.name)}</div>
                <div className="text-xs text-muted">{t("Rated {n} points higher going in", { n: highlights.biggestUpset.gap })} · {hl(highlights.biggestUpset.boutId)}</div>
              </Link>) : null; })()}
            {highlights.longestStreak && (
              <div className="card p-4">
                <div className="eyebrow mb-1">{t("Longest winning run")}</div>
                <div className="font-display text-xl font-bold leading-tight">{t.n(highlights.longestStreak.wins, "{n} straight win", "{n} straight wins")}</div>
                <div className="text-xs text-muted">{highlights.longestStreak.endedBoutId ? t("Ended in {date}", { date: hl(highlights.longestStreak.endedBoutId) }) : t("Still going")}</div>
              </div>
            )}
          </div>
          {career.source !== "loaded" && <p className="mt-2 text-xs text-muted">{t("Worked out from the {held} fights Ringside holds, not the whole career.", { held: career.held })}</p>}
        </section>
      )}

      <section id="profile" className="grid gap-5 lg:grid-cols-[1fr_1.3fr]">
        <div className="card p-5">
          <div className="eyebrow mb-3">{t("Profile")}</div>
          <dl className="space-y-2.5 text-sm">
            {([
              [t("Born"), b.birthDate ? `${fmtDate(b.birthDate, undefined, t.locale)}${bioAge !== null && !b.deathDate ? ` (${bioAge})` : ""}${b.birthPlace ? ` · ${t.name(b.birthPlace)}` : ""}` : b.birthYear !== null ? String(b.birthYear) : null],
              [t("Died"), b.deathDate ? `${fmtDate(b.deathDate, undefined, t.locale)}${bioAge !== null ? ` (${t("aged {n}", { n: bioAge })})` : ""}` : null],
              [t("Lives in"), b.residence ? t.name(b.residence) : null],
              [t("Also known as"), b.aliases.length ? b.aliases.map((x) => t.name(x)).join(", ") : null],
              [t("Pro debut"), b.debutDate ? fmtDate(b.debutDate, undefined, t.locale) : b.turnedPro !== null ? String(b.turnedPro) : null],
              [t("Retired"), b.retiredDate ? fmtDate(b.retiredDate, undefined, t.locale) : null],
              [t("Times stopped"), ko.stopped !== null && (career.source === "loaded" || ko.source === "supplier") ? String(ko.stopped) : null], // a career held in part counts a stoppage only from the supplier's own total
              [t("Height / reach"), b.heightCm === null && b.reachCm === null ? null : `${orDash(b.heightCm, (n) => t("{n} cm", { n }))} / ${orDash(b.reachCm, (n) => t("{n} cm", { n }))}`],
            ] as [string, string | null][]).filter(([, v]) => v).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4"><dt className="text-muted">{k}</dt><dd className="text-end">{v}</dd></div>
            ))}
            {(b.wikidataId || b.boxrecId || b.ibhofId || b.olympediaId || b.wikipediaTitle) && (
              <div className="flex justify-between gap-4 border-t border-line/60 pt-2.5 text-xs"><dt className="text-muted">{t("Identifiers")}</dt><dd className="text-end text-muted">{
                [
                  b.wikidataId && <a key="wd" href={`https://www.wikidata.org/wiki/${b.wikidataId}`} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted hover:text-ink">{t("Wikidata {id}", { id: b.wikidataId })}</a>,
                  b.wikipediaTitle && <a key="wp" href={wikipediaUrl(b.wikipediaTitle)} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted hover:text-ink">{t("Wikipedia")}</a>,
                  b.ibhofId && <a key="hof" href={`http://www.ibhof.com/pages/about/inductees/${b.ibhofId}.html`} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted hover:text-ink">{t("Hall of Fame page")}</a>,
                  b.olympediaId && <a key="oly" href={`https://www.olympedia.org/athletes/${b.olympediaId}`} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted hover:text-ink">{t("Olympedia")}</a>,
                  b.boxrecId && <span key="br">{t("BoxRec ID {id}", { id: b.boxrecId })}</span>,
                ].filter(Boolean).flatMap((el, i) => (i ? [" · ", el] : [el]))
              }</dd></div>
            )}
            {(w.socialByBoxer.get(b.id) ?? []).length > 0 && (
              // round 234: the fighter's own accounts, as Wikidata records them; only the link is shown, nothing is loaded from the networks
              <div className="flex justify-between gap-4 text-xs"><dt className="text-muted">{t("Social media")}</dt><dd className="text-end text-muted">{
                (w.socialByBoxer.get(b.id) ?? []).map((l) => <a key={l.network} href={l.url} target="_blank" rel="noopener noreferrer nofollow" className="underline decoration-dotted hover:text-ink" aria-label={t("{name} on {network}", { name: t.name(b.name), network: l.label })}>{l.label}</a>).flatMap((el, i) => (i ? [" · ", el] : [el]))
              }</dd></div>
            )}
          </dl>
          <CorrectionNotes rows={noteRows} />
          <p className="mt-2 text-xs text-muted"><Link href={`/report?boxer=${b.slug}`} className="inline-block py-1 underline decoration-dotted hover:text-ink">{t("Report a mistake on this profile")}</Link></p>
          <PhotoSubmit slug={b.slug} name={t.name(b.name)} hasPhoto={!!b.photoUrl} />
          <BoxerRecords w={w} boxerId={b.id} />
          {honours.length > 0 && (
            <div className="mt-4 border-t border-line/60 pt-3">
              <div className="eyebrow mb-2">{t("Honours")}</div>
              <ul className="flex flex-wrap gap-1.5">
                {honours.slice(0, HONOURS_SHOWN).map((h) => (
                  <li key={`${h.kind}|${h.label}|${h.year}`} className={`chip ${h.kind === "title" ? "" : "!border-gold/50 !text-gold"}`}>{t.name(h.label) === h.label ? <span lang="en" dir="ltr">{h.label}</span> : t.name(h.label)}{h.year ? ` · ${h.year}` : ""}</li>
                ))}
                {honours.length > HONOURS_SHOWN && <li className="chip">{t("+{n} more", { n: honours.length - HONOURS_SHOWN })}</li>}
              </ul>
              <p className="mt-2 text-xs text-muted">{t("From Wikidata (CC0).")}</p>
            </div>
          )}
          {reigns.length > 0 && (
            <div className="mt-4 border-t border-line/60 pt-3">
              <div className="eyebrow mb-2">{t("Title history")}</div>
              <ul className="space-y-1 text-sm">
                {reigns.map((r) => (
                  <li key={`${r.source}|${r.division}|${r.category}|${r.start}`}>
                    <span className="font-semibold">{t("{org} {division} champion", { org: r.org, division: divisionLabel(r.division, b.sex, t) })}</span>
                    {r.status && REIGN_STATUS[r.status.toLowerCase()] && <span className="chip ms-2">{t(REIGN_STATUS[r.status.toLowerCase()])}</span>}
                    <span className="text-muted"> · {r.start ? fmtPartialDate(r.start, t.locale) : "?"} – {r.current ? t("present") : r.end ? fmtPartialDate(r.end, t.locale) : "?"}{r.defences !== null ? ` · ${t.n(r.defences, "{n} defence", "{n} defences")}` : ""}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-muted">
                {t("From Wikipedia (CC BY-SA 4.0), a reference and not an official record:")}{" "}
                {[...new Set(reigns.map((r) => r.source))].map((src, i) => (
                  <span key={src}>{i ? " · " : ""}<a href={`https://en.wikipedia.org/wiki/${src}`} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted hover:text-ink"><span lang="en" dir="ltr">{src.replace(/_/g, " ")}</span></a></span>
                ))}
              </p>
            </div>
          )}
        </div>
        <div className="card p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><div className="eyebrow">{t("Corner & camp")}</div>{monthsWithTrainer !== null && <span className={`chip ${monthsWithTrainer < 6 ? "!border-red/40 !text-red-ink" : ""}`}>{monthsWithTrainer < 6 ? t.n(Math.round(monthsWithTrainer), "New trainer · {n} month with current trainer", "New trainer · {n} months with current trainer") : t.n(Math.round(monthsWithTrainer), "{n} month with current trainer", "{n} months with current trainer")}</span>}</div>
          {teamNow.length > 0 && (
            <div className="mb-5 grid gap-2 sm:grid-cols-2">
              {teamNow.map(({ role, v }) => {
                const name = t.name(v!.person?.name ?? v!.org?.name ?? "");
                const href = v!.person ? `/people/${v!.person.slug}` : v!.org ? `/orgs/${v!.org.slug}` : "#";
                return <Link key={role} href={href} className="rounded-xl bg-panel2 px-3 py-2 transition hover:bg-panel2/70"><div className="text-xs uppercase tracking-widest text-muted">{t(ROLE_LABEL[role])}</div><div className="text-sm font-semibold">{name}</div></Link>;
              })}
            </div>
          )}
          {timelineRows.length > 0 ? <TeamTimeline rows={timelineRows} today={w.today} /> : <p className="text-sm text-muted">{t("No team history on record yet.")}</p>}
          {community.length > 0 && (
            <div className="mt-4 text-xs text-muted">
              <div className="mb-1 uppercase tracking-widest">{t("Community edits, checked by an editor")}</div>
              <ul className="space-y-1">
                {community.map((c) => (
                  <li key={c.id}>{t("{person}, {role}, from {from}", { person: t.name(c.person), role: t(ROLE_LABEL[c.role]), from: c.start ?? "?" })}{c.sourceUrl && /^https?:\/\//.test(c.sourceUrl) && <> · <a href={c.sourceUrl} target="_blank" rel="noopener noreferrer nofollow ugc" className="underline decoration-dotted hover:text-ink">{t("source")}</a></>}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="mt-2 text-xs text-muted"><Link href={`/contribute?boxer=${b.slug}`} className="inline-block py-1 underline decoration-dotted hover:text-ink">{t("Suggest an edit to this team history")}</Link></p>
        </div>
      </section>

      {wHist.length >= 2 && (
        <section className="card p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="eyebrow">{t("Weigh-in history")}</div>
            <div className="flex gap-2 text-xs">
              {rehydration !== null && <span className="chip">{t("Rehydrates +{n} lb", { n: rehydration.toFixed(1) })}</span>}
              <span className={`chip ${misses ? "!border-red/40 !text-red-ink" : ""}`}>{misses ? t.n(misses, "{n} missed weight", "{n} missed weights") : t("Never missed weight")}</span>
              <Link href="/weights" className="chip hover:text-ink">{t("League weigh-in stats")} <span className="inline-block rtl:rotate-180">→</span></Link>
            </div>
          </div>
          <WeightChart points={wHist} />
        </section>
      )}

      <section className="grid gap-5 lg:grid-cols-2"><TitlesCard w={w} boxer={b} /><NextFightCard w={w} boxer={b} /></section>

      <CareerMoneyCard w={w} boxer={b} />

      {noRecord ? (
        <section className="card p-5 text-sm text-muted">{roles.length && !div
          ? t("In the record for work outside the ring: {roles}. No fights of theirs are held.", { roles: roles.map((r) => t(ROLE_WORD[r] ?? r).toLowerCase()).join(", ") })
          : t("No fights of this fighter's are held yet. The record, rating, scouting report and similar fighters start with the first fight added.")}</section>
      ) : <>
      <section id="scouting" className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
        <div className="card p-5">
          <div className="eyebrow mb-1">{t("Scouting report")}</div>
          <ScoutingReport slug={b.slug} initial={rulesReport(b, w, t)} />
        </div>
        <div className="card flex flex-col items-center justify-center gap-4 p-5">
          <Radar axes={radar} />
          {ape && (
            <div className="w-full border-t border-line/60 pt-4 text-sm">
              <div className="text-xs uppercase tracking-widest text-muted">{t("Reach and height")}</div>
              <div className="mt-1 flex items-baseline gap-2">
                <bdi dir="ltr" className="font-display text-3xl font-bold tabular">{t("{n} cm", { n: signed(ape.diff) })}</bdi>
                <span className="text-muted">{ape.diff > 0 ? t("reach is longer than height") : ape.diff < 0 ? t("reach is shorter than height") : t("reach equals height")}</span>
              </div>
              {ape.divisionDiff !== null && <div className="mt-1 text-xs text-muted">{t("Division average: {d}", { d: t("{n} cm", { n: signed(ape.divisionDiff) }) })} · {t.n(ape.peers, "{n} fighter measured", "{n} fighters measured")}</div>}
              <div className="mt-1 text-xs text-muted">{t("{h} tall, {r} reach", { h: t("{n} cm", { n: ape.heightCm }), r: t("{n} cm", { n: ape.reachCm }) })}</div>
            </div>
          )}
        </div>
      </section>

      <section id="form" className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
        <div className="card p-5">
          <div className="eyebrow mb-3">{t("Rating history")}</div>
          <Sparkline data={history.map((h) => h.rating)} labels={history.length ? [fmtDate(history[0].date, { month: "short", year: "numeric" }, t.locale), fmtDate(history[history.length - 1].date, { month: "short", year: "numeric" }, t.locale)] : undefined} />
        </div>
        <div className="card p-5">
          <div className="eyebrow mb-3">{b.sex === "female" ? t("How she wins") : t("How he wins")}</div>
          {b.wins ? <Donut parts={[{ label: t("Knockouts"), value: methods.KO, color: "#e5322d" }, { label: t("Decisions"), value: methods.Decision, color: "#d9b25f" }, ...(methods.Other ? [{ label: t("Disqualification"), value: methods.Other, color: "#8d8d99" }] : [])]} center={{ big: String(b.wins), small: t("WINS") }} /> : <p className="text-sm text-muted">{career.wins ? (b.sex === "female" ? t("None of her wins are held.") : t("None of his wins are held.")) : t("No wins yet.")}</p>}
        </div>
      </section>

      <section id="similar">
        <SectionTitle eyebrow={t("Style similarity")} title={b.sex === "female" ? t("Fighters like her") : t("Fighters like him")} href="/map" cta={t("Style map")} />
        <div className="grid gap-3 sm:grid-cols-2 min-[1536px]:grid-cols-4">
          {similar.map((s) => (
            <BoxerCard key={s.boxer.id} b={s.boxer} badge={t("{n}% match", { n: s.match })} />
          ))}
        </div>
      </section>
      </>}

      {news.length > 0 && (
        <section id="news">
          <SectionTitle eyebrow={t("In the news")} title={t("Headlines from boxing outlets")} href="/news" cta={t("All headlines")} />
          <NewsList items={news} t={t} />
        </section>
      )}

      {videos.length > 0 && (
        <section id="videos">
          <SectionTitle eyebrow={t("Official videos")} title={t("From the promoters' and networks' own channels")} href="/news" cta={t("All headlines")} />
          <Videos items={videos} t={t} />
        </section>
      )}

      {posts.length > 0 && (
        <section id="posts">
          <SectionTitle eyebrow={t("Posts")} title={t("Chosen from official accounts")} />
          <Social items={posts} t={t} />
        </section>
      )}

      {ownEmbeds.length > 0 && (
        <section id="accounts">
          <SectionTitle eyebrow={t("Social media")} title={t("From the fighter's own accounts")} />
          <SocialPosts items={ownEmbeds.map((e, i) => ({ id: -1 - i, provider: e.network, providerName: e.label, url: e.url, embed: e.embed, account: e.network === "youtube" ? null : e.handle, note: null }))} show={t("Show the latest posts")} open={t("Open the account")} />
        </section>
      )}

      <section id="record">
        <SectionTitle eyebrow={t("Fight record")} title={t.n(completed.length, "{n} bout", "{n} bouts")} />
        <ScrollRegion className="card p-4" label={t("Fight record")}>
          <table className="w-full" aria-label={t("Fight record")}><tbody>{(upcoming ? [upcoming, ...done] : done).map((x) => <BoutLine key={x.id} bout={x} focusId={b.id} context={opponentThen.get(x.id)} event={w.eventById.get(x.eventId)} />)}</tbody></table>
        </ScrollRegion>
      </section>
      <section id="discussion">
        <SectionTitle eyebrow={t("Community")} title={t("Discussion")} href="/forum" cta={t("The general board")} />
        <Discussion target={{ kind: "boxer", subject: b.slug }} />
      </section>
    </div>
    <FighterPrintSheet
      name={t.name(b.name)} nickname={b.nickname ? t.name(b.nickname) : null}
      division={div ? divisionLabel(b.weightClass, b.sex, t) : noRecord && roles.length ? roles.map((r) => t(ROLE_WORD[r] ?? r)).join(" · ") : b.birthYear && b.birthYear < 1860 ? t("Bare-knuckle era") : t("Division not known")}
      rankLine={rank ? t("#{rank} {division}", { rank, division: divisionLabel(b.weightClass, b.sex, t) }) : null} belts={printBelts}
      line={[hasCountry(b.country) ? countryName(b.country, t.locale) : null, ...headFacts].filter(Boolean).join(" · ")}
      stats={[
        { label: t("Record"), value: recordStr(b), sub: career.source !== "loaded" ? t.n(career.total, "{n} fight in all", "{n} fights in all") : t.n(b.bouts, "{n} fight", "{n} fights") },
        { label: t("Knockouts"), value: koStat.value, sub: koStat.sub },
        { label: t("Rating"), value: noRecord ? "–" : String(Math.round(b.rating)), sub: noRecord ? t("No fights held yet") : t("Elo-style") },
        { label: t("Reach"), value: orDash(b.reachCm, (n) => t("{n}cm", { n })), sub: isKnown(b.heightCm) ? t("{h}cm tall · {limit}", { h: b.heightCm, limit: (div ? limitLabel(div, t) : "–") }) : (div ? limitLabel(div, t) : "–") },
      ]}
      recent={printRows} recentTitle={t.n(printRows.length, "Last fight", "Last {n} fights")} next={printNext} />
    </>
  );
}

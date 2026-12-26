"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "@/components/L";
import { useT } from "@/components/i18n";
import { api } from "@/components/hooks/useAccount";
import { ScrollRegion } from "@/components/ScrollRegion";

type Kind = "promoter" | "body" | "news" | "commons";
interface Photo { slug: string; name: string; kind: Kind; outlet: string; pageUrl: string; picture: string; imageUrl: string | null; headline: string | null; warnings: string[] }
interface Removed { slug: string; name: string; kind: Kind; picture: string; removedAt: string | null; fileThere: boolean; hasPhotoNow: boolean }
interface Data { photos: Photo[]; removed: Removed[] }

/**
 * Round 274 (the owner's option 1): the pictures that came from the web, to look over and take off or put back without a command on the server
 * (what `npm run photos:list` does). Those with something against them come first; each change asks once more before it is made.
 */
export function WebPhotoReview() {
  const t = useT();
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [only, setOnly] = useState<"warnings" | "all">("warnings");
  const [kind, setKind] = useState<Kind | "">("");
  const [ask, setAsk] = useState<{ slug: string; action: "remove" | "restore" } | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  const load = useCallback(() => api<Data>("/api/review/photos/web", "GET").then((r) => { if (r.ok) setData(r.data); else setErr(r.status === 401 ? t("Sign in as an administrator to see this.") : t("Not allowed.")); }), [t]);
  useEffect(() => { void load(); }, [load]);

  const act = async (slug: string, action: "remove" | "restore", name: string) => {
    setBusy(true);
    const r = await api<{ error?: string }>("/api/review/photos/web", "POST", { action, slug });
    setBusy(false); setAsk(null);
    if (r.ok) { setSaid(action === "remove" ? t("Removed the picture from {name}. The page shows it within a few minutes.", { name: t.name(name) }) : t("Put the picture back on {name}. The page shows it within a few minutes.", { name: t.name(name) })); await load(); return; }
    setSaid(r.data.error === "has_photo" ? t("Not put back: {name} has another picture now.", { name: t.name(name) }) : r.data.error === "file_gone" ? t("Not put back: the picture file is gone.") : r.status === 429 ? t("Too many changes at once; wait a minute.") : t("Nothing was changed ({error}).", { error: r.data.error ?? String(r.status) }));
  };

  if (err) return <p className="text-muted">{err}</p>;
  if (!data) return <p className="text-muted">{t("Loading…")}</p>;
  const label: Record<Kind, string> = { promoter: t("Promoters' sites"), body: t("Sanctioning bodies' sites"), news: t("News stories"), commons: t("Commons categories") };
  const flagged = data.photos.filter((p) => p.warnings.length).length;
  const shown = data.photos.filter((p) => (only === "all" || p.warnings.length) && (!kind || p.kind === kind));
  const confirmRow = (slug: string, action: "remove" | "restore", name: string) => (
    <span className="flex flex-wrap items-center gap-2">
      <span>{action === "remove" ? t("Take it off?") : t("Put it back?")}</span>
      <button type="button" disabled={busy} onClick={() => void act(slug, action, name)} className="rounded border border-line px-2 py-0.5 font-semibold hover:bg-panel disabled:opacity-50">{t("Yes")}</button>
      <button type="button" disabled={busy} onClick={() => setAsk(null)} className="rounded border border-line px-2 py-0.5 hover:bg-panel disabled:opacity-50">{t("No")}</button>
    </span>
  );
  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="card p-4"><div className="text-xs uppercase tracking-widest text-muted">{t("Fighters with a web picture")}</div><div className="font-display text-3xl font-bold">{data.photos.length.toLocaleString("en-US")}</div></div>
        <div className="card p-4"><div className="text-xs uppercase tracking-widest text-muted">{t("With something against it")}</div><div className="font-display text-3xl font-bold">{flagged.toLocaleString("en-US")}</div></div>
        <div className="card p-4"><div className="text-xs uppercase tracking-widest text-muted">{t("Removed, can be put back")}</div><div className="font-display text-3xl font-bold">{data.removed.length.toLocaleString("en-US")}</div></div>
      </div>
      {said && <p role="status" className="text-gold">{said}</p>}
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">{t("Show")}
          <select value={only} onChange={(e) => setOnly(e.target.value as "warnings" | "all")} className="rounded border border-line bg-transparent px-2 py-1">
            <option value="warnings">{t("Only those with something against them")}</option>
            <option value="all">{t("All of them")}</option>
          </select>
        </label>
        <label className="flex items-center gap-2">{t("From")}
          <select value={kind} onChange={(e) => setKind(e.target.value as Kind | "")} className="rounded border border-line bg-transparent px-2 py-1">
            <option value="">{t("Every source")}</option>
            {(Object.keys(label) as Kind[]).map((k) => <option key={k} value={k}>{label[k]}</option>)}
          </select>
        </label>
        <span className="text-muted">{t("{n} shown", { n: shown.length })}</span>
      </div>
      {shown.length ? (
        <ScrollRegion label={t("Web pictures on fighters' pages")}>
          <table className="w-full text-start text-sm">
            <caption className="sr-only">{t("Web pictures on fighters' pages")}</caption>
            <thead><tr className="text-xs uppercase tracking-widest text-muted">
              <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Picture")}</th>
              <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Fighter")}</th>
              <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Where it came from")}</th>
              <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Against it")}</th>
              <th scope="col" className="py-1 text-start font-normal"><span className="sr-only">{t("Action")}</span></th>
            </tr></thead>
            <tbody>{shown.map((p) => (
              <tr key={p.slug} className="border-t border-line align-top">
                <td className="py-2 pe-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p.picture} alt={t.name(p.name)} width={64} height={80} loading="lazy" className="rounded-xl object-cover object-top" style={{ width: 64, height: 80 }} />
                </td>
                <th scope="row" className="py-2 pe-3 text-start font-semibold"><Link href={`/boxers/${p.slug}`} className="underline decoration-dotted hover:text-ink">{t.name(p.name)}</Link></th>
                <td className="py-2 pe-3 [overflow-wrap:anywhere]">
                  <div>{label[p.kind]} · <span dir="ltr" lang="en">{p.outlet}</span></div>
                  {p.headline && <div className="text-muted" dir="ltr" lang="en">{p.headline}</div>}
                  {p.pageUrl && <a href={p.pageUrl} target="_blank" rel="noopener noreferrer nofollow" className="text-muted underline decoration-dotted hover:text-ink" dir="ltr">{t("the page")}</a>}
                  {p.imageUrl && <> · <a href={p.imageUrl} target="_blank" rel="noopener noreferrer nofollow" className="text-muted underline decoration-dotted hover:text-ink" dir="ltr">{t("the file")}</a></>}
                </td>
                <td className="py-2 pe-3">{p.warnings.length ? <ul className="list-disc ps-4" dir="ltr" lang="en">{p.warnings.map((w) => <li key={w}>{w}</li>)}</ul> : <span className="text-muted">{t("nothing")}</span>}</td>
                <td className="py-2">{ask?.slug === p.slug && ask.action === "remove" ? confirmRow(p.slug, "remove", p.name) : <button type="button" disabled={busy} onClick={() => setAsk({ slug: p.slug, action: "remove" })} className="rounded border border-line px-2 py-0.5 hover:bg-panel disabled:opacity-50">{t("Remove")}</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        </ScrollRegion>
      ) : <p className="text-muted">{t("No pictures to show.")}</p>}
      <section className="space-y-3">
        <h2 className="font-display text-2xl font-bold uppercase">{t("Removed pictures")}</h2>
        <p className="max-w-2xl text-sm text-muted">{t("Taken off here or by photos:list or photos:news. Putting one back undoes the removal; a fighter who has another picture by now is left as they are.")}</p>
        {data.removed.length ? (
          <ScrollRegion label={t("Removed pictures")}>
            <table className="w-full text-start text-sm">
              <caption className="sr-only">{t("Removed pictures")}</caption>
              <thead><tr className="text-xs uppercase tracking-widest text-muted">
                <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Picture")}</th>
                <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Fighter")}</th>
                <th scope="col" className="py-1 pe-3 text-start font-normal">{t("Removed")}</th>
                <th scope="col" className="py-1 text-start font-normal"><span className="sr-only">{t("Action")}</span></th>
              </tr></thead>
              <tbody>{data.removed.map((r) => (
                <tr key={r.slug} className="border-t border-line align-top">
                  <td className="py-2 pe-3">{r.fileThere ? <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={r.picture} alt={t.name(r.name)} width={48} height={60} loading="lazy" className="rounded-xl object-cover object-top" style={{ width: 48, height: 60 }} />
                  </> : <span className="text-muted">{t("file gone")}</span>}</td>
                  <th scope="row" className="py-2 pe-3 text-start font-semibold"><Link href={`/boxers/${r.slug}`} className="underline decoration-dotted hover:text-ink">{t.name(r.name)}</Link></th>
                  <td className="py-2 pe-3"><span dir="ltr">{r.removedAt?.slice(0, 10) ?? "?"}</span> · {label[r.kind]}</td>
                  <td className="py-2">{r.hasPhotoNow ? <span className="text-muted">{t("has another picture now")}</span> : !r.fileThere ? null : ask?.slug === r.slug && ask.action === "restore" ? confirmRow(r.slug, "restore", r.name) : <button type="button" disabled={busy} onClick={() => setAsk({ slug: r.slug, action: "restore" })} className="rounded border border-line px-2 py-0.5 hover:bg-panel disabled:opacity-50">{t("Put back")}</button>}</td>
                </tr>
              ))}</tbody>
            </table>
          </ScrollRegion>
        ) : <p className="text-muted">{t("None removed.")}</p>}
      </section>
    </div>
  );
}

import Link from "@/components/L";
import { getT } from "@/lib/i18n/server";
import { metaFor } from "@/lib/seo-server";
import { TwiceList } from "@/components/TwiceList";

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) => metaFor(params, (p, t) => ({
  path: "/review/twice", title: t("Fights held twice"), description: t("Held fights that look like the same fight twice, with what Wikipedia says and the copy to keep."), noindex: true,
}));

/** Round 281 (the owner's option 2): what `npm run bouts:twice -- --draft` prints, in the browser. */
export default async function TwicePage() {
  const t = await getT();
  return (
    <div className="space-y-8">
      <div>
        <div className="eyebrow mb-2">{t("Editors")}</div>
        <h1 className="font-display text-5xl font-extrabold uppercase">{t("Fights held twice")}</h1>
        <p className="mt-2 max-w-2xl text-muted">{t("One fighter's two fights, at most three days apart, with the same result, against the same opponent or two opponents whose names share a word. Each copy adds a result that never happened. Nothing is changed here: a copy is removed by a correction committed to the site's correction file, on the owner's word.")}</p>
        <p className="mt-3 flex gap-4 text-sm"><Link href="/review/updates" className="underline decoration-dotted hover:text-ink">{t("Source updates")}</Link><Link href="/review/handover" className="underline decoration-dotted hover:text-ink">{t("Handed over to the vendor")}</Link></p>
      </div>
      <TwiceList />
    </div>
  );
}

import Link from "@/components/L";
import { getT } from "@/lib/i18n/server";
import { metaFor } from "@/lib/seo-server";
import { TitlesCheck } from "@/components/TitlesCheck";

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) => metaFor(params, (p, t) => ({
  path: "/review/titles/check", title: t("Champions check"), description: t("The world champions as the WBA, WBC and WBO name them, against the reigns we hold."), noindex: true,
}));

/** Round 247 (the owner's option 1): the bodies' own champions against our reigns, for administrators and editors. */
export default async function TitlesCheckPage() {
  const t = await getT();
  return (
    <div className="space-y-8">
      <div>
        <div className="eyebrow mb-2">{t("Editors")}</div>
        <h1 className="font-display text-5xl font-extrabold uppercase">{t("Champions check")}</h1>
        <p className="mt-2 max-w-2xl text-muted">{t("The world champions as the WBA, WBC and WBO pages name them, against the reigns we hold from Wikipedia's lists. A difference is not changed here: either list may be behind. A reign is corrected through the Wikipedia watcher's proposals.")}</p>
        <p className="mt-3 flex gap-4 text-sm"><Link href="/review/updates" className="underline decoration-dotted hover:text-ink">{t("Source updates")}</Link><Link href="/titles" className="underline decoration-dotted hover:text-ink">{t("Titles")}</Link></p>
      </div>
      <TitlesCheck />
    </div>
  );
}

import Link from "@/components/L";
import { getT } from "@/lib/i18n/server";
import { metaFor } from "@/lib/seo-server";
import { RetirementCheck } from "@/components/RetirementCheck";

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) => metaFor(params, (p, t) => ({
  path: "/review/retirements", title: t("Retirement rounds"), description: t("Corner retirements whose round Wikipedia's words count differently."), noindex: true,
}));

/** Round 252 (the owner's option 2): the last retirement-round check, for administrators and editors. */
export default async function RetirementsPage() {
  const t = await getT();
  return (
    <div className="space-y-8">
      <div>
        <div className="eyebrow mb-2">{t("Editors")}</div>
        <h1 className="font-display text-5xl font-extrabold uppercase">{t("Retirement rounds")}</h1>
        <p className="mt-2 max-w-2xl text-muted">{t("A fighter who does not come out for a round retired after the round before it, and the site records that round, the one just finished. This lists the corner retirements whose round a Wikipedia article describes in words, and whether the words agree. Nothing is changed here: a difference is corrected from the fight's page, with the article as the source.")}</p>
        <p className="mt-3 flex gap-4 text-sm"><Link href="/review/updates" className="underline decoration-dotted hover:text-ink">{t("Source updates")}</Link><Link href="/review/reports" className="underline decoration-dotted hover:text-ink">{t("Reports of mistakes")}</Link></p>
      </div>
      <RetirementCheck />
    </div>
  );
}

import Link from "@/components/L";
import { getT } from "@/lib/i18n/server";
import { metaFor } from "@/lib/seo-server";
import { HandoverList } from "@/components/HandoverList";

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) => metaFor(params, (p, t) => ({
  path: "/review/handover", title: t("Handed over to the vendor"), description: t("Fights added from Wikipedia that the vendor's data now holds, and where the two differ."), noindex: true,
}));

/** Round 253 (the owner's option 1). */
export default async function HandoverPage() {
  const t = await getT();
  return (
    <div className="space-y-8">
      <div>
        <div className="eyebrow mb-2">{t("Editors")}</div>
        <h1 className="font-display text-5xl font-extrabold uppercase">{t("Handed over to the vendor")}</h1>
        <p className="mt-2 max-w-2xl text-muted">{t("A fight added from Wikipedia is removed once the vendor's data brings the same fight, so it is not shown twice. A correction made on the Wikipedia copy moves to the vendor's copy. This lists every hand-over, and where the vendor tells the fight differently from the version approved from Wikipedia: the vendor's version is the one shown, so read both and correct the fight if the vendor's is wrong.")}</p>
        <p className="mt-3 flex gap-4 text-sm"><Link href="/review/updates" className="underline decoration-dotted hover:text-ink">{t("Source updates")}</Link><Link href="/review/retirements" className="underline decoration-dotted hover:text-ink">{t("Retirement rounds")}</Link></p>
      </div>
      <HandoverList />
    </div>
  );
}

import Link from "@/components/L";
import { getT } from "@/lib/i18n/server";
import { metaFor } from "@/lib/seo-server";
import { PhotoCoverage } from "@/components/PhotoCoverage";

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) => metaFor(params, (p, t) => ({
  path: "/review/photos/coverage", title: t("Picture coverage"), description: t("How many ranked fighters have a picture, and where the pictures came from."), noindex: true,
}));

/** Round 244 (the owner's option 5): picture coverage of the rankings, for administrators and editors. */
export default async function PhotoCoveragePage() {
  const t = await getT();
  return (
    <div className="space-y-8">
      <div>
        <div className="eyebrow mb-2">{t("Editors")}</div>
        <h1 className="font-display text-5xl font-extrabold uppercase">{t("Picture coverage")}</h1>
        <p className="mt-2 max-w-2xl text-muted">{t("The top 25 of each division's rankings: how many have a picture, where each came from, and who is still shown as a drawn portrait.")}</p>
        <p className="mt-3 flex gap-4 text-sm"><Link href="/review/photos" className="underline decoration-dotted hover:text-ink">{t("Recorded pictures")}</Link><Link href="/review/photos/web" className="underline decoration-dotted hover:text-ink">{t("Web pictures")}</Link><Link href="/review/updates" className="underline decoration-dotted hover:text-ink">{t("Source updates")}</Link></p>
      </div>
      <PhotoCoverage />
    </div>
  );
}

import Link from "@/components/L";
import { getT } from "@/lib/i18n/server";
import { metaFor } from "@/lib/seo-server";
import { WebPhotoReview } from "@/components/WebPhotoReview";

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) => metaFor(params, (p, t) => ({
  path: "/review/photos/web", title: t("Web pictures"), description: t("The fighters' pictures that came from promoters', sanctioning bodies' and news sites and from Commons categories, to look over and take off or put back."), noindex: true,
}));

/** Round 274 (the owner's option 1): what `npm run photos:list` does, as a page for administrators. */
export default async function WebPhotosPage() {
  const t = await getT();
  return (
    <div className="space-y-8">
      <div>
        <div className="eyebrow mb-2">{t("Administrators")}</div>
        <h1 className="font-display text-5xl font-extrabold uppercase">{t("Web pictures")}</h1>
        <p className="mt-2 max-w-2xl text-muted">{t("Every fighter's picture that came from a promoter's, a sanctioning body's or a news site, or from their Commons category. Those with something against them come first: look at each and take off any that does not show that fighter. A picture taken off is never proposed again, and can be put back below.")}</p>
        <p className="mt-3 flex gap-4 text-sm"><Link href="/review/photos" className="underline decoration-dotted hover:text-ink">{t("Recorded pictures")}</Link><Link href="/review/photos/coverage" className="underline decoration-dotted hover:text-ink">{t("Picture coverage")}</Link><Link href="/review/updates" className="underline decoration-dotted hover:text-ink">{t("Source updates")}</Link></p>
      </div>
      <WebPhotoReview />
    </div>
  );
}

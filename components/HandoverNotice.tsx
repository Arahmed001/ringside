import Link from "@/components/L";
import { nowMs } from "@/lib/clock";
import { loadHandovers } from "@/lib/watch/handover";
import { getT } from "@/lib/i18n/server";

/** Round 253 (the owner's option 1): a note on the administrators' page when, in the last 14 days, the vendor told a handed-over fight differently. The count only. */
export async function HandoverNotice() {
  const since = new Date(nowMs() - 14 * 86_400_000).toISOString();
  const n = loadHandovers().filter((h) => h.differs.length && h.at >= since).length;
  if (!n) return null;
  const t = await getT();
  return (
    <div role="status" className="rounded-xl border border-gold/50 bg-panel2 p-4 text-sm">
      <div className="font-semibold">{t("Fights the vendor tells differently")}</div>
      <p className="mt-1">{t("In the last 14 days the vendor's data brought {n} fights added from Wikipedia with a different result, method or round. The vendor's version is shown; nothing else changed.", { n })}{" "}
        <Link href="/review/handover" className="underline decoration-dotted hover:text-ink">{t("Handed over to the vendor")}</Link></p>
    </div>
  );
}

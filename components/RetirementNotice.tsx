import Link from "@/components/L";
import { accountsPath } from "@/lib/accounts/store";
import { loadRtdReport, rtdCheckPath } from "@/lib/rtd-check";
import { getT } from "@/lib/i18n/server";

/**
 * Round 252 (the owner's option 3): when the last retirement-round check (Mondays with the nightly job) found a round the words count differently, a note on
 * the administrators' page pointing to the Retirement rounds tab. Only the count is shown here; the fights and quotes are behind the editors' sign-in.
 */
export async function RetirementNotice() {
  const r = loadRtdReport(rtdCheckPath(accountsPath()));
  if (!r || r.differ.length === 0) return null;
  const t = await getT();
  return (
    <div role="status" className="rounded-xl border border-gold/50 bg-panel2 p-4 text-sm">
      <div className="font-semibold">{t("Retirement rounds to look at")}</div>
      <p className="mt-1">{t("The retirement check of {when} UTC found {n} corner retirements whose round a Wikipedia article counts differently. Nothing was changed.", { when: r.at.slice(0, 16).replace("T", " "), n: r.differ.length })}{" "}
        <Link href="/review/retirements" className="underline decoration-dotted hover:text-ink">{t("Retirement rounds")}</Link></p>
    </div>
  );
}

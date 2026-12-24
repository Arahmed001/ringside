import { getDb } from "@/lib/db";
import { dataAge, latestUpdate } from "@/lib/freshness";
import { nowMs } from "@/lib/clock";
import { allowanceRenewedNow, allowanceWaitNow, nextNightlyAt } from "@/lib/nightly-status";
import { fmtDate } from "@/lib/format";
import { getT } from "@/lib/i18n/server";

/**
 * Round 250 (option 4 of round 249's list, the owner's option 2): a quiet line for visitors when the fight data is old, saying why and until when. In December
 * 2026 the vendor's request allowance ran out until 3 January and the site went on showing week-old results with nothing to say so. Only on real data; only when
 * the data is stale. While the allowance waits it names the day the supplier's next update is due and says recent results come in from public records once an
 * editor has checked them (the nightly results run, PLAN 378); otherwise it says only how old the data is. The same facts as /api/health.
 */
export async function DataLagNotice({ className = "" }: { className?: string }) {
  if (process.env.BOXING_PROVIDER !== "licensed") return null;
  const last = latestUpdate(await getDb());
  const age = last ? dataAge(last.at, nowMs()) : null;
  if (!last || !age?.stale) return null;
  const t = await getT();
  const wait = allowanceWaitNow(undefined, nowMs());
  // round 252 (rehearsing 3 January): between the reset and the next night the supplier's update is no longer "due on a date" but tonight's
  const next = !wait && allowanceRenewedNow(undefined, nowMs()) ? nextNightlyAt(undefined, nowMs()) : null;
  const since = fmtDate(last.at.slice(0, 10), undefined, t.locale);
  return (
    <p role="status" className={`rounded-lg border border-line bg-panel2 px-3 py-2 text-sm text-muted ${className}`}>
      {wait
        ? t("Results after {since} are still coming in: our data supplier's next update is due {when}. Until then, recent results are added from public records once an editor has checked them.", { since, when: fmtDate(wait.slice(0, 10), undefined, t.locale) })
        : next ? t("Results after {since} are still coming in: our data supplier's update resumes on {when}.", { since, when: fmtDate(next.slice(0, 10), undefined, t.locale) })
        : t("The fight data was last updated on {since}; newer results are on their way.", { since })}
    </p>
  );
}

import { getDb } from "@/lib/db";
import { dataAge, latestUpdate } from "@/lib/freshness";
import { nowMs } from "@/lib/clock";
import { lastNightly } from "@/lib/nightly-status";
import { getT } from "@/lib/i18n/server";

/**
 * Round 237: a warning on the administrators' page when the nightly job failed its last run, or a licensed feed's data is stale. The vendor data went three
 * days stale in December 2026 with nothing on the pages the owner reads. The same facts as /api/health (public already): nothing secret, no message text.
 */
export async function NightlyWarning() {
  const t = await getT();
  const n = lastNightly(undefined, nowMs());
  const last = latestUpdate(await getDb());
  const age = last ? dataAge(last.at, nowMs()) : null;
  const stale = process.env.BOXING_PROVIDER === "licensed" && (!age || age.stale);
  const failed = n && (n.result === "failed" || n.result === "interrupted");
  if (!failed && !stale && !n?.missed) return null;
  const lines = [
    ...(failed ? [n!.failedInARow && n!.failedInARow > 1 ? t("The nightly update has failed {n} nights in a row.", { n: n!.failedInARow }) : t("Last night's update failed.")] : []),
    ...(n?.cause === "vendor-allowance" ? [n.allowanceResetsAt ? t("The vendor's request allowance is used up; it resets {when} UTC.", { when: n.allowanceResetsAt.slice(0, 16).replace("T", " ") }) : t("The vendor's request allowance is used up.")] : []),
    ...(n?.missed ? [t("The nightly job due {when} UTC did not start.", { when: n.missed.due.slice(0, 16).replace("T", " ") })] : []),
    ...(stale ? [age ? t("The fight data was last updated {h} hours ago.", { h: Math.round(age.ageHours) }) : t("The fight data has never been updated.")] : []),
  ];
  return (
    <div role="alert" className="rounded-xl border border-red/50 bg-red/10 p-4 text-sm">
      <div className="font-semibold text-red-ink">{t("The daily update needs attention")}</div>
      <ul className="mt-1 list-disc ps-5">{lines.map((l) => <li key={l}>{l}</li>)}</ul>
      <div className="mt-1 text-xs text-muted">{t("The reason is in /data/nightly-status.json on the server; docs/nightly.md says what each one means.")}</div>
    </div>
  );
}

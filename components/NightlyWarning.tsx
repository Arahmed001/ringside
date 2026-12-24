import { getDb } from "@/lib/db";
import { dataAge, latestUpdate } from "@/lib/freshness";
import { nowMs } from "@/lib/clock";
import { allowanceRenewedNow, allowanceWaitNow, lastNightly, nextNightlyAt } from "@/lib/nightly-status";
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
  // round 247 (option 5): old data while the nights wait for the vendor's allowance is not a fault: said calmly, with the time it ends
  const wait = allowanceWaitNow(undefined, nowMs());
  if (wait && !n?.missed && (!failed || n?.cause === "vendor-allowance")) return (
    <div role="status" className="rounded-xl border border-line bg-panel2 p-4 text-sm">
      <div className="font-semibold">{t("Waiting for the vendor's allowance")}</div>
      <p className="mt-1">{t("The vendor's request allowance is used up until {when} UTC, so the nightly job does not ask for fights before then. The fight data is {h} hours old; nothing needs doing.", { when: wait.slice(0, 16).replace("T", " "), h: age ? Math.round(age.ageHours) : "?" })}</p>
    </div>
  );
  // round 251 (option 6): the reset time has passed and no night has run since: the next one loads the backlog; nothing needs doing
  const renewed = allowanceRenewedNow(undefined, nowMs());
  if (renewed && !n?.missed && (!failed || n?.cause === "vendor-allowance")) {
    const next = nextNightlyAt(undefined, nowMs());
    return (
      <div role="status" className="rounded-xl border border-line bg-panel2 p-4 text-sm">
        <div className="font-semibold">{t("The vendor's allowance is back")}</div>
        <p className="mt-1">{next ? t("It was renewed at {when} UTC. The next nightly job ({next} UTC) asks the vendor again and loads the fights missed meanwhile; nothing needs doing.", { when: renewed.slice(0, 16).replace("T", " "), next: next.slice(0, 16).replace("T", " ") })
          : t("It was renewed at {when} UTC. The nightly job is off, so the fights missed meanwhile are loaded when the update is next run.", { when: renewed.slice(0, 16).replace("T", " ") })}</p>
      </div>
    );
  }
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

import { nowMs } from "@/lib/clock";
import { ALLOWANCE_LOW_SHARE, lastNightly } from "@/lib/nightly-status";
import { getT } from "@/lib/i18n/server";

/**
 * Round 253 (the owner's option 3): the vendor plan's allowance as the last update saw it, on the administrators' page, when less than a tenth is left; so
 * the next shortfall is seen coming instead of found as stale data (December 2026). Calm: nothing has failed. The same figures as /api/health.
 */
export async function VendorAllowanceNotice() {
  const a = lastNightly(undefined, nowMs())?.vendorAllowance;
  if (!a || a.remaining / a.limit >= ALLOWANCE_LOW_SHARE) return null;
  const t = await getT();
  return (
    <div role="status" className="rounded-xl border border-gold/50 bg-panel2 p-4 text-sm">
      <div className="font-semibold">{t("The vendor's allowance is running low")}</div>
      <p className="mt-1">{a.resetsAt
        ? t("{left} of the plan's {limit} requests were left on {when} UTC; the allowance resets {reset} UTC. Updates stop when it is used up, and start again by themselves once it resets; a bigger plan is the only way round it.", { left: a.remaining.toLocaleString("en-US"), limit: a.limit.toLocaleString("en-US"), when: a.at.slice(0, 16).replace("T", " "), reset: a.resetsAt.slice(0, 16).replace("T", " ") })
        : t("{left} of the plan's {limit} requests were left on {when} UTC. Updates stop when it is used up, and start again by themselves once it resets; a bigger plan is the only way round it.", { left: a.remaining.toLocaleString("en-US"), limit: a.limit.toLocaleString("en-US"), when: a.at.slice(0, 16).replace("T", " ") })}</p>
    </div>
  );
}

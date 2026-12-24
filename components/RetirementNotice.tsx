import Link from "@/components/L";
import { accountsPath } from "@/lib/accounts/store";
import { loadRtdReport, rtdCheckPath } from "@/lib/rtd-check";
import { loadStopReport, stoppagePath } from "@/lib/stoppage-check";
import { getT } from "@/lib/i18n/server";

/**
 * Round 252 (the owner's option 3): when the last retirement-round check (Mondays with the nightly job) found a round the words count differently, a note on
 * the administrators' page pointing to the Retirement rounds tab. Only the count is shown here; the fights and quotes are behind the editors' sign-in.
 */
export async function RetirementNotice() {
  const r = loadRtdReport(rtdCheckPath(accountsPath()));
  const k = loadStopReport(stoppagePath(accountsPath())); // round 253: KO or TKO
  const rd = r?.differ.length ?? 0, kd = (k?.differ.length ?? 0) + (k?.dq?.differ.length ?? 0) + (k?.box?.differ.length ?? 0); // round 254: disqualifications too; round 255: the boxes' winner and round
  const ld = (k?.titles?.differ.length ?? 0) + (k?.place?.differ.length ?? 0) + (k?.scores?.differ.length ?? 0) + (k?.referee?.differ.length ?? 0); // round 256: listed (titles, place, scores); round 257: referees
  const rc = r?.recheck?.length ?? 0; // round 258: corrections made from another fight's box
  if (!r || (rd === 0 && kd === 0 && ld === 0 && rc === 0)) return null;
  const t = await getT();
  return (
    <div role="status" className="rounded-xl border border-gold/50 bg-panel2 p-4 text-sm">
      <div className="font-semibold">{t("Retirement rounds to look at")}</div>
      <p className="mt-1">{rc > 0 && <><strong>{t("{n} corrections already made may have read another fight's summary box: look at them first.", { n: rc })}</strong>{" "}</>}{rd > 0 && t("The retirement check of {when} UTC found {n} corner retirements whose round a Wikipedia article counts differently. Nothing was changed.", { when: r.at.slice(0, 16).replace("T", " "), n: rd })}{rd > 0 && kd > 0 && " "}{kd > 0 && t("{n} fights are held otherwise than the articles give (KO or TKO, a disqualification, or the summary box's winner or round).", { n: kd })}{(rd > 0 || kd > 0) && ld > 0 && " "}{ld > 0 && t("{n} more are listed for a look: titles, places, judges' scores or referees the fight articles give otherwise.", { n: ld })}{r.articles ? " " + t("Fight articles held: {n}; {l} linked ones still to fetch.", { n: r.articles.cached, l: r.articles.linkedLeft }) : ""}{r.withdrawn && r.withdrawn.fights + r.withdrawn.scores + r.withdrawn.referees > 0 ? " " + t("The last check withdrew {f} fights, {s} judges' scores and {r} referees from the queue: the stricter readers no longer give them.", { f: r.withdrawn.fights, s: r.withdrawn.scores, r: r.withdrawn.referees }) : ""}{" "}
        <Link href="/review/retirements" className="underline decoration-dotted hover:text-ink">{t("Retirement rounds")}</Link></p>
    </div>
  );
}

import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { NightlyStatus } from "./nightly-status";
import { catchupPath, readCatchup, updateSince } from "./vendor-backfill";
import { noTotalFighters, noTotalLine } from "./watch/no-total";
import { gapReport, noTotalIds } from "./watch/gap-report";
import { heldTwice } from "./bouts-twice";
import { correctionsStatus } from "./corrections-status";
import type { GateReport } from "./watch/vendor-gate";
import { heldSameIds } from "./watch/held";
import { groupKeyOf } from "./watch/group-key";

/**
 * Round 275 (the owner's option 3, 2026-12-26): the morning after a nightly job, above all the first night the vendor is asked again (4 January 2027), in
 * plain words: how the night went step by step, what the vendor update loaded (the update's own record, `ingest_runs`) and what its gate held or would have
 * refused (the gate report beside the database), whether the catch-up is finished, the allowance left, what the night added to the queue and took out of it,
 * and the waiting Wikipedia fights the night's load now holds exactly as they say ("Reject the N already on the site" on /review/updates). Reads only.
 */
export interface ReportInput { main: DatabaseSync; acc: DatabaseSync | null; status: NightlyStatus | null; dbFile: string }

const hm = (iso: string | null | undefined) => (iso ? iso.slice(0, 16).replace("T", " ") : "?");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The newest gate report written at or after `since` (the night's start), if any. */
export function gateReportSince(dir: string, since: string): GateReport | null {
  try {
    const folder = path.join(dir, "gate-reports");
    const files = fs.readdirSync(folder).filter((n) => n.endsWith(".json")).sort().reverse();
    for (const f of files) {
      const r = JSON.parse(fs.readFileSync(path.join(folder, f), "utf8")) as GateReport;
      if (r.at >= since) return r;
      break; // newest first: the newest is older than the night, so none is from it
    }
  } catch { /* no reports */ }
  return null;
}

export function nightlyReport(i: ReportInput): string[] {
  const out: string[] = [];
  const s = i.status;
  if (!s) return ["No nightly job has run here (no status file beside the database)."];
  // round 276 (option 4): the exit meaning only when it says more than "done"
  const meaning = (s.exitMeaning ?? "").trim();
  out.push(`The night of ${hm(s.started)} UTC: ${s.result}${s.finished ? `, finished ${hm(s.finished)} UTC` : ", still running"}${meaning && !/^done\.?$/i.test(meaning) ? ` (${meaning})` : ""}.`);
  for (const st of s.steps) out.push(`  ${st.skipped ? "skipped" : st.ok ? "ok     " : "FAILED "} ${st.name}: ${st.message}`);

  // the vendor update
  const upd = s.steps.find((x) => x.name === "update");
  out.push("", "The vendor update");
  if (!upd) out.push("  It did not run this night.");
  else if (upd.skipped) {
    out.push("  Not asked this night (see its line above).");
    // round 276 (option 4): the allowance last seen and when it resets, which is when the next night asks again
    if (upd.allowance) out.push(`  Allowance last seen ${hm(upd.allowance.at)} UTC: ${upd.allowance.remaining} of ${upd.allowance.limit} requests left${upd.allowance.resetsAt ? `; it resets ${hm(upd.allowance.resetsAt)} UTC, and the first night after that asks again` : ""}.`);
  }
  else {
    const run = i.main.prepare("SELECT at, counts, errors, warnings FROM ingest_runs WHERE provider = 'boxing-data-api' AND at >= ? ORDER BY id DESC LIMIT 1").get(s.started) as { at: string; counts: string; errors: number; warnings: number } | undefined;
    if (run) {
      const c = JSON.parse(run.counts || "{}") as Record<string, number>;
      out.push(`  Loaded at ${hm(run.at)} UTC: ${plural(c.boxers ?? 0, "fighter")}, ${plural(c.events ?? 0, "card")}, ${plural(c.bouts ?? 0, "fight")}${run.errors || run.warnings ? ` (${plural(run.errors, "error")}, ${plural(run.warnings, "warning")})` : ""}.`);
    } else out.push("  Nothing was written by it this night.");
    const g = gateReportSince(path.dirname(i.dbFile), s.started);
    if (g) {
      const touched = Object.values(g.touched).reduce((a, b) => a + b, 0), fresh = Object.values(g.newRows).reduce((a, b) => a + b, 0);
      out.push(`  The gate (${g.mode}): ${touched} rows we held were named, ${fresh} new rows went in; ${g.results.arrived} results arrived, ${g.results.changed} changed.`);
      out.push(g.mode === "hold" ? `  Held for an administrator: ${plural(g.wouldHold, "change")} (on /review/updates).` : `  Would have been held: ${plural(g.wouldHold, "change")}.`);
      if (g.refuse.length) out.push(`  The flood guard ${g.mode === "hold" ? "REFUSED the night" : "would have refused the night"}:`, ...g.refuse.map((r) => `    - ${r}`));
    }
    if (upd.allowance) out.push(`  Allowance left: ${upd.allowance.remaining} of ${upd.allowance.limit} requests${upd.allowance.resetsAt ? ` (resets ${hm(upd.allowance.resetsAt)} UTC)` : ""}.`);
    if (upd.peakMemoryMb) out.push(`  It used at most ${upd.peakMemoryMb} MB.`);
    const left = readCatchup(catchupPath(i.dbFile));
    out.push(left ? `  The catch-up is not finished: ${plural(left.left, "fight")} left for the next night, which starts no later than ${left.since}.` : "  No catch-up is waiting: the update reached today.");
  }

  // round 276 (option 5): where the night's backup is
  const bak = s.steps.find((x) => x.name === "backup"), off = s.steps.find((x) => x.name === "offsite");
  out.push("", "The backup");
  out.push(bak ? `  ${bak.ok && !bak.skipped ? "Made and verified" : "NOT made"}: ${bak.message}` : "  No backup step this night.");
  if (off?.skipped && /not set/.test(off.message)) out.push("  It stays on this disk only: if the volume is lost, the backups go with it. The off-host copy is built but not switched on (docs/offsite-backups.md).");
  else if (off) out.push(`  Off the host: ${off.ok && !off.skipped ? "copied" : "NOT copied"} (${off.message}).`);

  // the queue
  if (i.acc) {
    out.push("", "The approval queue");
    const added = i.acc.prepare("SELECT source, COUNT(*) n FROM proposals WHERE first_seen >= ? GROUP BY source ORDER BY n DESC").all(s.started) as { source: string; n: number }[];
    const gone = i.acc.prepare("SELECT source, COUNT(*) n FROM proposals WHERE status = 'superseded' AND last_seen >= ? GROUP BY source ORDER BY n DESC").all(s.started) as { source: string; n: number }[];
    out.push(added.length ? `  New this night: ${added.map((r) => `${r.n} from ${r.source}`).join(", ")}.` : "  Nothing new this night.");
    if (gone.length) out.push(`  No longer true, taken out: ${gone.map((r) => `${r.n} from ${r.source}`).join(", ")}.`);
    // the waiting Wikipedia fights the site now holds exactly as they say (most likely loaded by the vendor this night)
    const rows = i.acc.prepare("SELECT DISTINCT source, kind, target_key, evidence_json, checked_note FROM proposals WHERE status = 'pending' AND kind = 'fight_added'").all() as { source: string; kind: string; target_key: string; evidence_json: string | null; checked_note: string | null }[];
    const groups = new Map<string, { source: string; field: string }>();
    for (const r of rows) { const field = groupKeyOf(r.kind, r.target_key, r.evidence_json, r.checked_note); groups.set(`${r.source}|${field}`, { source: r.source, field }); }
    let same = 0;
    for (const g of groups.values()) same += heldSameIds(i.main, i.acc, g.source, "fight_added", g.field).length;
    out.push(same ? `  ${plural(same, "waiting fight")} the site now holds exactly as proposed: "Reject the N already on the site" on /review/updates clears them.` : "  No waiting fight is already held as proposed.");
    // round 277 (option 5): the fighters without a total, and those the vendor night asks about
    // (a report that only reads never stops over one line: a database without what the start date needs gives no start date)
    let since: string | null = null;
    try { since = updateSince(i.main, new Date().toISOString().slice(0, 10), 14, catchupPath(i.dbFile)); } catch { since = null; }
    try { out.push(`  ${noTotalLine(noTotalFighters(i.main, i.acc, since, noTotalIds(gapReport(i.main, i.acc, { samples: 0 }))))}`); } catch { /* left out */ }
  }
  // round 280 (the owner's option 2): fighters marked disputed during the night (or since it started), with the command that lists them
  try {
    if (i.status?.started && i.main.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'disputed_marks'").get()) {
      const n = (i.main.prepare("SELECT COUNT(*) n FROM disputed_marks WHERE marked_at >= ?").get(i.status.started) as { n: number }).n;
      out.push(n ? `  ${plural(n, "fighter")} newly marked disputed since the night began: npm run updates:gap -- --disputed --since ${i.status.started.slice(0, 10)}` : "  No fighter newly marked disputed since the night began.");
    }
  } catch { /* left out */ }
  // round 281 (the owner's option 5): committed corrections that have not taken effect
  try {
    const st = correctionsStatus(i.main), pending = st.filter((x) => x.state === "pending").length, waiting = st.filter((x) => x.state === "waiting").length;
    if (pending || waiting) out.push(`  Corrections not in effect: ${[pending ? `${pending} pending (they run after the next load, or with npm run fight-corrections)` : "", waiting ? `${waiting} waiting (what they keep is not held)` : ""].filter(Boolean).join(", ")}: npm run corrections:status`);
    else out.push(`  All ${plural(st.filter((x) => x.state === "applied").length, "correction")} that change something are in effect.`);
  } catch { /* left out */ }
  // round 279 (the owner's option 5): fights that look held twice, so a copy a load brought in shows the next morning
  try {
    const n = heldTwice(i.main).length;
    out.push(n ? `  ${plural(n, "pair")} of held fights look like the same fight twice: npm run bouts:twice lists them, with what Wikipedia says and the copy to keep.` : "  No held fight looks like the same fight twice.");
  } catch { /* left out */ }
  return out;
}

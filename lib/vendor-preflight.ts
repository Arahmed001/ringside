import type { DatabaseSync } from "node:sqlite";
import { DEFAULT_UPDATE_FIGHTERS } from "./nightly";
import { allowanceRenewed, allowanceWait, nextSlot, parseSchedule, type NightlyStatus } from "./nightly-status";
import { catchupPath, readCatchup, updateSince } from "./vendor-backfill";
import type { Finding } from "./doctor";

/**
 * Round 274 (the owner's option 5, 2026-12-26): before the night the vendor's allowance comes back (3 January 2027), what that night will do and whether the
 * machine is ready for it, read without asking the vendor anything. Nobody needs to type anything for the load: the first nightly job after the reset asks the
 * vendor again by itself (round 251) and loads what was missed, through the same gates as every night, at most NIGHTLY_UPDATE_FIGHTERS fighters a night
 * (round 253), never starting past a fight it left (round 254). This says when that is, from which date, roughly how many fighters and nights, the allowance
 * last seen, and the doctor's backup, disk and database checks.
 */
export interface PreflightInput {
  db: DatabaseSync; dbFile: string; env: Record<string, string | undefined>; status: NightlyStatus | null; now: Date;
  /** the doctor's findings (lib/doctor.ts diagnose); only those about the databases, the backup and the disk are kept */
  doctor: Finding[];
  /** what the running site says about its memory (from /api/health on Fly), when known */
  memory?: { rssMb: number; availableMb: number } | null;
}
export interface Preflight { lines: string[]; findings: Finding[]; night: string | null; since: string | null; fighters: number; nights: number }

const KEEP = new Set(["sports-db", "accounts-db", "backup", "disk", "data-dir"]);
const iso = (d: Date | string) => (typeof d === "string" ? d : d.toISOString()).slice(0, 16).replace("T", " ");

export function preflight(i: PreflightInput): Preflight {
  const findings: Finding[] = [];
  const lines: string[] = [];
  const schedule = parseSchedule(i.env.NIGHTLY_SCHEDULE);
  const nowMs = i.now.getTime();
  const waitUntil = allowanceWait(i.status, nowMs), renewed = allowanceRenewed(i.status, nowMs);
  // the night that asks the vendor again: the first scheduled start after the reset (or the next start, once the reset has passed)
  const from = waitUntil ? new Date(waitUntil) : i.now;
  const night = schedule ? nextSlot(from, schedule) : null;
  if (waitUntil) lines.push(`The vendor's allowance is used up until ${iso(waitUntil)} UTC; the nights before then do not ask it.`);
  else if (renewed) lines.push(`The vendor's allowance came back at ${iso(renewed)} UTC; the next night asks it again.`);
  else lines.push("The last night did not stop on the vendor's allowance: the nights ask the vendor as usual.");
  if (night) lines.push(`The first night to ask the vendor: ${iso(night)} UTC (NIGHTLY_SCHEDULE ${i.env.NIGHTLY_SCHEDULE}). Nothing needs typing: the job loads through the gates by itself.`);
  else findings.push({ level: "warn", id: "schedule", message: "NIGHTLY_SCHEDULE is not set here, so no night is scheduled to ask the vendor.", fix: "On the server it is set; run this there (the command in docs/operator-handbook.md)." });

  const nightDay = (night ?? i.now).toISOString().slice(0, 10);
  const since = updateSince(i.db, nightDay, 14, catchupPath(i.dbFile));
  const left = readCatchup(catchupPath(i.dbFile));
  const perNightRaw = (i.env.NIGHTLY_UPDATE_FIGHTERS ?? "").trim();
  const perNight = perNightRaw && Number.isInteger(Number(perNightRaw)) && Number(perNightRaw) >= 0 ? Number(perNightRaw) : DEFAULT_UPDATE_FIGHTERS;
  let fighters = 0, fights = 0;
  if (since) {
    // the fights we already know of in that stretch (the vendor's own cards, and those the Wikipedia queue and online fixtures added meanwhile); the vendor
    // will name more, so this is the least the night will fetch, not the most
    const r = i.db.prepare(`SELECT COUNT(*) n, COUNT(DISTINCT x.id) f FROM (SELECT b.id bout, b.red_id id FROM bouts b JOIN events e ON e.id = b.event_id WHERE e.date >= ? AND e.date <= ? AND COALESCE(e.status, '') != 'cancelled'
      UNION ALL SELECT b.id, b.blue_id FROM bouts b JOIN events e ON e.id = b.event_id WHERE e.date >= ? AND e.date <= ? AND COALESCE(e.status, '') != 'cancelled') x`).get(since, nightDay, since, nightDay) as { n: number; f: number };
    fights = Math.round(r.n / 2); fighters = r.f;
    lines.push(`It starts from ${since}${left ? ` (a catch-up left ${left.left} fight(s) from ${left.since})` : " (the newest vendor card less 14 days)"} and runs to ${nightDay}: ${fights} fight(s) on cards we already hold, ${fighters} fighter(s). The vendor will name more fights than we hold, so take this as the least.`);
  } else findings.push({ level: "warn", id: "since", message: "No completed vendor card is held, so the update has no starting date.", fix: "The nightly update needs a loaded database first." });
  const nights = perNight > 0 ? Math.max(1, Math.ceil(fighters / perNight)) : 1;
  lines.push(perNight > 0 ? `At ${perNight} fighters a night (NIGHTLY_UPDATE_FIGHTERS${perNightRaw ? "" : ", the default"}), about ${nights} night(s), oldest results first; over 300 fighters it paces itself at 400 requests an hour.` : "NIGHTLY_UPDATE_FIGHTERS=0: the whole catch-up in one night.");

  const upd = i.status?.steps.find((s) => s.name === "update");
  const a = upd?.allowance;
  if (a) lines.push(`Allowance last seen: ${a.remaining} of ${a.limit} requests left (${iso(a.at)} UTC)${a.resetsAt ? `, resetting at ${iso(a.resetsAt)} UTC` : ""}. After the reset the plan starts full.`);
  if (upd?.peakMemoryMb) lines.push(`The last update that ran used at most ${upd.peakMemoryMb} MB.`);
  if (i.memory) {
    const low = i.memory.availableMb < 400;
    findings.push({ level: low ? "warn" : "ok", id: "memory", message: `The site uses ${i.memory.rssMb} MB; ${i.memory.availableMb} MB are free for the update beside it.`, ...(low ? { fix: "Restart the machine before the night (fly machine restart), or look at memory:watch first." } : {}) });
  }
  for (const d of i.doctor) if (KEEP.has(d.id)) findings.push(d);
  if (i.status?.result === "failed" && i.status.steps.some((s) => s.name === "backup" && !s.ok)) findings.push({ level: "warn", id: "backup-night", message: "The last night's backup failed.", fix: "npm run backup by hand before the night." });
  return { lines, findings, night: night?.toISOString() ?? null, since, fighters, nights };
}

import { cpuShortage } from "@/lib/cpu-steal";
import { machineSizeIfHosted } from "@/lib/machine-size";
import { memoryNow } from "@/lib/mem-watch";
import { NextResponse } from "next/server";
import { getWorld } from "@/lib/world";
import { getDb } from "@/lib/db";
import { dataAge, latestUpdate } from "@/lib/freshness";
import { nowMs } from "@/lib/clock";
import { allowanceRenewedNow, allowanceWaitNow, lastNightly, nextNightlyAt } from "@/lib/nightly-status";
import { accountsDbIfAny } from "@/lib/accounts/store";
import { waitingSummary } from "@/lib/watch/waiting";

/**
 * Readiness probe for a load balancer or container orchestrator: GET /api/health.
 * 200 once the database is open and the in-memory world is built (instrumentation.ts builds it before the server accepts
 * traffic in production, so this is a cache hit); 503 with the reason if either fails, so a bad deploy is never marked healthy.
 * Reports counts and the age of the data only: nothing here is private, and nothing that could leak a path or a key.
 *
 * `data.stale` is true when a licensed feed's daily update has not run for more than two days (the site would otherwise keep serving old
 * results without a word). It never turns the answer into a 503: a stale feed is a reason to look at the cron, not to restart the container.
 * Add `?strict=1` to make a monitor's life easy: the answer is then 503 (`status: "degraded"` with `reasons`) while the data is stale or the last nightly job failed, and unchanged otherwise.
 * It is null for the demo league and for a file feed, which nobody updates daily.
 *
 * `data.updatesWaiting` appears only when source updates are waiting for an administrator's decision (a count, nothing else), and `data.updatesOverdueDays` only when the oldest of them has waited
 * UPDATES_OVERDUE_DAYS (default 7) or more: the site shows the last APPROVED data, so a queue nobody reads is a reason to look, not to restart. Neither touches `stale`.
 *
 * `data.staleReason` (round 247) is "vendor-allowance", with `data.staleUntil` (the reset time), when the data is stale only because the nights are waiting for
 * the vendor's request allowance: nothing to mend, the update starts again by itself after that time. Once that time has passed and before a night has run
 * (round 251), `data.allowanceRenewedAt` says so, with `data.backlogLoadsAt`, the next nightly job, which loads the fights missed meanwhile.
 *
 * `data.nightly.vendorAllowance` (round 253) is the vendor plan's allowance as the last update saw it: `remaining` of `limit` requests, `resetsAt` when the
 * gateway said, `at` when it was seen (a night that did not ask the vendor carries the last one on).
 * `data.nightly` appears only when the optional in-container nightly job (docs/nightly.md) has run on this volume: its result, the times, each step's exit code and the
 * next scheduled start. No message, no path, no setting: those stay in the status file and the container log. It does not touch `stale`: that still comes from the
 * database alone, so a job that reports "ok" cannot hide old data, and a failed job only adds a reason.
 * `data.nightly.missed` (round 230) appears when the start that was due is more than an hour past with no new run on record, so a job that never started is
 * not shown as yesterday's result alone; with `?strict=1` it is a reason too.
 *
 * `cpu` (round 248) appears on Linux once the machine has been watched for a quarter minute: `stealPct`, the share of the last quarter minute the host held the machine
 * back (Fly's shared CPUs past their allowance), and `short` from 30%. It never makes the answer a 503: a slow machine is a reason to wait, not to restart it.
 * `machine` (round 250): `cpus`, `memoryMb` (Fly's FLY_VM_MEMORY_MB), `expected` (MACHINE_CPUS, MACHINE_MEMORY_MB, what fly.toml's [[vm]] block says) and
 * `matches` (null when nothing is expected); only on a host that sets a size (Fly), as `cpu` only on Linux. Never a 503 either.
 * `memory` (round 272): `rssMb` and `heapMb`, the site's own; `availableMb` and `swapUsedMb`, the machine's (null off Linux); only on a host that sets a size, as `machine`. Never a 503 either.
 */
export async function GET(req?: Request) {
  const strict = req ? new URL(req.url).searchParams.get("strict") === "1" : false;
  const headers = { "Cache-Control": "no-store" };
  try {
    const w = await getWorld();
    const last = latestUpdate(await getDb());
    const age = last ? dataAge(last.at, nowMs()) : null;
    const daily = process.env.BOXING_PROVIDER === "licensed";
    const nightly = lastNightly(undefined, nowMs());
    const waiting = waitingSummary(accountsDbIfAny(), nowMs());
    const cpu = cpuShortage();
    const machine = machineSizeIfHosted(); // round 250: the CPUs and memory it runs with, and whether they are what fly.toml asked for
    const memory = machine ? memoryNow() : null; // round 272: the site's and the machine's memory now (lib/mem-watch.ts); on a host that sets a size, as `machine`
    // round 247: old data because the nights wait for the vendor's allowance says so, with the reset time
    const wait = daily && (!age || age.stale) ? allowanceWaitNow(undefined, nowMs()) : null;
    // round 251 (option 6): the reset time has passed and no night has run since: the allowance is back, and the next night loads the backlog
    const renewed = daily && !wait ? allowanceRenewedNow(undefined, nowMs()) : null;
    const next = renewed ? nextNightlyAt(undefined, nowMs()) : null;
    const data = { updatedAt: last?.at ?? null, ageHours: age?.ageHours ?? null, stale: daily ? (age ? age.stale : true) : null, ...(wait ? { staleReason: "vendor-allowance", staleUntil: wait } : {}), ...(renewed ? { allowanceRenewedAt: renewed, ...(next ? { backlogLoadsAt: next } : {}) } : {}), ...(nightly ? { nightly } : {}), ...(waiting.waiting ? { updatesWaiting: waiting.waiting } : {}), ...(waiting.overdue ? { updatesOverdueDays: waiting.ageDays } : {}) };
    // `?strict=1` is for an uptime monitor that only reads the status code: 503 when a licensed feed is stale or the last nightly job failed. The default answer is unchanged (a stale feed is
    // a reason to look at the cron, not to restart the container, so a load balancer must not use this form).
    const reasons = strict ? [...(data.stale === true ? ["the data is stale"] : []), ...(nightly?.result === "failed" ? [nightly.cause === "vendor-allowance" ? `the last nightly job loaded nothing: the vendor's request allowance is used up${nightly.allowanceResetsAt ? ` until ${nightly.allowanceResetsAt}` : ""}` : "the last nightly job failed"] : []), ...(nightly?.missed ? [`the nightly job due ${nightly.missed.due} has not started`] : [])] : [];
    if (reasons.length) return NextResponse.json({ status: "degraded", reasons, fighters: w.boxers.length, bouts: w.bouts.length, data, ...(cpu ? { cpu } : {}), ...(memory ? { memory } : {}), ...(machine ? { machine } : {}) }, { status: 503, headers });
    return NextResponse.json({ status: "ok", fighters: w.boxers.length, bouts: w.bouts.length, data, ...(cpu ? { cpu } : {}), ...(memory ? { memory } : {}), ...(machine ? { machine } : {}) }, { headers });
  } catch (e) {
    console.error("[ringside] health check failed:", e instanceof Error ? e.message : e);
    return NextResponse.json({ status: "unavailable" }, { status: 503, headers });
  }
}

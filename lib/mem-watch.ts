import fs from "node:fs";
import { monitorEventLoopDelay, type IntervalHistogram } from "node:perf_hooks";

/**
 * Round 272 (the owner's option 1). On 26 December at 05:34 UTC the site stopped answering for about a minute while the owner ran photos:news over `fly ssh`; the
 * machine was not restarted and nothing was logged by the app, so the cause could only be guessed at. A background rebuild holds the thread for a quarter second at
 * most on this data (measured, PLAN 401), so the likeliest cause is memory: two worlds alive during a rebuild (1.38 to 1.42 GB, docs/capacity.md) plus the nightly
 * scheduler and an `npm run` started over SSH (another 0.2 to 0.3 GB) on a 2 GB machine with no swap. This watches both and writes a line when either goes wrong,
 * so the next time there is evidence: little memory left, or the thread held up for seconds. The health check shows the memory figures (`memoryNow`).
 */
export interface MemInfo { totalMb: number; availableMb: number; swapTotalMb: number; swapFreeMb: number }

/** /proc/meminfo's figures (kB) in MB; null when the text has no MemTotal or MemAvailable. */
export function parseMeminfo(text: string): MemInfo | null {
  const kb = (k: string) => { const m = new RegExp(`^${k}:\\s+(\\d+)\\s*kB`, "m").exec(text); return m ? Number(m[1]) : null; };
  const total = kb("MemTotal"), avail = kb("MemAvailable");
  if (total === null || avail === null) return null;
  return { totalMb: Math.round(total / 1024), availableMb: Math.round(avail / 1024), swapTotalMb: Math.round((kb("SwapTotal") ?? 0) / 1024), swapFreeMb: Math.round((kb("SwapFree") ?? 0) / 1024) };
}

/** Low: under 10% of the machine's memory left to hand out, or under 150 MB. */
export const lowMemory = (m: MemInfo) => m.availableMb < Math.max(150, m.totalMb * 0.1);
/** A hold-up worth a line: the thread blocked this long at a stretch. A background rebuild's longest block is about 1 s at the real size (docs/capacity.md). */
export const STALL_MS = 3000;
const EVERY_MS = 15_000;
const QUIET_MS = 5 * 60_000;

function readMeminfo(): MemInfo | null {
  try { return parseMeminfo(fs.readFileSync("/proc/meminfo", "utf8")); } catch { return null; }
}

/** The site's own and the machine's memory now, for the health check. The machine's part is null off Linux. */
export function memoryNow(): { rssMb: number; heapMb: number; availableMb: number | null; swapUsedMb: number | null } {
  const u = process.memoryUsage();
  const m = readMeminfo();
  return { rssMb: Math.round(u.rss / 1048576), heapMb: Math.round(u.heapUsed / 1048576), availableMb: m?.availableMb ?? null, swapUsedMb: m ? m.swapTotalMb - m.swapFreeMb : null };
}

/** What one look finds worth saying (pure, for the tests): low memory at most once per QUIET_MS, and every hold-up of STALL_MS or more. */
export function watchLines(state: { lastLowAt?: number }, now: number, mem: MemInfo | null, maxDelayMs: number, rssMb: number): string[] {
  const out: string[] = [];
  if (mem && lowMemory(mem) && (state.lastLowAt === undefined || now - state.lastLowAt >= QUIET_MS)) {
    state.lastLowAt = now;
    out.push(JSON.stringify({ event: "memory_low", availableMb: mem.availableMb, totalMb: mem.totalMb, swapUsedMb: mem.swapTotalMb - mem.swapFreeMb, siteRssMb: rssMb }));
  }
  if (maxDelayMs >= STALL_MS) out.push(JSON.stringify({ event: "site_held_up", ms: Math.round(maxDelayMs), availableMb: mem?.availableMb ?? null, siteRssMb: rssMb }));
  return out;
}

const g = globalThis as unknown as { __ringsideMemWatch?: { timer: ReturnType<typeof setInterval>; h: IntervalHistogram } };
/** Starts the watch once per process (a timer that never keeps the process alive). Production only: called from instrumentation.ts. */
export function startMemoryWatch(log: (line: string) => void = console.warn): void {
  if (g.__ringsideMemWatch) return;
  const h = monitorEventLoopDelay({ resolution: 50 });
  h.enable();
  const state: { lastLowAt?: number } = {};
  const timer = setInterval(() => {
    const max = h.max / 1e6; // ns -> ms
    h.reset();
    for (const l of watchLines(state, Date.now(), readMeminfo(), max, Math.round(process.memoryUsage().rss / 1048576))) log(l);
  }, EVERY_MS);
  timer.unref?.();
  g.__ringsideMemWatch = { timer, h };
}

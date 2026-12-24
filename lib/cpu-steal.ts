import fs from "node:fs";

/**
 * Round 248: whether the machine is short of processor time. On Fly a shared-CPU machine that has used up its allowance is held back by the host, which the machine sees
 * as "steal" time in /proc/stat: time it wanted to run and was not allowed to. On 24 December an approval that takes a second on a laptop held the site for some ten
 * minutes in that state. The health check and the review page say so, so a slow page has a reason in plain sight. Off Linux (a laptop) there is nothing to read: null.
 */
export interface CpuSample { total: number; steal: number }

/** The first ("cpu") line of /proc/stat: user nice system idle iowait irq softirq steal …, in clock ticks since boot. */
export function parseProcStat(text: string): CpuSample | null {
  const line = text.split("\n").find((l) => /^cpu\s/.test(l));
  if (!line) return null;
  const n = line.trim().split(/\s+/).slice(1).map(Number);
  if (n.length < 8 || n.some((x) => !Number.isFinite(x))) return null;
  // guest and guest_nice (9th, 10th) are already counted in user and nice
  const total = n.slice(0, 8).reduce((a, b) => a + b, 0);
  return { total, steal: n[7] };
}

/** The share of the time between two samples that the host took away, 0-1; null when no time has passed. */
export function stealShare(a: CpuSample, b: CpuSample): number | null {
  const dt = b.total - a.total;
  return dt > 0 ? Math.max(0, Math.min(1, (b.steal - a.steal) / dt)) : null;
}

/** From this share on the machine is called short of processor time. */
export const SHORT_FROM = 0.3;
const WINDOW_MS = 15_000;
const g = globalThis as unknown as { __ringsideCpu?: { prev?: CpuSample; share?: number; at?: number; timer?: ReturnType<typeof setInterval> } };

function read(): CpuSample | null {
  try { return parseProcStat(fs.readFileSync("/proc/stat", "utf8")); } catch { return null; }
}

/**
 * The host's share of the last quarter minute or so, sampled in the background from the first call on (a timer that never keeps the process alive).
 * null until two samples exist, and always off Linux.
 */
export function cpuShortage(): { stealPct: number; short: boolean } | null {
  const s = (g.__ringsideCpu ??= {});
  if (!s.timer) {
    const first = read();
    if (!first) return null;
    s.prev = first;
    s.timer = setInterval(() => {
      const cur = read();
      if (!cur || !s.prev) return;
      const share = stealShare(s.prev, cur);
      if (share !== null) { s.share = share; s.at = Date.now(); }
      s.prev = cur;
    }, WINDOW_MS);
    s.timer.unref?.();
  }
  if (s.share === undefined || !s.at || Date.now() - s.at > 4 * WINDOW_MS) return null;
  return { stealPct: Math.round(s.share * 100), short: s.share >= SHORT_FROM };
}

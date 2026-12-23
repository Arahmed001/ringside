import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Round 236: long jobs run beside the live site on a 2 GB machine with two shared CPUs. On 2026-12-22 two history runs at once, with the site rebuilding after
 * 1,171 new fighters, took it down until a restart. A job (1) runs at a lower priority, so the site's requests get the processor first, and (2) holds a lock
 * file beside the database, so a second copy of the same job refuses to start while the first runs (a lock left by a job that died is taken over).
 */
export function lowerPriority(nice = 10): void {
  try { os.setPriority(0, nice); } catch { /* not allowed here (some containers): run as is */ }
}

export function holdLock(name: string, dir: string): { ok: true; release: () => void } | { ok: false; pid: number; since: string } {
  const file = path.join(dir, `${name}.lock`);
  try {
    const held = JSON.parse(fs.readFileSync(file, "utf8")) as { pid: number; since: string };
    if (held.pid !== process.pid && alive(held.pid)) return { ok: false, pid: held.pid, since: held.since };
  } catch { /* no lock, or unreadable: take it */ }
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, since: new Date().toISOString() }));
  const release = () => { try { const h = JSON.parse(fs.readFileSync(file, "utf8")) as { pid: number }; if (h.pid === process.pid) fs.rmSync(file); } catch { /* gone */ } };
  process.once("exit", release);
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => { release(); process.exit(130); });
  return { ok: true, release };
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

/**
 * Round 246 (the owner's option 1, 2026-12-23): a long job keeps itself to a share of one processor core. The machine's CPUs are Fly's "shared" kind: they
 * run flat out only on an allowance that refills slowly, and the `--unrated` run of 2026-12-23 spent it, so the whole machine was slowed (the site failed
 * its health check every minute or two for more than twenty minutes; no memory trouble in the logs). A lower priority does not help once the machine itself is
 * held back. `breathe()`, called between units of work (a fighter), sleeps whenever the job's own processor time since the last rest is more than `share` of
 * the wall time, so it never takes more than that on average. `WATCH_CPU_SHARE` (0.02-1) overrides the share; 1 turns the pacing off.
 */
export function cpuPacer(o: { share?: number; env?: Record<string, string | undefined>; now?: () => number; cpu?: () => number; sleep?: (ms: number) => Promise<void> } = {}): { breathe: () => Promise<void>; restedMs: () => number } {
  const fromEnv = Number(o.env ? o.env.WATCH_CPU_SHARE : process.env.WATCH_CPU_SHARE);
  const share = Number.isFinite(fromEnv) && fromEnv >= 0.02 && fromEnv <= 1 ? fromEnv : o.share ?? 0.15;
  const now = o.now ?? (() => performance.now());
  const cpu = o.cpu ?? (() => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; });
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let wall0 = now(), cpu0 = cpu(), rested = 0;
  return {
    breathe: async () => {
      if (share >= 1) return;
      const used = cpu() - cpu0, wall = now() - wall0;
      // the wall time this much processor time may take at the share, less what has passed already; capped so one rest is never long
      const owe = Math.min(used / share - wall, 60_000);
      if (owe > 5) { await sleep(owe); rested += owe; }
      wall0 = now(); cpu0 = cpu();
    },
    restedMs: () => Math.round(rested),
  };
}

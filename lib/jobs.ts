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

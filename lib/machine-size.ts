import os from "node:os";

/**
 * Round 250: the size of the machine the site runs on, next to the size the operator chose. A deploy applies fly.toml's [[vm]] block, and on 24 December one put
 * the machine back on a shared CPU an hour after the owner had moved it to a dedicated one (PLAN 377). The deploy now refuses to resize (scripts/fly-size-check.mjs);
 * this shows the other way round: a `fly scale` that no longer matches what fly.toml says. Inside the machine only the number of CPUs and the memory can be seen,
 * not whether a CPU is shared (the steal time in lib/cpu-steal.ts shows a shared CPU being held back).
 *   MACHINE_CPUS, MACHINE_MEMORY_MB: what fly.toml's [[vm]] block says (set beside it in fly.toml's [env]); unset: nothing is compared.
 *   FLY_VM_MEMORY_MB: set by Fly on every machine, its real memory.
 */
export interface MachineSize { cpus: number; memoryMb: number | null; expected: { cpus: number | null; memoryMb: number | null }; matches: boolean | null }

const num = (v: string | undefined): number | null => (v && /^\d+$/.test(v.trim()) ? Number(v.trim()) : null);

const fromProcess = () => ({ FLY_VM_MEMORY_MB: process.env.FLY_VM_MEMORY_MB, MACHINE_CPUS: process.env.MACHINE_CPUS, MACHINE_MEMORY_MB: process.env.MACHINE_MEMORY_MB });

/** Null where there is nothing to say (no size asked for and not on Fly: a laptop, the tests), so the health answer stays as small as it was there. */
export function machineSizeIfHosted(env: Record<string, string | undefined> = fromProcess()): MachineSize | null {
  return env.FLY_VM_MEMORY_MB || env.MACHINE_CPUS || env.MACHINE_MEMORY_MB ? machineSize(env) : null;
}

export function machineSize(env: Record<string, string | undefined> = fromProcess(), cpus: number = os.availableParallelism()): MachineSize {
  const memoryMb = num(env.FLY_VM_MEMORY_MB);
  const expected = { cpus: num(env.MACHINE_CPUS), memoryMb: num(env.MACHINE_MEMORY_MB) };
  const checks: boolean[] = [];
  if (expected.cpus !== null) checks.push(expected.cpus === cpus);
  if (expected.memoryMb !== null && memoryMb !== null) checks.push(expected.memoryMb === memoryMb);
  return { cpus, memoryMb, expected, matches: checks.length ? checks.every(Boolean) : null };
}

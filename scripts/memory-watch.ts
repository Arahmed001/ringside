/**
 * Round 273 (the owner's option 5): the live site's memory, every few seconds, from its health check (`memory`, round 272), run on the owner's own machine. Start it in
 * one terminal tab, run the production command in another, and it shows what the command costs: the site's own memory, what the machine has left, and swap.
 * A line is marked when the machine is low (lib/mem-watch.ts lowMemory) or the health check is slow to answer (the site held up).
 *
 *   npm run memory:watch                 every 5 s for 10 minutes, against https://ringsidedb.app
 *   npm run memory:watch -- --every 2 --minutes 30 --url https://ringsidedb.app
 */
import { lowMemory } from "../lib/mem-watch";

export interface Sample { at: string; ms: number; status: number | null; rssMb?: number; heapMb?: number; availableMb?: number | null; swapUsedMb?: number | null }
/** One printed line for a sample; `totalMb` is the machine's size, for the low-memory mark. */
export function lineOf(s: Sample, totalMb = 2048): string {
  if (s.status !== 200) return `${s.at}  no answer (${s.status ?? "failed"}) after ${s.ms} ms  <- the site did not answer`;
  const marks: string[] = [];
  if (s.availableMb != null && lowMemory({ totalMb, availableMb: s.availableMb, swapTotalMb: 0, swapFreeMb: 0 })) marks.push("machine low on memory");
  if (s.ms >= 3000) marks.push("slow answer");
  if (s.availableMb === undefined) marks.push("no memory in the answer (not on the host, or before round 272)");
  return `${s.at}  site ${s.rssMb ?? "?"} MB (heap ${s.heapMb ?? "?"})  free ${s.availableMb ?? "?"} MB  swap ${s.swapUsedMb ?? "?"} MB  answer ${s.ms} ms${marks.length ? `  <- ${marks.join(", ")}` : ""}`;
}
const arg = (name: string, dflt: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt; };

async function sample(url: string): Promise<Sample> {
  const t0 = Date.now(), at = new Date().toISOString().slice(11, 19);
  try {
    const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(20000), headers: { "user-agent": "ringside-memory-watch" } });
    const j = (await r.json().catch(() => ({}))) as { memory?: { rssMb: number; heapMb: number; availableMb: number | null; swapUsedMb: number | null } };
    return { at, ms: Date.now() - t0, status: r.status, ...(j.memory ?? {}) };
  } catch { return { at, ms: Date.now() - t0, status: null }; }
}

async function main() {
  const url = arg("url", "https://ringsidedb.app").replace(/\/$/, ""), every = Math.max(1, Number(arg("every", "5"))), minutes = Math.max(1, Number(arg("minutes", "10")));
  if (!/^https?:\/\//.test(url) || !Number.isFinite(every) || !Number.isFinite(minutes)) { console.error("usage: npm run memory:watch -- [--every 5] [--minutes 10] [--url https://ringsidedb.app]"); process.exit(2); }
  console.log(`memory:watch  ${url}  every ${every} s for ${minutes} min (UTC times). Stop with Ctrl-C.`);
  const end = Date.now() + minutes * 60000;
  while (Date.now() < end) {
    console.log(lineOf(await sample(url)));
    await new Promise((r) => setTimeout(r, every * 1000));
  }
}
if (require.main === module) main();

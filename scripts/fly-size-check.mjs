// Round 250: does the machine size in fly.toml match the live machine? A deploy applies fly.toml's [[vm]] block, so a mismatch means the deploy would resize
// the machine: on 2026-12-24 a deploy with "shared, 2 CPUs" put the machine back on shared-cpu-2x an hour after the owner had moved it to performance-1x, and
// the site crawled through that night's update (PLAN 377). Plain Node with no dependencies: the deploy job has installed nothing.
//   node scripts/fly-size-check.mjs fly.toml < scale.json     (scale.json: `flyctl scale show --json`)
// Prints what it compared and exits 1 on a mismatch, or when either side cannot be read (a size we cannot check is not deployed over).

const PRESET = /^(shared|performance)-cpu-(\d+)x$|^(performance)-(\d+)x$/;

/** The [[vm]] block of fly.toml: { kind, cpus, memoryMb } (memoryMb null when not set). Null when there is no [[vm]] block. */
export function vmOf(toml) {
  const m = /^\[\[vm\]\]\s*\n([\s\S]*?)(?=^\[|$(?![\s\S]))/m.exec(toml);
  if (!m) return null;
  const val = (k) => { const x = new RegExp(`^\\s*${k}\\s*=\\s*"?([^"\\n#]+?)"?\\s*(?:#.*)?$`, "m").exec(m[1]); return x ? x[1].trim() : null; };
  let kind = val("cpu_kind"), cpus = val("cpus") ? Number(val("cpus")) : null;
  const size = val("size");
  if (size) {
    const p = PRESET.exec(size);
    if (p) { kind ??= p[1] ?? p[3]; cpus ??= Number(p[2] ?? p[4]); }
  }
  return { kind: kind ?? "shared", cpus: cpus ?? 1, memoryMb: memoryMb(val("memory") ?? val("memory_mb")) };
}

/** "2gb" → 2048, "512mb" → 512, "1024" → 1024; null when not set or not understood. */
export function memoryMb(v) {
  if (v === null || v === undefined) return null;
  const m = /^(\d+(?:\.\d+)?)\s*(gb|mb)?$/i.exec(String(v).trim());
  if (!m) return null;
  return Math.round(Number(m[1]) * (m[2] && m[2].toLowerCase() === "gb" ? 1024 : 1));
}

/** MACHINE_CPUS and MACHINE_MEMORY_MB in fly.toml's [env] (round 250: what /api/health compares the machine with); null when not set. */
export function envSizeOf(toml) {
  const m = /^\[env\]\s*\n([\s\S]*?)(?=^\[|$(?![\s\S]))/m.exec(toml);
  const val = (k) => { const x = m && new RegExp(`^\\s*${k}\\s*=\\s*"?(\\d+)"?`, "m").exec(m[1]); return x ? Number(x[1]) : null; };
  return { cpus: val("MACHINE_CPUS"), memoryMb: val("MACHINE_MEMORY_MB") };
}

/** fly.toml against itself: the [env] size the health check expects must be the [[vm]] size. */
export function selfCheck(toml) {
  const vm = vmOf(toml), env = envSizeOf(toml), out = [];
  if (!vm) return out;
  if (env.cpus !== null && env.cpus !== vm.cpus) out.push(`fly.toml's [env] MACHINE_CPUS is ${env.cpus} but its [[vm]] block says ${vm.cpus}`);
  if (env.memoryMb !== null && vm.memoryMb !== null && env.memoryMb !== vm.memoryMb) out.push(`fly.toml's [env] MACHINE_MEMORY_MB is ${env.memoryMb} but its [[vm]] block says ${vm.memoryMb}`);
  return out;
}

/** The live size of the app's machines, from `flyctl scale show --json`: the "app" process group (or the only one). */
export function liveOf(json) {
  const list = Array.isArray(json) ? json : [];
  const g = list.find((x) => x.Process === "app") ?? (list.length === 1 ? list[0] : null);
  return g && g.CPUKind ? { kind: String(g.CPUKind), cpus: Number(g.CPUs), memoryMb: Number(g.Memory) } : null;
}

/** The differences, in words; empty when they agree. Memory is compared only when fly.toml sets it. */
export function compare(file, live) {
  const out = [];
  if (file.kind !== live.kind) out.push(`CPU kind: fly.toml "${file.kind}", the live machine "${live.kind}"`);
  if (file.cpus !== live.cpus) out.push(`CPUs: fly.toml ${file.cpus}, the live machine ${live.cpus}`);
  if (file.memoryMb !== null && file.memoryMb !== live.memoryMb) out.push(`memory: fly.toml ${file.memoryMb} MB, the live machine ${live.memoryMb} MB`);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const fs = await import("node:fs");
  const toml = fs.readFileSync(process.argv[2] ?? "fly.toml", "utf8");
  let input = "";
  for await (const d of process.stdin) input += d;
  const file = vmOf(toml);
  let live = null;
  try { live = liveOf(JSON.parse(input)); } catch { /* unreadable */ }
  if (!file) { console.log("::error::fly.toml has no [[vm]] block, so a deploy would pick a size of its own: not deployed"); process.exit(1); }
  if (!live) { console.log("::error::the live machine's size could not be read (flyctl scale show): not deployed. Run the workflow again; if it keeps failing, check the token."); process.exit(1); }
  const self = selfCheck(toml);
  if (self.length) { console.log(`::error::${self.join("; ")}: change them together. Not deployed.`); process.exit(1); }
  const diff = compare(file, live);
  console.log(`fly.toml: ${file.kind}, ${file.cpus} CPU(s), ${file.memoryMb ?? "?"} MB; live: ${live.kind}, ${live.cpus} CPU(s), ${live.memoryMb} MB`);
  if (diff.length) {
    console.log(`::error::the deploy would resize the machine (${diff.join("; ")}). Not deployed. Make fly.toml's [[vm]] block match the size you chose (fly scale vm), or scale the machine to fly.toml, then run this workflow again.`);
    process.exit(1);
  }
}

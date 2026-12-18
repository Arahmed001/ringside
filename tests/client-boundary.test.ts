import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/**
 * Code that runs in the browser ("use client") must never reach a module that opens the database or the file system. The build would fail on such an
 * import too, but late and with a bundler's message; this names the path from the client file to the server module. Type-only imports are erased and do
 * not count. (Next's `server-only` package cannot be used instead: the scripts and these tests import the same server modules outside Next.)
 */
const ROOT = process.cwd();
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));
const FILES = new Set(["app", "components", "lib"].flatMap(walk));
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");

function resolve(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? spec.slice(2) : spec.startsWith(".") ? path.normalize(path.join(path.dirname(from), spec)) : null;
  if (base === null) return null;
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) if (FILES.has(base + ext)) return base + ext;
  return null;
}

/** The modules a file loads when it runs: `import type` and `import { type A }` alone are left out. */
function runtimeImports(file: string, text = read(file)): { local: string[]; node: string[] } {
  const local: string[] = [], node: string[] = [];
  for (const m of text.matchAll(/^(?:import|export)(\s+type)?\s+([^;]*?)\s+from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|^import\s+["']([^"']+)["']/gm)) {
    if (m[1]) continue;
    const spec = m[3] ?? m[4] ?? m[5];
    const names = m[2]?.match(/^\{([^}]*)\}$/);
    if (names && names[1].split(",").every((n) => !n.trim() || n.trim().startsWith("type "))) continue;
    if (/^node:/.test(spec) || ["fs", "path", "crypto", "os", "child_process"].includes(spec)) node.push(spec);
    const r = resolve(file, spec);
    if (r) local.push(r);
  }
  return { local, node };
}

test("no file that runs in the browser reaches a module that opens the database or the file system", () => {
  const clients = [...FILES].filter((f) => /^\s*["']use client["']/.test(read(f)));
  assert.ok(clients.length > 20, "the client files were found");
  const problems: string[] = [];
  for (const start of clients) {
    const seen = new Map<string, string | null>([[start, null]]); // file -> the file that imported it, to print the path
    const queue = [start];
    while (queue.length) {
      const f = queue.shift()!;
      const { local, node } = runtimeImports(f);
      if (node.length) {
        const chain: string[] = []; for (let x: string | null = f; x; x = seen.get(x) ?? null) chain.unshift(x);
        problems.push(`${chain.join(" -> ")} (uses ${node.join(", ")})`);
        continue;
      }
      for (const n of local) if (!seen.has(n)) { seen.set(n, f); queue.push(n); }
    }
  }
  assert.deepEqual(problems, [], "browser code reaches server code: import only what the browser can run, or move the shared part to a module without node: imports");
});

test("the import reader: type-only imports do not count, a value import does", () => {
  const f = "components/X.tsx";
  assert.deepEqual(runtimeImports(f, `import type { World } from "@/lib/world";\nimport { type Boxer } from "@/lib/types";\n`).local, []);
  assert.deepEqual(runtimeImports(f, `import { getWorld } from "@/lib/world";\n`).local, ["lib/world.ts"]);
  assert.deepEqual(runtimeImports(f, `import fs from "node:fs";\n`).node, ["node:fs"]);
});

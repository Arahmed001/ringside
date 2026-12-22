import fs from "node:fs";
import path from "node:path";
import { PHOTO_FILE, photosDir } from "@/lib/photos/web";

/** A fighter's picture saved by the photo watcher (lib/photos/web.ts, round 239): read from this server's own folder, never fetched. Named by its content hash, so it never changes. */
export async function GET(_req: Request, ctx: { params: Promise<{ file: string }> }) {
  const file = (await ctx.params).file;
  let bytes: Buffer | null = null;
  if (PHOTO_FILE.test(file)) { try { bytes = fs.readFileSync(path.join(photosDir(), file)); } catch { bytes = null; } }
  if (!bytes) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  return new Response(new Uint8Array(bytes), { status: 200, headers: { "content-type": "image/webp", "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff", "x-robots-tag": "noindex" } });
}

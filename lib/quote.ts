/**
 * Round 254 (the owner's option 2): a quote that fits the correction form (12 to 300 characters): the whole sentence when it fits; otherwise the clause
 * that names the opponent (cut at ";" or ","), widened to its neighbours while it fits; failing that, 300 characters around the name. Always an exact
 * piece of the sentence, so the source check finds it on the page. 9 of the 69 corrections of 24 December were refused as too long before this.
 */
export const QUOTE_MAX = 300;
export function quoteFor(sentence: string, names: string[], max = QUOTE_MAX): string {
  const s = sentence.replace(/^result: /, "").trim();
  if (s.length <= max) return s;
  const at = names.map((n) => s.indexOf(n)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
  // the clauses, with where each starts
  const parts: { from: number; to: number }[] = [];
  const re = /[;,]\s+/g; let from = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) { parts.push({ from, to: m.index }); from = m.index + m[0].length; }
  parts.push({ from, to: s.length });
  let i = parts.findIndex((p) => at >= p.from && at <= p.to);
  if (i < 0) i = 0;
  let a = parts[i].from, b = parts[i].to;
  if (b - a <= max) {
    for (let grew = true; grew;) {
      grew = false;
      const next = parts.find((p) => p.from > b);
      if (next && next.to - a <= max) { b = next.to; grew = true; continue; }
      const prev = [...parts].reverse().find((p) => p.to < a);
      if (prev && b - prev.from <= max) { a = prev.from; grew = true; }
    }
    const q = s.slice(a, b).trim();
    if (q.length >= 12) return q;
  }
  const start = Math.max(0, Math.min(at - Math.floor(max / 3), s.length - max));
  return s.slice(start, start + max).trim();
}

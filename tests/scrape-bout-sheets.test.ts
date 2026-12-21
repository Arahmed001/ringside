import test from "node:test";
import assert from "node:assert/strict";
import { parseWeighLines } from "../lib/scrape/weighins";
import { directDownload, followRedirects, sheetLink } from "../lib/scrape/bout-sheets";
import { pdfText } from "../lib/research/fetcher";
import { SITES, WEIGH_IN_URL } from "../lib/scrape/sites";
import { afterAnotherFight, proseWeights } from "../lib/scrape/weighins-prose";

// round 231: Golden Boy's PDF bout sheets, and a prose sentence set in another fight

const SHEET = [
  "(Bout Card and Order Subject to Change)",
  "RED CORNER BLUE CORNER",
  "MAIN EVENT - WBO INTERCONTINENTAL MIDDLEWEIGHT TITLE - 12 ROUNDS",
  "Jaime MUNGUIA vs. Tureano JOHNSON",
  "Tijuana, MEX Nassau, BHS",
  "35-0 (28 KOs) 21-2-1 (15 KOs)",
  "Weight: 159.8 lbs. Weight: 159.6 lbs.",
  "CO-MAIN EVENT - VACANT WBC INTERNATIONAL SILVER WELTERWEIGHT TITLE - 12 ROUNDS",
  "Rashidi ELLIS vs. Alexis ROCHA",
  "Lynn, MA Santa Ana, CA",
  "22-0 (14 KOs) 16-0 (10 KOs)",
  "Weight: 146. 8 lbs. Weight: 146.6 lbs.",
  "SUPER FEATHERWEIGHTS - 10 ROUNDS",
  "Lamont ROACH JR. vs. Neil TABANAO",
  "Washington, D.C. Cebu, PHL",
  "19-1-1 (7 KOs) 17-7 (11 KOs)",
  "Weight: 129.8 lbs. Weight: 129.8 lbs.",
  "Bektemir MELIKUZIEV vs. Alan CAMPA",
  "Indio, CA Guaymas, MEX",
  "Weight: 168 lbs. Weight: 166.6 lbs.",
].join("\n");

test("round 231: a bout sheet's names, then both weights within three lines", () => {
  const lines = parseWeighLines(SHEET);
  const got = lines.map((l) => [l.a.name, l.a.lb, l.b.name, l.b.lb]);
  assert.deepEqual(got, [
    ["Jaime MUNGUIA", 159.8, "Tureano JOHNSON", 159.6],
    ["Alexis ROCHA", 146.6, "Rashidi ELLIS", null],
    ["Lamont ROACH JR.", 129.8, "Neil TABANAO", 129.8],
    ["Bektemir MELIKUZIEV", 168, "Alan CAMPA", 166.6],
  ]);
  // the quote runs from the names to the weights, as the sheet has them
  assert.equal(lines[0].line, "Jaime MUNGUIA vs. Tureano JOHNSON Tijuana, MEX Nassau, BHS 35-0 (28 KOs) 21-2-1 (15 KOs) Weight: 159.8 lbs. Weight: 159.6 lbs.");
  // "146. 8 lbs." is not read (Ellis), the other side is; a blank side ("Weight: 147 lbs. Weight:") gives only the first; the next names stop the search for weights
  assert.deepEqual(parseWeighLines("Evan SANCHEZ vs. Issouf KINDA\nWeight: 147 lbs. Weight:").map((l) => [l.a.name, l.a.lb, l.b.lb]), [["Evan SANCHEZ", 147, null]]);
  assert.deepEqual(parseWeighLines("Vergil ORTIZ JR. vs. Samuel VARGAS\nWeight: 147 lbs. Weight: 146. 6 lbs.").map((l) => [l.a.name, l.a.lb, l.b.lb]), [["Vergil ORTIZ JR.", 147, null]]);
  assert.deepEqual(parseWeighLines("A ONE vs. B TWO\nC THREE vs. D FOUR\nWeight: 150 lbs. Weight: 151 lbs.").map((l) => l.a.name), ["C THREE"]);
});

test("round 231: the bout-sheet link on a Golden Boy post, and Dropbox's download address", () => {
  const html = `<p>Indio, California</p><p>Click <a rel="noreferrer noopener" href="http://r20.rs6.net/tn.jsp?f=001x&amp;c=y" target="_blank">HERE</a> for PDF of Bout Sheet</p>`;
  assert.equal(sheetLink(html), "http://r20.rs6.net/tn.jsp?f=001x&c=y");
  assert.equal(sheetLink(`<p>Click&nbsp; <a href="https://x.test/a.pdf"><strong>HERE</strong></a> &nbsp;for PDF of Bout Sheet</p>`), "https://x.test/a.pdf");
  assert.equal(sheetLink(`<p><a href="https://x.test/">HERE</a> for tickets</p>`), null);
  assert.equal(directDownload("https://www.dropbox.com/scl/fi/abc/Bout-Sheet.pdf?rlkey=k&dl=0"), "https://www.dropbox.com/scl/fi/abc/Bout-Sheet.pdf?rlkey=k&dl=1");
  assert.equal(directDownload("https://example.com/a.pdf?dl=0"), "https://example.com/a.pdf?dl=0");
  assert.ok(SITES.goldenboy.sheets);
  for (const u of ["/jaime-munguia-vs-tureano-johnson-official-weights/", "/vergil-ortiz-jr-vs-samuel-vargas-official-weigh-in/"]) assert.ok(WEIGH_IN_URL.test(u), u);
});

test("round 231: a click counter's redirects are followed to Dropbox without reading a page", async () => {
  const seen: string[] = [];
  const fake = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push(`${init?.method} ${String(url)}`);
    if (String(url).startsWith("http://r20.rs6.net/")) return new Response(null, { status: 302, headers: { location: "https://www.dropbox.com/scl/fi/abc/Sheet.pdf?rlkey=k&dl=0" } });
    return new Response("page", { status: 200 });
  }) as typeof fetch;
  assert.equal(await followRedirects("http://r20.rs6.net/tn.jsp?f=1", "https://ringsidedb.app", fake), "https://www.dropbox.com/scl/fi/abc/Sheet.pdf?rlkey=k&dl=0");
  assert.deepEqual(seen, ["HEAD http://r20.rs6.net/tn.jsp?f=1"]);
  assert.equal(await followRedirects("https://x.test/nowhere", "https://ringsidedb.app", fake), null);
});

/** A one-page PDF with the given lines of text in Helvetica, built by hand (no file from anyone's site). */
function tinyPdf(lines: string[]): Uint8Array {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const content = `BT /F1 12 Tf 14 TL 50 750 Td ${lines.map((l) => `(${esc(l)}) Tj T*`).join(" ")} ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const at: number[] = [];
  objs.forEach((o, i) => { at.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

test("round 231: a PDF's text, a line to each line of type; not a PDF, or no text, is null", async () => {
  const text = await pdfText(tinyPdf(["Jaime MUNGUIA vs. Tureano JOHNSON", "Weight: 159.8 lbs. Weight: 159.6 lbs."]));
  assert.ok(text);
  assert.deepEqual(parseWeighLines(text!).map((l) => [l.a.lb, l.b.lb]), [[159.8, 159.6]]);
  assert.equal(await pdfText(new TextEncoder().encode("<html>not a pdf</html>")), null);
  assert.equal(await pdfText(tinyPdf([])), null);
});

test("round 231: a sentence after one set in another fight by its date is not this card's weight", () => {
  const text = [
    "Jaime Munguia stepped on the scale Friday afternoon at 169.1 pounds (76.7 kilograms).",
    "Munguia then rebounded from the Alvarez defeat with a tenth-round knockout of Erik Bazinyan (32-0-1 at the time) on Sept. 20 at Desert Diamond Arena in Glendale, Arizona. Munguia weighed 167.7 pounds during the official pre-fight weigh-in.",
    "Bruno Surace weighed 169.1 pounds. Munguia is fighting at home.",
  ].join("\n");
  assert.deepEqual([...afterAnotherFight(text)], ["Munguia weighed 167.7 pounds during the official pre-fight weigh-in."]);
  const got = proseWeights(text, [{ date: "2024-12-14", red: "Jaime Munguia", blue: "Bruno Surace" }]);
  assert.deepEqual(got.map((p) => [p.fighter, p.lb]), [["Jaime Munguia", 169.1], ["Bruno Surace", 169.1]]);
});

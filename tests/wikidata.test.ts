import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tempDb } from "./helpers";
import type { DatabaseSync } from "node:sqlite";

const cleanup = tempDb("wikidata");
after(cleanup);
const lit = (value: string) => ({ value });
let wd: typeof import("../lib/importers/wikidata");
let db: DatabaseSync;
before(async () => { wd = await import("../lib/importers/wikidata"); db = await (await import("../lib/db")).getDb(); });

// Fixtures copied from a live Wikidata Query Service response (2026-10-03)
const LIVE = [
  { b: lit("http://www.wikidata.org/entity/Q335701"), bLabel: lit("Francisco Rodríguez"), dob: lit("1945-09-20T00:00:00Z"), dobPrec: lit("11"), pobLabel: lit("Cumaná"), ctzLabel: lit("Venezuela"), h: lit("1.74"), m: lit("60"), img: lit("http://commons.wikimedia.org/wiki/Special:FilePath/Francisco%20%C2%ABMorochito%C2%BB%20Rodr%C3%ADguez.jpg"), dod: lit("2024-04-23T00:00:00Z") },
  { b: lit("http://www.wikidata.org/entity/Q335798"), bLabel: lit("Sugar Ray Leonard"), dob: lit("1956-05-17T00:00:00Z"), dobPrec: lit("11"), pobLabel: lit("Wilmington"), ctzLabel: lit("United States"), h: lit("1.7907"), img: lit("http://commons.wikimedia.org/wiki/Special:FilePath/Sugar%20Ray%20Leonard.jpg"), boxrec: lit("269") },
  { b: lit("http://www.wikidata.org/entity/Q335855"), bLabel: lit("Jake LaMotta"), dob: lit("1922-07-10T00:00:00Z"), dobPrec: lit("11"), pobLabel: lit("The Bronx"), ctzLabel: lit("United States"), h: lit("1.73"), img: lit("http://commons.wikimedia.org/wiki/Special:FilePath/Jake%20LaMotta%20signed%20photo%20postcard%201952.JPG"), dod: lit("2017-09-19T00:00:00Z"), boxrec: lit("9030") },
];

test("live response shapes parse into clean records", () => {
  const p = wd.parseBindings(LIVE);
  const leonard = p.get("Q335798")!, rodriguez = p.get("Q335701")!, lamotta = p.get("Q335855")!;
  assert.equal(leonard.heightCm, 179, "1.7907 m is 179 cm (the raw value was 70.5 inches)");
  assert.equal(rodriguez.heightCm, 174); assert.equal(rodriguez.weightKg, 60);
  assert.equal(leonard.birthDate, "1956-05-17"); assert.equal(leonard.birthYear, 1956);
  assert.equal(lamotta.imageFile, "Jake LaMotta signed photo postcard 1952.JPG");
  assert.equal(leonard.boxrecId, "269"); assert.equal(rodriguez.boxrecId, null);
  assert.equal(lamotta.deathDate, "2017-09-19");
});

test("edge cases: precision, conflicts, units, unresolved labels", () => {
  const e = wd.parseBindings([
    { b: lit("http://www.wikidata.org/entity/Q1"), bLabel: lit("Multi Value"), dob: lit("1980-01-01T00:00:00Z"), dobPrec: lit("9"), pobLabel: lit("Q999"), h: lit("1.80"), m: lit("70") },
    { b: lit("http://www.wikidata.org/entity/Q1"), h: lit("1.82") }, { b: lit("http://www.wikidata.org/entity/Q1"), h: lit("1.78") },
    { b: lit("http://www.wikidata.org/entity/Q2"), bLabel: lit("Conflicting"), dob: lit("1990-03-04T00:00:00Z"), dobPrec: lit("11") },
    { b: lit("http://www.wikidata.org/entity/Q2"), dob: lit("1990-03-05T00:00:00Z"), dobPrec: lit("11") },
    { b: lit("http://www.wikidata.org/entity/Q3"), bLabel: lit("Silly"), h: lit("17.4"), m: lit("5") },
    { b: lit("http://www.wikidata.org/entity/Q3"), teacherLabel: lit("A Trainer") }, { b: lit("http://www.wikidata.org/entity/Q3"), teacherLabel: lit("A Trainer") },
  ]);
  const q1 = e.get("Q1")!, q2 = e.get("Q2")!, q3 = e.get("Q3")!;
  assert.ok(q1.birthYear === 1980 && q1.birthDate === null, "a year-precision date gives a year, not an invented day");
  assert.equal(q1.birthPlace, null, "an unresolved label (bare Q-id) is ignored");
  assert.equal(q1.heightCm, 180, "several heights: the median");
  assert.ok(q2.birthDate === null && q2.birthYear === 1990, "two different exact dates: refuse to pick");
  assert.ok(q3.heightCm === null && q3.weightKg === null, "implausible values are dropped");
  assert.equal(q3.teachers.length, 1);
});

test("the query reads unit-normalised quantities and batches by id", () => {
  const q = wd.batchQuery(["Q1", "Q2"]);
  assert.match(q, /psn:P2048/); assert.match(q, /psn:P2067/); assert.match(q, /VALUES \?b \{ wd:Q1 wd:Q2 \}/);
});

test("enrichment links by BoxRec ID or by unique name + birth year, and only fills blanks", () => {
  const mine = db.prepare("SELECT id, name, birth_year, birth_date, birth_place FROM boxers ORDER BY id LIMIT 6").all() as { id: number; name: string; birth_year: number; birth_date: string | null; birth_place: string | null }[];
  db.exec(`UPDATE boxers SET boxrec_id = '777' WHERE id = ${mine[0].id}`);
  const ins = db.prepare("INSERT INTO wikidata_boxers (qid, name, birth_date, birth_year, birth_place, country, boxrec_id, residence) VALUES (?,?,?,?,?,?,?,?)");
  ins.run("QA", "Totally Different Name", "1970-02-02", mine[0].birth_year, "Wikidata City", "X", "777", "Wikidata Residence");
  ins.run("QB", mine[1].name.toUpperCase() + "!", "1971-03-03", mine[1].birth_year, "Elsewhere", "X", null, null);
  ins.run("QC", mine[2].name, null, mine[2].birth_year, "P1", "X", null, null); ins.run("QD", mine[2].name, null, mine[2].birth_year, "P2", "X", null, null);
  ins.run("QE", mine[3].name, "1960-01-01", mine[3].birth_year + 9, "Wrong", "X", null, null);
  const s = wd.enrichFromWikidata(db);
  const got = (id: number) => db.prepare("SELECT wikidata_id q, birth_date d, birth_place bp FROM boxers WHERE id = ?").get(id) as { q: string | null; d: string | null; bp: string | null };
  assert.equal(got(mine[0].id).q, "QA"); assert.equal(s.byBoxrecId, 1);
  assert.equal(got(mine[0].id).d, mine[0].birth_date, "our own birth date is never overwritten");
  assert.equal(got(mine[0].id).bp, mine[0].birth_place, "our own birthplace is never overwritten");
  assert.equal(got(mine[1].id).q, "QB"); assert.equal(s.byNameYear, 1);
  assert.equal(got(mine[2].id).q, null, "two candidates: ambiguous, left unlinked"); assert.ok(s.ambiguous >= 1);
  assert.equal(got(mine[3].id).q, null, "same name but a different birth year: not him");
  db.exec(`UPDATE boxers SET birth_place = NULL, wikidata_id = NULL WHERE id = ${mine[1].id}`);
  wd.enrichFromWikidata(db);
  assert.equal(got(mine[1].id).bp, "Elsewhere", "a blank field is filled");
});

test("a fighter whose birth year is unknown can still be linked by BoxRec ID, and the match fills it; one whose year is known is never overwritten", () => {
  const rows = db.prepare("SELECT id, birth_year FROM boxers ORDER BY id LIMIT 3 OFFSET 20").all() as { id: number; birth_year: number }[];
  db.exec(`UPDATE boxers SET boxrec_id = '881', birth_year = NULL, birth_date = NULL, wikidata_id = NULL WHERE id = ${rows[0].id}`);
  db.exec(`UPDATE boxers SET boxrec_id = '882', wikidata_id = NULL WHERE id = ${rows[1].id}`);
  const ins = db.prepare("INSERT INTO wikidata_boxers (qid, name, birth_date, birth_year, birth_place, country, boxrec_id, residence) VALUES (?,?,?,?,?,?,?,?)");
  ins.run("QU1", "Anyone", "1983-06-06", 1983, "Somewhere", "X", "881", null);
  ins.run("QU2", "Anyone Else", "1950-01-01", rows[1].birth_year, "Elsewhere", "X", "882", null);
  const s = wd.enrichFromWikidata(db);
  const got = (id: number) => db.prepare("SELECT wikidata_id q, birth_year y FROM boxers WHERE id = ?").get(id) as { q: string | null; y: number | null };
  assert.deepEqual({ ...got(rows[0].id) }, { q: "QU1", y: 1983 }, "linked despite having no birth year to compare, and the year is filled from the match");
  assert.ok(s.filled.birthYear >= 1);
  assert.deepEqual({ ...got(rows[1].id) }, { q: "QU2", y: rows[1].birth_year }, "a known birth year is left as it was");
});

test("the extras query also asks for the Arabic label, the nickname and the English article title", () => {
  const q = wd.extrasQuery(["Q1", "Q2"]);
  assert.match(q, /LANG\(\?ar\) = "ar"/); assert.match(q, /wdt:P1449/); assert.match(q, /schema:isPartOf <https:\/\/en\.wikipedia\.org\/>/);
  assert.match(q, /VALUES \?b \{ wd:Q1 wd:Q2 \}/);
});

test("an Arabic name is shown only if it is Arabic script and nothing else; a nickname only if there is exactly one that a person could set; an article title only if it is safe in a link", () => {
  assert.equal(wd.cleanArabicName("محمد علي كلاي"), "محمد علي كلاي");
  assert.equal(wd.cleanArabicName("  أونيل   بيل "), "أونيل بيل", "spacing is tidied");
  assert.equal(wd.cleanArabicName("\u200fهنري ماسكه\u200e"), "هنري ماسكه", "direction marks are stripped");
  assert.equal(wd.cleanArabicName("علي\nكلاي"), "علي كلاي", "a line break is tidied to a space: the result is always one clean line");
  for (const bad of ["Muhammad Ali", "محمد Ali", "علي 2", "علي <b>", "", "   ", "ا".repeat(81), "- علي", "٣٠", undefined, null]) assert.equal(wd.cleanArabicName(bad as string | null | undefined), null, String(bad));
  assert.equal(wd.cleanNickname("The Greatest"), "The Greatest"); assert.equal(wd.cleanNickname("Sugar Ray"), "Sugar Ray");
  for (const bad of ["", "<script>", "x".repeat(41), "-dash first", "a\u0000b"]) assert.equal(wd.cleanNickname(bad), null, bad);
  assert.equal(wd.cleanWikiTitle("Muhammad Ali"), "Muhammad Ali");
  for (const bad of ["a|b", "[[x]]", "x{y}", "a<b", "a\nb", "", "x", "a#b", "a?b", "x".repeat(201)]) assert.equal(wd.cleanWikiTitle(bad), null, bad);
});

test("extras are read per boxer: the one Arabic label, the single nickname, the article title; several different nicknames, or an unsafe value, give none", () => {
  const e = (b: string, extra: Record<string, { value: string }>) => ({ b: { value: `http://www.wikidata.org/entity/${b}` }, ...extra });
  const m = wd.parseExtras([
    e("Q1", { ar: lit("جو لويس"), nick: lit("The Brown Bomber"), enwiki: lit("Joe Louis") }),
    e("Q1", { ar: lit("جو لويس"), nick: lit("The Brown Bomber"), award: lit("http://www.wikidata.org/entity/Q9"), awardLabel: lit("Fighter of the Year") }),
    e("Q2", { nick: lit("Iron") }), e("Q2", { nick: lit("Mike") }),
    e("Q3", { ar: lit("Latin Name"), enwiki: lit("bad|title"), nick: lit("<b>") }),
  ]);
  const q1 = m.get("Q1")!, q2 = m.get("Q2")!, q3 = m.get("Q3")!;
  assert.deepEqual([q1.arabicName, q1.nickname, q1.enwiki], ["جو لويس", "The Brown Bomber", "Joe Louis"], "the same value on several rows is one value");
  assert.equal(q1.awards.length, 1);
  assert.equal(q2.nickname, null, "two different nicknames: no telling which he goes by");
  assert.deepEqual([q3.arabicName, q3.nickname, q3.enwiki], [null, null, null]);
});

test("applying the labels fills blanks only: an Arabic name is added as unreviewed Wikidata unless one exists; a nickname and an article title only where there is none; nothing changes on a second run", () => {
  const rows = db.prepare("SELECT id, name, nickname FROM boxers ORDER BY id LIMIT 4 OFFSET 40").all() as { id: number; name: string; nickname: string | null }[];
  db.prepare("UPDATE boxers SET nickname = NULL, wikipedia_title = NULL WHERE id IN (?,?,?)").run(rows[0].id, rows[1].id, rows[2].id);
  db.prepare("UPDATE boxers SET nickname = 'Own Nick', wikipedia_title = 'Own title' WHERE id = ?").run(rows[3].id);
  db.prepare("DELETE FROM name_translations WHERE en IN (?,?,?,?)").run(...rows.map((r) => r.name));
  db.prepare("INSERT INTO name_translations (en, locale, text, source, reviewed) VALUES (?, 'ar', 'ترجمة شخص', 'editor', 1)").run(rows[1].name);
  const ins = db.prepare("INSERT INTO wikidata_boxers (qid, name, birth_year, ar_label, nickname, enwiki, matched_boxer_id) VALUES (?,?,?,?,?,?,?)");
  ins.run("QL0", "x", 1970, "اسم عربي", "The Nick", "Article Zero", rows[0].id);
  ins.run("QL1", "x", 1970, "اسم آخر", "Other Nick", "Article One", rows[1].id);
  ins.run("QL2", "x", 1970, "Latin only", "<b>", "bad|title", rows[2].id);
  ins.run("QL3", "x", 1970, "اسم رابع", "Wikidata Nick", "Article Three", rows[3].id);
  const s = wd.enrichFromWikidata(db);
  const tr = (n: string) => db.prepare("SELECT text, source, reviewed FROM name_translations WHERE en = ? AND locale = 'ar'").get(n) as { text: string; source: string; reviewed: number } | undefined;
  const b = (id: number) => db.prepare("SELECT nickname n, wikipedia_title w FROM boxers WHERE id = ?").get(id) as { n: string | null; w: string | null };
  assert.deepEqual({ ...tr(rows[0].name)! }, { text: "اسم عربي", source: "wikidata", reviewed: 0 }, "added, and not marked reviewed by a person");
  assert.deepEqual({ ...tr(rows[1].name)! }, { text: "ترجمة شخص", source: "editor", reviewed: 1 }, "a person's translation is never replaced");
  assert.equal(tr(rows[2].name), undefined, "a label with Latin letters is not stored");
  assert.deepEqual({ ...b(rows[0].id) }, { n: "The Nick", w: "Article Zero" }); assert.deepEqual({ ...b(rows[1].id) }, { n: "Other Nick", w: "Article One" });
  assert.deepEqual({ ...b(rows[2].id) }, { n: null, w: null }, "unsafe values are dropped");
  assert.deepEqual({ ...b(rows[3].id) }, { n: "Own Nick", w: "Own title" }, "a nickname and a title already there are kept");
  assert.ok(s.names.added >= 2 && s.names.kept >= 1 && s.filled.nickname >= 2 && s.filled.wikipedia >= 2);
  const again = wd.enrichFromWikidata(db);
  assert.deepEqual([again.names.added, again.filled.nickname, again.filled.wikipedia], [0, 0, 0], "a second run adds nothing");
});

test("a link to an article is built from its title: spaces become underscores, other characters are encoded", async () => {
  const { wikipediaUrl } = await import("../lib/facts");
  assert.equal(wikipediaUrl("Muhammad Ali"), "https://en.wikipedia.org/wiki/Muhammad_Ali");
  assert.equal(wikipediaUrl("Sugar Ray Leonard (boxer)"), "https://en.wikipedia.org/wiki/Sugar_Ray_Leonard_(boxer)");
  assert.match(wikipediaUrl('Weird "title" & more'), /^https:\/\/en\.wikipedia\.org\/wiki\/Weird_%22title%22_%26_more$/);
  assert.doesNotMatch(wikipediaUrl("a b/c"), / /);
});

const ex = (b: string, extra: Record<string, { value: string }>) => ({ b: lit(`http://www.wikidata.org/entity/${b}`), ...extra });

test("extras query asks for the Hall of Fame, Olympedia and award properties", () => {
  const q = wd.extrasQuery(["Q1", "Q2"]);
  assert.match(q, /VALUES \?b \{ wd:Q1 wd:Q2 \}/);
  assert.match(q, /wdt:P4474/); assert.match(q, /wdt:P8286/); assert.match(q, /pq:P585/);
});

test("extras parse: IDs validated, awards deduplicated, ordered by year, kinds told apart", () => {
  const e = wd.parseExtras([
    ex("Q10", { hof: lit("modern/leonardray"), oly: lit("12345"), award: lit("http://www.wikidata.org/entity/Q572227"), awardLabel: lit("International Boxing Hall of Fame"), awardYear: lit("1997-01-01T00:00:00Z") }),
    ex("Q10", { award: lit("http://www.wikidata.org/entity/Q572227"), awardLabel: lit("International Boxing Hall of Fame"), awardYear: lit("1997-01-01T00:00:00Z") }),
    ex("Q10", { award: lit("http://www.wikidata.org/entity/Q137999389"), awardLabel: lit("WBC World Light Heavyweight Champion") }),
    ex("Q10", { award: lit("http://www.wikidata.org/entity/Q7634895"), awardLabel: lit("BWAA Fighter of the Year"), awardYear: lit("1981-01-01T00:00:00Z") }),
    ex("Q10", { award: lit("http://www.wikidata.org/entity/Q999"), awardLabel: lit("Q999") }),
    ex("Q11", { hof: lit("../etc/passwd"), oly: lit("abc") }),
  ]);
  const a = e.get("Q10")!;
  assert.equal(a.ibhofId, "modern/leonardray"); assert.equal(a.olympediaId, "12345");
  assert.deepEqual(a.awards.map((x) => [x.label, x.year, x.kind]), [
    ["BWAA Fighter of the Year", 1981, "award"], ["International Boxing Hall of Fame", 1997, "hall_of_fame"], ["WBC World Light Heavyweight Champion", null, "title"],
  ], "one row per award and year; an unresolved label (bare Q-id) is dropped; undated awards sort last");
  const b = e.get("Q11")!;
  assert.equal(b.ibhofId, null, "a path-traversal-looking ID is rejected"); assert.equal(b.olympediaId, null, "a non-numeric Olympedia ID is rejected");
});

test("enrichment copies IDs and honours to linked fighters, replaces Wikidata's own rows, never touches other sources", () => {
  const [f] = db.prepare("SELECT id, name, birth_year FROM boxers ORDER BY id DESC LIMIT 1").all() as { id: number; name: string; birth_year: number }[];
  db.prepare("INSERT INTO wikidata_boxers (qid, name, birth_year, ibhof_id, olympedia_id, awards) VALUES (?,?,?,?,?,?)").run(
    "QH", f.name, f.birth_year, "classic/test", "999", JSON.stringify([{ qid: "Q1", label: "International Boxing Hall of Fame", year: 2005, kind: "hall_of_fame" }, { qid: "Q2", label: "Fighter of the Year", year: 2001, kind: "award" }]));
  db.prepare("INSERT INTO honours (boxer_id, kind, label, year, source) VALUES (?,?,?,?,?)").run(f.id, "award", "Editor's pick", 2020, "editor");
  const s = wd.enrichFromWikidata(db);
  const boxer = db.prepare("SELECT ibhof_id h, olympedia_id o FROM boxers WHERE id = ?").get(f.id) as { h: string | null; o: string | null };
  assert.equal(boxer.h, "classic/test"); assert.equal(boxer.o, "999");
  assert.ok(s.honours.hallOfFame >= 1 && s.honours.olympedia >= 1 && s.honours.rows >= 2);
  const rows = () => db.prepare("SELECT kind, label, year, source FROM honours WHERE boxer_id = ? ORDER BY source, year").all(f.id) as { kind: string; label: string; year: number; source: string }[];
  assert.deepEqual(rows().map((r) => `${r.source}:${r.label}:${r.year}`), ["editor:Editor's pick:2020", "wikidata:Fighter of the Year:2001", "wikidata:International Boxing Hall of Fame:2005"]);
  // Wikidata drops one award upstream: it disappears here, the editor's row stays, and a second run adds no duplicates
  db.prepare("UPDATE wikidata_boxers SET awards = ? WHERE qid = 'QH'").run(JSON.stringify([{ qid: "Q1", label: "International Boxing Hall of Fame", year: 2005, kind: "hall_of_fame" }]));
  wd.enrichFromWikidata(db); wd.enrichFromWikidata(db);
  assert.deepEqual(rows().map((r) => `${r.source}:${r.label}`), ["editor:Editor's pick", "wikidata:International Boxing Hall of Fame"]);
  // a feed-supplied ID is never overwritten
  db.prepare("UPDATE boxers SET ibhof_id = 'feed/own' WHERE id = ?").run(f.id);
  wd.enrichFromWikidata(db);
  assert.equal((db.prepare("SELECT ibhof_id h FROM boxers WHERE id = ?").get(f.id) as { h: string }).h, "feed/own");
});

test("the world carries a fighter's article title, so the profile can link to it; a fighter without one has none", async () => {
  const [a, b] = db.prepare("SELECT id FROM boxers ORDER BY id LIMIT 2 OFFSET 80").all() as { id: number }[];
  db.prepare("UPDATE boxers SET wikipedia_title = 'Some Article' WHERE id = ?").run(a.id);
  db.prepare("UPDATE boxers SET wikipedia_title = NULL WHERE id = ?").run(b.id);
  const w = await (await import("../lib/world")).getWorld();
  assert.equal(w.byId.get(a.id)!.wikipediaTitle, "Some Article");
  assert.equal(w.byId.get(b.id)!.wikipediaTitle, null);
});

test("a life that does not fit the career is not a match, and a link made on a name and a country alone is taken back when it does not fit", () => {
  assert.ok(wd.careerFits(1990, null, 2010, 2024));
  assert.ok(!wd.careerFits(1953, null, 2026, 2026), "a man born in 1953 does not debut in 2026");
  assert.ok(!wd.careerFits(2000, null, 2012, 2020), "a debut at 12");
  assert.ok(!wd.careerFits(1960, "1999-01-01", 1985, 2005), "a fight after the death");
  assert.ok(wd.careerFits(null, null, 2010, 2024), "no birth year, nothing to disagree with");
  assert.ok(wd.careerFits(1966, null, 1985, 2024), "a veteran's exhibition at 58 (Tyson v Paul) fits");
  assert.ok(!wd.careerFits(1940, null, 1960, 2024), "a fight at 84 does not");
  const rows = db.prepare(`SELECT b.id, b.name, (SELECT MIN(CAST(substr(e.date,1,4) AS INTEGER)) FROM bouts x JOIN events e ON e.id = x.event_id WHERE x.red_id = b.id OR x.blue_id = b.id) first,
    (SELECT MAX(CAST(substr(e.date,1,4) AS INTEGER)) FROM bouts x JOIN events e ON e.id = x.event_id WHERE x.red_id = b.id OR x.blue_id = b.id) last FROM boxers b WHERE b.wikidata_id IS NULL ORDER BY b.id LIMIT 40`).all() as { id: number; name: string; first: number | null; last: number | null }[];
  const withBouts = rows.filter((r) => r.first !== null && new Set(rows.filter((x) => x.name === r.name).map((x) => x.id)).size === 1);
  const [wrong, right, byYear] = withBouts;
  const stage = db.prepare("INSERT INTO wikidata_boxers (qid, name, birth_date, birth_year, birth_place, country, residence, nickname, enwiki, matched_boxer_id, match_method) VALUES (?,?,?,?,?,?,?,?,?,?,?)");
  stage.run("QW1", wrong.name, `${wrong.last! - 70}-01-01`, wrong.last! - 70, "Wrong Town", "X", "Wrong Home", "The Wrong One", "Wrong_Person", wrong.id, "name+country");
  stage.run("QW2", right.name, `${right.last! - 25}-01-01`, right.last! - 25, "Right Town", "X", null, null, null, right.id, "name+country");
  stage.run("QW3", byYear.name, `${byYear.last! - 70}-01-01`, byYear.last! - 70, "Year Town", "X", null, null, null, byYear.id, "name+birth_year");
  for (const [id, q, y, place] of [[wrong.id, "QW1", wrong.last! - 70, "Wrong Town"], [right.id, "QW2", right.last! - 25, "Right Town"], [byYear.id, "QW3", byYear.last! - 70, "Year Town"]] as [number, string, number, string][])
    db.prepare("UPDATE boxers SET wikidata_id = ?, birth_year = ?, birth_date = ?, birth_place = ?, wikipedia_title = ? WHERE id = ?").run(q, y, `${y}-01-01`, place, id === wrong.id ? "Wrong Person" : null, id);
  db.prepare("UPDATE boxers SET residence = 'Wrong Home', nickname = 'The Wrong One', photo_url = 'x', photo_credit = 'y' WHERE id = ?").run(wrong.id);
  db.prepare("INSERT OR REPLACE INTO honours (boxer_id, kind, label, year, source) VALUES (?, 'award', 'A wrong award', 2000, 'wikidata')").run(wrong.id);
  db.prepare("INSERT OR REPLACE INTO boxer_media (boxer_id, status) VALUES (?, 'matched')").run(wrong.id);
  db.prepare("INSERT OR REPLACE INTO name_translations (en, locale, text, source, reviewed) VALUES (?, 'ar', 'اسم خطأ', 'wikidata', 0)").run(wrong.name);
  assert.equal(wd.repairWikidataLinks(db), 1, "only the link that does not fit, and only a name-and-country link");
  const w = db.prepare("SELECT wikidata_id, birth_year, birth_date, birth_place, residence, nickname, wikipedia_title, photo_url FROM boxers WHERE id = ?").get(wrong.id) as Record<string, unknown>;
  assert.deepEqual(Object.values(w), [null, null, null, null, null, null, null, null], "everything the link brought in is gone");
  assert.equal((db.prepare("SELECT COUNT(*) c FROM honours WHERE boxer_id = ? AND source = 'wikidata'").get(wrong.id) as { c: number }).c, 0);
  assert.equal((db.prepare("SELECT COUNT(*) c FROM name_translations WHERE en = ? AND source = 'wikidata'").get(wrong.name) as { c: number }).c, 0);
  assert.equal((db.prepare("SELECT matched_boxer_id m FROM wikidata_boxers WHERE qid = 'QW1'").get() as { m: number | null }).m, null);
  assert.equal((db.prepare("SELECT wikidata_id q FROM boxers WHERE id = ?").get(right.id) as { q: string }).q, "QW2", "a link that fits stays");
  assert.equal((db.prepare("SELECT wikidata_id q FROM boxers WHERE id = ?").get(byYear.id) as { q: string }).q, "QW3", "a link made on a birth year as well is not this rule's to take back");
  assert.equal(wd.repairWikidataLinks(db), 0, "run again, nothing more");
});

test("fighters are shown under the name people know: accents restored, a fuller name shortened, a birth name replaced from the curated list; the feed's name stays searchable and the page address does not move", () => {
  const pool = db.prepare("SELECT id, name FROM boxers WHERE wikidata_id IS NULL AND birth_year IS NOT NULL ORDER BY id LIMIT 60").all() as { id: number; name: string }[];
  const uniq = pool.filter((b) => pool.filter((o) => o.name === b.name).length === 1);
  const [accent, fuller, birth] = uniq;
  const row = (id: number) => db.prepare("SELECT name, slug, aliases, birth_year, country, wikidata_id FROM boxers WHERE id = ?").get(id) as { name: string; slug: string; aliases: string | null; birth_year: number; country: string; wikidata_id: string | null };
  const A = row(accent.id), F = row(fuller.id), B = row(birth.id);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ringnames-"));
  fs.writeFileSync(path.join(dir, "ring-names.json"), JSON.stringify({ [B.name]: "Ring Nameson" }));
  process.env.I18N_DIR = dir;
  const ins = db.prepare("INSERT INTO wikidata_boxers (qid, name, birth_year, country, matched_boxer_id, match_method) VALUES (?,?,?,?,?,?)");
  // 1. an accent: linked by name and birth year already, the label carries the accents
  const accented = A.name.replace(/[aeiou]/, (v) => ({ a: "á", e: "é", i: "í", o: "ó", u: "ú" })[v as "a"]);
  assert.notEqual(accented, A.name, "the fixture name has a vowel to accent");
  ins.run("QD1", accented, A.birth_year, A.country, accent.id, "name+birth_year");
  db.prepare("UPDATE boxers SET wikidata_id = 'QD1' WHERE id = ?").run(accent.id);
  // 2. a fuller name: the feed has "First Last", Wikidata "First Middle Last", same birth year and nation
  const [first, ...rest] = F.name.split(" ");
  ins.run("QD2", `${first} Middlename ${rest.join(" ")}`.trim(), F.birth_year, F.country, null, null);
  // 3. a birth name from the list
  ins.run("QD3", "Ring Nameson", B.birth_year, B.country, null, null);
  const s = wd.enrichFromWikidata(db);
  delete process.env.I18N_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
  const a = row(accent.id), f = row(fuller.id), b = row(birth.id);
  assert.equal(a.name, accented); assert.ok(JSON.parse(a.aliases!).includes(A.name)); assert.equal(a.slug, A.slug, "the address does not change");
  assert.ok(rest.length >= 1, "the fixture name has two words"); assert.equal(f.wikidata_id, "QD2"); assert.equal(f.name, `${first} Middlename ${rest.join(" ")}`.trim()); assert.ok(JSON.parse(f.aliases!).includes(F.name));
  assert.equal(b.wikidata_id, "QD3"); assert.equal(b.name, "Ring Nameson"); assert.ok(JSON.parse(b.aliases!).includes(B.name), "the birth name is still searchable");
  assert.ok(s.linked >= 2);
});

test("a name that differs from the label only by Jr. or III keeps the suffix", () => {
  const b = db.prepare("SELECT id, name, birth_year, country FROM boxers WHERE wikidata_id IS NULL AND birth_year IS NOT NULL AND name NOT LIKE '% Jr%' ORDER BY id DESC LIMIT 1").get() as { id: number; name: string; birth_year: number; country: string };
  db.prepare("UPDATE boxers SET name = ? WHERE id = ?").run(`${b.name} Jr.`, b.id);
  db.prepare("INSERT INTO wikidata_boxers (qid, name, birth_year, country) VALUES (?,?,?,?)").run("QD9", b.name, b.birth_year, b.country);
  wd.enrichFromWikidata(db);
  const r = db.prepare("SELECT name, wikidata_id FROM boxers WHERE id = ?").get(b.id) as { name: string; wikidata_id: string | null };
  assert.equal(r.wikidata_id, "QD9", "linked"); assert.equal(r.name, `${b.name} Jr.`, "and still named with the suffix");
});

test("an entity one of our fighters holds is not given to a second profile of the same name and year; a name and year two of ours share links neither", () => {
  const ins = db.prepare("INSERT INTO boxers (external_id, slug, name, birth_year) VALUES (?, ?, ?, ?)");
  ins.run("wd-champ", "wd-champ", "Jesus Chavez Test", 1972);
  const champ = (db.prepare("SELECT id FROM boxers WHERE external_id = 'wd-champ'").get() as { id: number }).id;
  db.prepare("INSERT INTO wikidata_boxers (qid, name, birth_date, birth_year, birth_place, country, boxrec_id) VALUES ('QCH', 'Jesus Chavez Test', '1972-11-12', 1972, 'Parral', 'Mexico', '8789')").run();
  wd.enrichFromWikidata(db);
  assert.equal((db.prepare("SELECT wikidata_id q FROM boxers WHERE id = ?").get(champ) as { q: string }).q, "QCH");
  // a journeyman of the same name and year arrives later: the champion's entity stays the champion's
  ins.run("wd-journey", "wd-journey", "Jesús Chávez Test", 1972);
  wd.enrichFromWikidata(db);
  const j = db.prepare("SELECT wikidata_id q, birth_date d, boxrec_id bx FROM boxers WHERE external_id = 'wd-journey'").get() as { q: string | null; d: string | null; bx: string | null };
  assert.deepEqual({ ...j }, { q: null, d: null, bx: null });
  // two of ours share a name and year, neither linked yet: an entity of that name and year goes to neither
  ins.run("wd-twin-a", "wd-twin-a", "Same Name Test", 1990); ins.run("wd-twin-b", "wd-twin-b", "Same Name Test", 1990);
  db.prepare("INSERT INTO wikidata_boxers (qid, name, birth_year, country) VALUES ('QSN', 'Same Name Test', 1990, 'X')").run();
  wd.enrichFromWikidata(db);
  assert.equal((db.prepare("SELECT count(*) n FROM boxers WHERE wikidata_id = 'QSN'").get() as { n: number }).n, 0);
});

test("a link the owner took back (an unlink entry in data/corrections/fighters.json) is not made again on the next run", () => {
  const file = path.join(os.tmpdir(), `wd-refused-${process.pid}.json`);
  fs.writeFileSync(file, JSON.stringify([{ unlink: "wd-ivanov", wikidata: "QIV", reason: "an amateur of the same name", decided: "owner, 2026-12-18" }]));
  process.env.FIGHTER_CORRECTIONS = file;
  try {
    db.prepare("INSERT INTO boxers (external_id, slug, name, birth_year, country) VALUES ('wd-ivanov', 'wd-ivanov', 'Refused Ivanov Test', 1982, 'Russia')").run();
    db.prepare("INSERT INTO wikidata_boxers (qid, name, birth_date, birth_year, birth_place, country) VALUES ('QIV', 'Refused Ivanov Test', '1983-06-24', 1983, 'Cherepovets', 'Russia')").run();
    wd.enrichFromWikidata(db);
    assert.deepEqual({ ...(db.prepare("SELECT wikidata_id q, birth_date d FROM boxers WHERE external_id = 'wd-ivanov'").get() as object) }, { q: null, d: null });
  } finally { delete process.env.FIGHTER_CORRECTIONS; fs.rmSync(file, { force: true }); }
});

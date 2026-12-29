import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { unconfirmedFights, type LeftOut } from "../lib/unconfirmed-fights";
import { loadFightCorrections } from "../lib/fight-corrections";

/** Round 301: a fight one record dates wrongly is left out of the unconfirmed report, and counted, when another fighter's record on the same card
 *  has the card's own date. */

const table = (rows: string[]) => `==Professional boxing record==
{| class="wikitable"
! No. !! Result !! Record !! Opponent !! Type !! Round, time !! Date !! Location !! Notes
${rows.map((r) => `|-\n${r}`).join("\n")}
|}`;
const row = (opp: string, date: string) => `| 1 || Win || 1–0 || align=left|${opp} || UD || 10 || ${date} || align=left|Somewhere ||`;
const edges = [row("Opening Bout", "1 January 2020"), row("Closing Bout", "1 January 2026")];

function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r301-"));
  const page = (name: string, rows: string[]) => fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ page: name, revision: "1", wikitext: table([...edges, ...rows]) }));
  // Tony Star's record puts both his fights two days early; on card 1 Clara Champ's record (a stored article) has the card's date, on card 2 Pete
  // Plain's page (no stored article, read by name) has it, on card 3 nobody else's record speaks, on card 4 Pete's page has a namesake's fight
  // ("Gus Other", not his opponent there)
  page("Tony_Star", [row("Ed Easy", "25 July 2025"), row("Fred Fall", "8 March 2025"), row("Gary Gone", "9 May 2024"), row("Hal Hold", "10 June 2023")]);
  page("Clara_Champ", [row("Lani Lane", "27 July 2025")]);
  page("Pete_Plain", [row("Quinn Quill", "10 March 2025"), row("Gus Other", "12 June 2023")]);
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE boxers (id INTEGER PRIMARY KEY, external_id TEXT, slug TEXT, name TEXT, aliases TEXT, nickname TEXT, wikipedia_title TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, name TEXT, date TEXT);
    CREATE TABLE bouts (id INTEGER PRIMARY KEY, external_id TEXT, event_id INT, red_id INT, blue_id INT, winner_id INT, status TEXT);
    INSERT INTO boxers VALUES (1,'T','tony-star','Tony Star',NULL,NULL,'Tony_Star'),(2,'E','ed-easy','Ed Easy',NULL,NULL,NULL),(3,'C','clara-champ','Clara Champ',NULL,NULL,'Clara_Champ'),
      (4,'L','lani-lane','Lani Lane',NULL,NULL,NULL),(5,'F','fred-fall','Fred Fall',NULL,NULL,NULL),(6,'P','pete-plain','Pete Plain',NULL,NULL,NULL),(7,'Q','quinn-quill','Quinn Quill',NULL,NULL,NULL),
      (8,'G','gary-gone','Gary Gone',NULL,NULL,NULL),(9,'H','hal-hold','Hal Hold',NULL,NULL,NULL),(10,'I','ian-ill','Ian Ill',NULL,NULL,NULL);
    INSERT INTO events VALUES (1,'Card 1','2025-07-27'),(2,'Card 2','2025-03-10'),(3,'Card 3','2024-05-11'),(4,'Card 4','2023-06-12');
    INSERT INTO bouts VALUES (1,'b1',1,1,2,1,NULL),(2,'b2',1,3,4,3,NULL),(3,'b3',2,1,5,1,NULL),(4,'b4',2,6,7,6,NULL),(5,'b5',3,1,8,1,NULL),
      (6,'b6',4,1,9,1,NULL),(7,'b7',4,6,10,6,NULL);`);
  return { dir, db };
}

test("round 301: another record on the card with its date makes the odd one the record's slip", () => {
  const { dir, db } = world();
  const left: LeftOut = { amateur: 0, "other sport": 0, slip: 0 };
  const u = unconfirmedFights(db, dir, "2026-12-29", left);
  assert.deepEqual(u.map((x) => [x.boutId, x.recordDate]), [[6, "2023-06-10"], [5, "2024-05-09"]].sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
    "card 3 (nobody else speaks) and card 4 (the other page has a different opponent) stay listed");
  assert.equal(left.slip, 2, "card 1 (a stored article) and card 2 (a page by name, same opponent) confirm their dates");
});

test("round 301: the slip count is optional and the report runs without it", () => {
  const { dir, db } = world();
  assert.equal(unconfirmedFights(db, dir, "2026-12-29").length, 2);
});

test("round 301: the three card dates a second source settles load", () => {
  const d = loadFightCorrections().filter((c) => c.cardDate && c.decided === "owner, 2026-12-29").slice(0, 3); // round 301's, the first three that day
  assert.deepEqual(d.map((c) => [c.from, c.to]), [["2017-03-10", "2017-02-10"], ["2022-01-30", "2022-01-29"], ["2025-04-13", "2025-04-27"]]);
  assert.ok(d.every((c) => /^https:\/\/(en|ru)\.wikipedia\.org\/wiki\//.test(c.source ?? "")));
});

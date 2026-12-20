import test from "node:test";
import assert from "node:assert/strict";
import { proseWeights, sentencesOf, surnameOf, type Candidate } from "../lib/scrape/weighins-prose";

const gb: Candidate = { date: "2026-02-21", red: "Mario Barrios", blue: "Ryan Garcia" };
const ec: Candidate = { date: "2024-06-29", red: "Sunny Edwards", blue: "Adrian Curiel" };
const va: Candidate = { date: "2026-09-13", red: "Da'Mazion Vanhouter", blue: "Raphael Akpejiori" };
const got = (text: string, c: Candidate[], intro = c.map((x) => `${x.red} meets ${x.blue}.`).join(" ") + " ") => proseWeights(intro + text, c).map((p) => [p.fighter, p.lb]);

test("prose weigh-ins: one boxer per clause, 'both', 'respectively'", () => {
  assert.deepEqual(got("Barrios weighed 147 pounds, while Garcia stepped on the scale at 146.5 for the main event.", [gb]), [["Mario Barrios", 147], ["Ryan Garcia", 146.5]]);
  assert.deepEqual(got("In the chief support, flyweights Sunny Edwards and Adrian Curiel both weighed 112 lbs for their 12-round fight.", [ec]), [["Sunny Edwards", 112], ["Adrian Curiel", 112]]);
  assert.deepEqual(got("Damazion Vanhouter (12-0, 9 KOs) of Albany, New York, and Raphael Akpejiori (19-3, 18 KOs) of Nigeria tipped the scales at 231.5 lbs and 246 lbs, respectively.", [{ ...va, red: "Damazion Vanhouter" }]), [["Damazion Vanhouter", 231.5], ["Raphael Akpejiori", 246]]);
  assert.deepEqual(got("Garcia (25-2, 20 KOs) of Victorville, California, came in at 145.5 lbs for the first defense of his WBC title.", [gb]), [["Ryan Garcia", 145.5]]);
});

test("prose weigh-ins: limits, retries, fight night, unknown names and contradictions are not read", () => {
  assert.deepEqual(got("But Bivol was bang on the 175lbs limit for his 175-pound title defence.", [gb]), []);
  assert.deepEqual(got("Garcia came in at 148.2 on his first attempt and made it an hour later.", [gb]), []);
  assert.deepEqual(got("On fight night Garcia weighed 158 pounds.", [gb]), []);
  assert.deepEqual(got("Haney weighed 140 pounds.", [gb]), [], "not a boxer of the card");
  assert.deepEqual(got("Garcia weighed 146 pounds. Garcia weighed 147 pounds.", [gb]), [], "two weights for one boxer on one page: neither");
  const two: Candidate = { date: "2026-02-21", red: "Sean Garcia", blue: "Abraham Morales" };
  assert.deepEqual(got("Garcia weighed 146 pounds.", [gb, two]), [], "a surname two boxers on the card share is nobody");
  assert.deepEqual(got("Barrios and Garcia fought at the 147-pound limit; Garcia is 27.", [gb]), []);
  assert.deepEqual(got("For their first fight in May, Garcia weighed in at 233.5 lbs.", [gb]), [], "another fight");
  assert.deepEqual(got("The 5-foot-10 Garcia weighed in at 233 pounds when he met McBride.", [gb]), [], "another fight");
  assert.deepEqual(got("Garcia must stay within 170 pounds at the same-day weigh-in.", [gb]), [], "a rule, not the scale");
  assert.deepEqual(got("Barrios stepped on the scale at 144.6 pounds, the maximum he was allowed.", [gb]), [], "a rule, not the scale");
  assert.deepEqual(got("In the other derby, Brayan Garcia came in at 169.1lbs.", [gb]), [], "another Garcia");
  assert.deepEqual(got("Garcia weighed 147 pounds.", [gb], "Barrios meets Garcia. "), [], "the first name is nowhere on the page");
});

test("sentences and surnames", () => {
  assert.deepEqual(sentencesOf("Raul Rosas Jr. weighed 136 lbs. Ricky Turcios weighed 136 lbs."), ["Raul Rosas Jr. weighed 136 lbs.", "Ricky Turcios weighed 136 lbs."]);
  assert.equal(surnameOf("Raul Rosas Jr."), "Rosas");
  assert.equal(surnameOf("Jesse 'Bam' Rodriguez"), "Rodriguez");
});

test("a weight in kilograms is not read as pounds, decimals included (round 212: the WBC's \"106.4 kg\" was read as 106 lb)", () => {
  const kh: Candidate = { date: "2026-11-28", red: "Agit Kabayel", blue: "Nelson Hysa" };
  // round 229: kilograms are now converted (106.4 kg = 234.6 lb), never read as the pound figure 106
  assert.deepEqual(got("Agit Kabayel weighed in at 106.4 kg. Nelson Hysa weighed in at 113.2 kg.", [kh]), [["Agit Kabayel", 234.6], ["Nelson Hysa", 249.6]]);
  assert.deepEqual(got("Agit Kabayel weighed in at 106 kilos.", [kh]), [["Agit Kabayel", 233.7]]);
  assert.deepEqual(got("Agit Kabayel weighed in at 235.7. Nelson Hysa weighed in at 249.3.", [kh]), [["Agit Kabayel", 235.7], ["Nelson Hysa", 249.3]], "a bare weight in pounds is still read whole");
});

test("round 213: a limit in another clause, a clause that borrows the verb, and names with accents", () => {
  const gb: Candidate = { date: "2026-09-12", red: "Ryan Garcia", blue: "Conor Benn" };
  assert.deepEqual(got("Despite the worries, Benn came in at 146lbs while Garcia – who took to the scales slightly later than his challenger – was 145.5lbs , both men clearing the 147 limit by a notable amount.", [gb]), [["Conor Benn", 146], ["Ryan Garcia", 145.5]]);
  const cm: Candidate = { date: "2026-10-31", red: "Christian Mbilli", blue: "Canelo Álvarez" };
  assert.deepEqual(got("Alvarez stepped on the scale at 167.6 pounds, while Mbilli , who defends his title in the main event, was 167.8 pounds.", [cm], "Christian Mbilli and Canelo Alvarez both made weight on Friday. "), [["Canelo Álvarez", 167.6], ["Christian Mbilli", 167.8]]);
  // still refused: a rule in the weight's own clause, a verbless sentence, a verbless clause that does not say "was/at <weight>"
  assert.deepEqual(got("Benn must stay within 150 pounds on the morning of the fight.", [gb]), []);
  assert.deepEqual(got("Benn came in at 146lbs, under the 147 limit.", [gb]), [], "the limit is in the weight's own clause");
  assert.deepEqual(got("Garcia was 145.5lbs in his last camp, and Benn is 146 now.", [gb]), []);
  assert.deepEqual(got("Benn came in at 146lbs while Garcia, who has fought at 140 before, is a natural welterweight.", [gb]), [["Conor Benn", 146]]);
});

test("round 213: quarter pounds are read, not cut to the whole number", () => {
  const hi: Candidate = { date: "2026-08-29", red: "Moses Itauma", blue: "Filip Hrgović" };
  assert.deepEqual(got("Meanwhile, Hrgovic came in at just 236 ¼ pounds which was his lightest weight.", [hi]), [["Filip Hrgović", 236.25]]);
  assert.deepEqual(got("Itauma weighed 242¾ lbs.", [hi]), [["Moses Itauma", 242.75]]);
});

test("round 214: pounds and ounces", () => {
  const ce: Candidate = { date: "2025-02-01", red: "Andrew Cain", blue: "Charlie Edwards" };
  assert.deepEqual(got("Andrew Cain and Charlie Edwards tipped the scales at 117lbs 8oz and 117lbs 9oz, respectively, for their matchup.", [ce]), [["Andrew Cain", 117.5], ["Charlie Edwards", 117.5625]]);
  assert.deepEqual(got("At the weigh in today Cain scaled 210lbs 4oz.", [ce]), [["Andrew Cain", 210.25]]);
});

test("round 214: the opponent named after the weight, and a weight from other fights", () => {
  const pr: Candidate = { date: "2025-06-01", red: "Armando Reséndiz", blue: "Caleb Plant" };
  assert.deepEqual(got("WBA interim super middleweight champion Caleb Plant weighed in at 167.2 lbs at Friday’s weigh-in for his fight against Jose Armando Resendiz at the arena.", [pr]), [["Caleb Plant", 167.2]]);
  const rg: Candidate = { date: "2025-05-02", red: "Rolando Romero", blue: "Ryan Garcia" };
  assert.deepEqual(got("Romero, 29, hadn’t weighed in at more than 140¾ pounds for a professional bout before Thursday morning.", [rg]), []);
  assert.deepEqual(got("Garcia has never weighed in at 146.8 pounds before.", [rg]), []);
  assert.deepEqual(got("Garcia and Romero weighed 143 pounds.", [rg]), [], "two names before the weight and no \"both\": not guessed");
});

test("round 214: \"both\" elsewhere in the clause does not stop a weight given to one boxer", () => {
  const dm: Candidate = { date: "2026-08-29", red: "Caroline Dubois", blue: "Amelia Moore" };
  assert.deepEqual(got("At Friday’s official weigh-in, Dubois tipped the scales at 134.8 lbs, while Moore registered 134.4 lbs, confirming both are ready.", [dm]), [["Caroline Dubois", 134.8], ["Amelia Moore", 134.4]]);
});

test("round 214: the second of a pair of weights is not given to the one boxer the reader recognised", () => {
  const ow: Candidate = { date: "2019-01-20", red: "Nordine Oubaali", blue: "Rau'shee Warren" };
  assert.deepEqual(got("Both warriors were in excellent shape at the weighing with  Oubaali at 118 and 116.5 pounds for Warren.", [ow], "Nordine Oubaali meets Rau'shee Warren. "), []);
});

test("round 214: a page's script data is not a sentence", () => {
  const nn: Candidate = { date: "2026-02-28", red: "Emanuel Navarrete", blue: "Eduardo Núñez" };
  assert.deepEqual(got(String.raw`Fellow Mexican champion Nunez weighed \",\"nodeType\":\"text\"},{\"data\":{},\"value\":\"129.8 pounds\"}`, [nn]), []);
});

test("round 217: Bad Left Hook's way of writing weights", () => {
  const ls: Candidate = { date: "2014-12-12", red: "Erislandy Lara", blue: "Ishe Smith" };
  const js: Candidate = { date: "2014-12-12", red: "Badou Jack", blue: "Francisco Sierra" };
  const lr: Candidate = { date: "2014-12-06", red: "David Lemieux", blue: "Gabriel Rosado" };
  const tb: Candidate = { date: "2014-12-13", red: "Keith Thurman", blue: "Leonard Bundu" };
  const pm: Candidate = { date: "2014-12-12", red: "Christopher Pearson", blue: "Steven Martinez" };
  // "at the division limit" is where his weight sat, not a rule; the second boxer after ", with"
  assert.deepEqual(got("Lara (19-2-2, 12 KO) weighed in at 154 pounds, right at the division limit, with former IBF titleholder Smith (26-6, 12 KO) weighing in just under that, at 153½ pounds.", [ls]), [["Erislandy Lara", 154], ["Ishe Smith", 153.5]]);
  // a bare "at 172½" in a clause that borrows the sentence's verb
  assert.deepEqual(got("Jack weighed in at 169½ pounds, with Sierra at 172½.", [js]), [["Badou Jack", 169.5], ["Francisco Sierra", 172.5]]);
  // "made the middleweight limit" is a weigh-in; "X at A and Y at B"
  assert.deepEqual(got("Main event fighters David Lemieux and Gabriel Rosado both made the middleweight limit, with Lemieux at 160 and Rosado at 159.8.", [lr]), [["David Lemieux", 160], ["Gabriel Rosado", 159.8]]);
  assert.deepEqual(got("Both were in good shape, with Thurman weighing in at 146 pounds, and Bundu at 146½.", [tb]), [["Keith Thurman", 146], ["Leonard Bundu", 146.5]]);
  // a short first name on the page ("Chris Pearson") is the database's Christopher
  assert.deepEqual(got("Pearson weighed in at 155.3 pounds.", [pm], "Chris Pearson (13-0, 10 KO) will face Steve Martinez (15-1, 12 KO). "), [["Christopher Pearson", 155.3], ]);
  // still not read: a limit that is the rule, a bare "at" with no verb anywhere, and an "at" that is not a weight
  assert.deepEqual(got("Lara must weigh 154 pounds, with Smith at 153.", [ls]), []);
  assert.deepEqual(got("Lara is fighting at 154, with Smith at 153.", [ls]), []);
  assert.deepEqual(got("Jack weighed in at 169½ pounds, with Sierra at 10 pm.", [js]), [["Badou Jack", 169.5]]);
});

test("round 217: fractions written as entities are read", async () => {
  const { htmlToText, decodeFractions } = await import("../lib/research/text");
  assert.equal(htmlToText("<p>Smith at 153&frac12; pounds, Jones at 160&amp;frac14;, Brown at 147&frac34;.</p>"), "Smith at 153½ pounds, Jones at 160¼, Brown at 147¾.");
  assert.equal(decodeFractions("Jack weighed in at 169&frac12; pounds"), "Jack weighed in at 169½ pounds", "and in page text the cache kept from before");
});

test("round 218: \", with\" splits only before a name; fractions written with a slash", () => {
  const eb: Candidate = { date: "2025-04-26", red: "Chris Eubank Jr.", blue: "Conor Benn" };
  const ub: Candidate = { date: "2018-11-10", red: "Oleksandr Usyk", blue: "Tony Bellew" };
  const jp: Candidate = { date: "2022-09-24", red: "Joe Joyce", blue: "Joseph Parker" };
  const im: Candidate = { date: "2018-05-25", red: "Naoya Inoue", blue: "Jamie McDonnell" };
  // lost in round 217's re-read: the clause after ", with" has no name of its own
  assert.deepEqual(got("As for Benn, he made weight easily, with him coming in at 156.4 pounds.", [eb]), [["Conor Benn", 156.4]]);
  assert.deepEqual(got("Next up was Usyk, with the champion weighing 14st 2lbs 4oz (198lbs 4oz).", [ub]), [["Oleksandr Usyk", 198.25]]);
  assert.deepEqual(got("This Friday, the official weighing of this evening took place, with Usyk tipping 198.4 pounds, while Bellew weighed 199.5 pounds.", [ub]), [["Oleksandr Usyk", 198.4], ["Tony Bellew", 199.5]]);
  // "255 1/4 lbs" is 255¼, not 255; "271 1.4 lbs" (a typing slip) is not read
  assert.deepEqual(got("Joe Joyce came in at 271 1.4 lbs and Joseph Parker at 255 1/4 lbs at Friday’s weigh-in.", [jp]), [["Joseph Parker", 255.25]]);
  assert.deepEqual(got("McDonnell, who will be defending his WBA secondary belt, weighed 117 1/2lbs, while Inoue came in bang on the divisional limit at 118lbs.", [im]), [["Jamie McDonnell", 117.5], ["Naoya Inoue", 118]]);
});

test("round 219: a weight in brackets straight after a name is that boxer's", () => {
  const lt: Candidate = { date: "2015-03-07", red: "David Lemieux", blue: "Glen Tapia" };
  assert.deepEqual(got("Elsewhere, David Lemieux came in at 160lbs for his chief-support clash with Glen Tapia (159 1/2lbs).", [lt]), [["Glen Tapia", 159.5], ["David Lemieux", 160]]);
  // a bracket not straight after the name, or a record in the bracket: not read as his
  assert.deepEqual(got("David Lemieux came in at 160lbs against Glen Tapia, who was announced (at 159 1/2lbs).", [lt]), []);
  assert.deepEqual(got("David Lemieux (34-2, 32 KOs) came in at 160lbs for Glen Tapia.", [lt]), [["David Lemieux", 160]]);
});

test("round 220: \", with the 26-year-old Paul at 189½\" and \", with a limit of 149\" split", () => {
  const mp: Candidate = { date: "2021-06-06", red: "Floyd Mayweather", blue: "Logan Paul" };
  const tj: Candidate = { date: "2020-11-28", red: "Mike Tyson", blue: "Roy Jones Jr" };
  const ab: Candidate = { date: "2014-12-13", red: "Ayi Bruce", blue: "John Smith" };
  assert.deepEqual(got("Mayweather, 44, came in at 155 lbs even, with the 26-year-old Paul at a fairly predictable 189½, with his upper limit announced at 190.", [mp]), [["Floyd Mayweather", 155]], "Paul's \"at a fairly predictable 189½\" is not a bare weight after his name: not read");
  assert.deepEqual(got("The 54-year-old Tyson weighed in at 220.4, with the 51-year-old Jones at 210 even.", [tj]), [["Mike Tyson", 220.4], ["Roy Jones Jr", 210]]);
  assert.deepEqual(got("Ayi Bruce (23-11, 15 KO) weighed in at 148.4, with a limit of 149 for the bout.", [ab]), [["Ayi Bruce", 148.4]]);
});

test("round 220: weights from another fight, and a sentence split by an entity's semicolon", async () => {
  const { htmlToText } = await import("../lib/research/text");
  const ws: Candidate = { date: "2015-01-17", red: "Deontay Wilder", blue: "Bermane Stiverne" };
  const wb: Candidate = { date: "2018-03-24", red: "Dillian Whyte", blue: "Lucas Browne" };
  const pb: Candidate = { date: "2025-02-22", red: "Joseph Parker", blue: "Martin Bakole" };
  assert.deepEqual(got("The weight is about average for Stiverne in recent fights, but is the lowest for Wilder since 2012, when he weighed 217 against Owen Beck.", [ws]), []);
  assert.deepEqual(got("The only time Whyte, 22-1 (16), has been heavier, in fact, was when he hit the scales at a weight of 260lbs ahead of a routine tune-up against Malcom Tann in America last August.", [wb]), []);
  const text = htmlToText("<p>Parker, who was originally slated to challenge Daniel Dubois before a last-minute illness on &amp;ldquo;Dynamite's&amp;rdquo; part led Martin Bakole to tag in, hit the scales at a career-high 267 pounds.</p>");
  assert.match(text, /“Dynamite's”/);
  // two boxers named before the weight: given to neither (it was given to Bakole)
  assert.deepEqual(got(text, [pb]), []);
});

test("round 220: each boxer named with his own verb and weight in one clause; a weight's note about other fights does not drop it", () => {
  const pb: Candidate = { date: "2019-01-19", red: "Manny Pacquiao", blue: "Adrien Broner" };
  const zf: Candidate = { date: "2019-11-09", red: "Zhilei Zhang", blue: "Jerry Forrest" };
  assert.deepEqual(got("Pacquiao (60-7-2, 39 KO) weighed in at 146 pounds for the welterweight main event, where he'll defend the WBA “world” title against Broner (33-3-1, 24 KO), who weighed in at 146.5.", [pb]), [["Manny Pacquiao", 146], ["Adrien Broner", 146.5]]);
  assert.deepEqual(got("Zhang weighed in at 256.2, which is his lightest weight since 2017, and Forrest at 236, which is his heaviest weight since 2012.", [zf]), [["Zhilei Zhang", 256.2], ["Jerry Forrest", 236]]);
});

test("round 221: \"who weighed in at the limit of 154 pounds\" is a weight, \"must come in at the limit of 154\" a rule", () => {
  const lc: Candidate = { date: "2019-01-26", red: "Erislandy Lara", blue: "Brian Castaño" };
  assert.deepEqual(got("Erislandy Lara (25-3-2, 14 KO) weighed in at 153½ pounds for his challenge against WBA “world” junior middleweight titleholder Brian Castano (15-0, 11 KO), who weighed in at the limit of 154 pounds.", [lc]), [["Erislandy Lara", 153.5], ["Brian Castaño", 154]]);
  assert.deepEqual(got("Castano must come in at the limit of 154 pounds, and Lara weighed in at 153½ pounds.", [lc]), [["Erislandy Lara", 153.5]]);
});

test("round 224: a double-barrelled name, a combined weight and a headline are not weigh-ins", () => {
  const ls: Candidate = { date: "2024-04-20", red: "Liam Smith", blue: "Josh Kelly" };
  const bs: Candidate = { date: "2024-04-20", red: "Chris Billam-Smith", blue: "Mateusz Masternak" };
  assert.deepEqual(got("Chris Billam-Smith weighed in at 199.4 pounds for his defence.", [ls, bs]).filter(([f]) => f === "Liam Smith"), [], "Smith in Billam-Smith is not Liam Smith");
  assert.deepEqual(got("Billam-Smith weighed in at 199.4 pounds for his defence.", [bs]), [["Chris Billam-Smith", 199.4]], "his own double-barrelled name still reads");
  const rq: Candidate = { date: "2025-10-25", red: "Royston Barney Smith", blue: "Danny Quartermaine" };
  assert.deepEqual(got("Royston Barney-Smith came in at 129.9 pounds for his bout.", [rq]), [["Royston Barney Smith", 129.9]], "a hyphen joining his own names still reads");
  const ib: Candidate = { date: "2025-09-14", red: "Naoya Inoue", blue: "Murodjon Akhmadaliev" };
  assert.deepEqual(got("Inoue and Akhmadaliev weighed in at a COMBINED 244 pounds on Saturday.", [ib]), []);
  const wk: Candidate = { date: "2016-11-19", red: "Andre Ward", blue: "Sergey Kovalev" };
  assert.deepEqual(got("Andre Ward Weighs 199 Pounds Ahead Of Cruiserweight Talk", [wk]), []);
  assert.deepEqual(got("Ward weighed 174.5 pounds and Kovalev came in at 175.", [wk]), [["Andre Ward", 174.5], ["Sergey Kovalev", 175]], "an ordinary sentence still reads");
});

test("round 226: hyphenated and other verb forms, and weigh-in result lists without a verb", () => {
  const rp: Candidate = { date: "2020-08-30", red: "Jose Ramirez", blue: "Viktor Postol" };
  assert.deepEqual(got("Viktor Postol was up first and officially weighed-in at 139.7lbs and Jose Ramirez would follow.", [rp]), [["Viktor Postol", 139.7]]);
  const sb: Candidate = { date: "2017-05-27", red: "Errol Spence Jr.", blue: "Kell Brook" };
  assert.deepEqual(got("Brook stepped onto the scales and tipped them at 146.7, inside the welterweight limit.", [sb]), [["Kell Brook", 146.7]]);
  const fj: Candidate = { date: "2018-08-18", red: "Carl Frampton", blue: "Luke Jackson" };
  assert.deepEqual(got("Luke Jackson, coming in at 124 3/4lbs, looked ready.", [fj]), [["Luke Jackson", 124.75]]);
  const cf: Candidate = { date: "2025-02-01", red: "Isaac Cruz", blue: "Angel Fierro" };
  assert.deepEqual(got("Official weigh-in results: Isaac Cruz (27-2-1, 18 KOs), Mexico City, 139.6 pounds vs. Angel Fierro (23-2-2, 18 KOs), Tijuana, 139 pounds, 10 rounds, junior welterweights.", [cf]), [["Isaac Cruz", 139.6], ["Angel Fierro", 139]]);
  const km: Candidate = { date: "2018-09-08", red: "Adam Kownacki", blue: "Charles Martin" };
  assert.deepEqual(got("Weights from the weigh-in: Adam Kownacki – 263 ¼ pounds Charles Martin – 246 pounds", [km]), [["Adam Kownacki", 263.25], ["Charles Martin", 246]]);
  const lg: Candidate = { date: "2026-04-10", red: "Alexandre Gaumont", blue: "Luka Lozo" };
  assert.deepEqual(got("Weigh-in results: Alexandre Gaumont (159.7 lbs) vs. Luka Lozo (159.2)", [lg]), [["Alexandre Gaumont", 159.7], ["Luka Lozo", 159.2]]);
  const mi: Candidate = { date: "2026-01-31", red: "Jarrell Miller", blue: "Kingsley Ibeh" };
  assert.deepEqual(got("Weigh-in: Jarrell Miller 317.6 lbs (144.1 kg) vs. Kingsley Ibeh 250.2 lbs", [mi]), [["Jarrell Miller", 317.6], ["Kingsley Ibeh", 250.2]]);
  // not read: no weigh-in on the page, a record in brackets, a surname alone, a weight before the name
  assert.deepEqual(got("Preview: Jarrell Miller 317.6 lbs is a big man.", [mi]), [], "a page with no weigh-in");
  assert.deepEqual(got("Weigh-in on Friday. Angel Fierro (23-2-2, 18 KOs) faces Isaac Cruz.", [cf]), [], "a record is not a weight");
  assert.deepEqual(got("Weigh-in on Friday; the 310-lb Charles Martin and Kownacki (250) meet.", [km]), [], "a weight before the name, and a surname alone");
  const gc: Candidate = { date: "2022-05-21", red: "Yoelvis Gomez", blue: "Jorge Cota" };
  assert.deepEqual(got("Yoelvis Gomez (5-0, 5 KO) and Jorge Cota (30-5, 27 KO) both weighed in at 156½ for their 157 lb contract weight bout, set for 10 rounds, and the 10-round featherweight opener between Luis Nunez (16-0, 12 KO) and Jonathan Fierro (13-0, 12 KO) is also good to go, with the fighters coming in at 126 and 125½, respectively.", [gc]), [], "\"respectively\" pairs two weights side by side, not one from each half");
  const jh: Candidate = { date: "2025-04-05", red: "Joe Joyce", blue: "Filip Hrgovic" };
  assert.deepEqual(got("Weigh-in Details Joe Joyce vs. Filip Hrgovic – 275lbs (124.74kg) vs. 250lbs (113.40kg)", [jh]), [], "a name after \"vs.\" does not own the weight that follows");
  const cw: Candidate = { date: "2025-05-10", red: "Anthony Cacace", blue: "Leigh Wood" };
  assert.deepEqual(got("All Weights: Anthony Cacace 129 lbs 8 oz / 58.8 kg vs. Leigh Wood 129 lbs 8 oz / 58.8 kg", [cw]), [["Anthony Cacace", 129.5], ["Leigh Wood", 129.5]]);
  const rc: Candidate = { date: "2016-11-05", red: "Robson Conceição", blue: "Clay Burns" };
  const q = proseWeights("Weigh-in results: Robson Conceição (129½) vs Clay Burns (129)", [rc]).map((p) => p.quote);
  assert.ok(q.every((x) => x.includes("Conceição")), "the quote keeps the page's own letters");
});

test("round 227: a second boxer after a comma, possessives, more verbs, and results pairs with no unit", () => {
  const on = (red: string, blue: string, date: string, s: string) => got(`${red} meets ${blue}. ${s}`, [{ date, red, blue }]);
  assert.deepEqual(on("Sergey Kovalev", "Isaac Chilemba", "2016-07-11", "Kovalev scaled 174.6lbs, Chilemba was 174.8lbs."), [["Sergey Kovalev", 174.6], ["Isaac Chilemba", 174.8]]);
  assert.deepEqual(on("Deontay Wilder", "Jason Gavern", "2014-12-15", "At the weigh-in Wilder weighed 224 pounds, Gavern 247 pounds; Linares weighed 137 pounds."), [["Deontay Wilder", 224], ["Jason Gavern", 247]]);
  assert.deepEqual(on("Gervonta Davis", "Gustavo Daniel Lemos", "2018-12-08", "Argentina’s Lemos officially weighed 141.4 pounds Thursday for his fight versus Davis."), [["Gustavo Daniel Lemos", 141.4]]);
  assert.deepEqual(on("Stephen Fulton", "Naoya Inoue", "2023-06-25", "Both fighters passed the official weigh-in. Fulton made 121.9 lbs., while Inoue stopped the scale at 121.7 lbs."), [["Stephen Fulton", 121.9], ["Naoya Inoue", 121.7]]);
  assert.deepEqual(on("Terence Crawford", "Viktor Postol", "2016-07-23", "Crawford weighed in at the limit of 140 pounds, while Postol (28-0, 12 KO) checked in at 139½."), [["Terence Crawford", 140], ["Viktor Postol", 139.5]]);
  assert.deepEqual(on("Canelo Alvarez", "Daniel Jacobs", "2019-05-04", "WEIGH-IN RESULTS Canelo Alvarez 159½ vs Daniel Jacobs 160 Vergil Ortiz Jr 147 vs Mauricio Herrera 146½"), [["Canelo Alvarez", 159.5], ["Daniel Jacobs", 160]]);
  assert.deepEqual(on("Srisaket Sor Rungvisai", "Juan Francisco Estrada", "2019-04-26", "Weigh-in results: Srisaket Sor Rungvisai 114.2, Juan Francisco Estrada 114.6 Friday night’s card is set."), [["Srisaket Sor Rungvisai", 114.2], ["Juan Francisco Estrada", 114.6]]);
  assert.deepEqual(on("Bakhram Murtazaliev", "Tim Tszyu", "2024-10-19", "Weights: Bakhram Murtazaliev 152.8 pounds, Tim Tszyu 153.4. Tszyu is facing a test."), [["Bakhram Murtazaliev", 152.8], ["Tim Tszyu", 153.4]]);
  // not read: the pair is not one bout's two boxers side by side; a weight with no verb and nothing else; a page not about a weigh-in
  assert.deepEqual(on("Canelo Alvarez", "Daniel Jacobs", "2019-05-04", "Weights: Canelo Alvarez 159½ vs Vergil Ortiz Jr 147, Daniel Jacobs 160 vs Mauricio Herrera 146½"), []);
  assert.deepEqual(on("Callum Simpson", "Steed Woodall", "2025-03-01", "At the weigh-in Simpson was a trim and fit 167 pounds."), []);
  assert.deepEqual(got("Canelo Alvarez 159 vs Daniel Jacobs 160 is how the odds read.", [{ date: "2019-05-04", red: "Canelo Alvarez", blue: "Daniel Jacobs" }]), [], "no weigh-in word on the page");
  assert.deepEqual(on("Paddy Donovan", "Lewis Crocker", "2025-07-19", "At the weigh-in Paddy Donovan came in almost a pound lighter than Crocker at 145.7lbs."), [], "two boxers before one weight");
});

test("round 228: a results pair with no separator between the two boxers", () => {
  const pw: Candidate = { date: "2024-12-21", red: "Joseph Parker", blue: "Fabio Wardley" };
  assert.deepEqual(got("Official Weights Joseph Parker – 262.4 Fabio Wardley – 242.7 Wardley weighed a quarter pound less than last time.", [pw]), [["Joseph Parker", 262.4], ["Fabio Wardley", 242.7]]);
  assert.deepEqual(got("Official weights: Joseph Parker – 262.4 Tom Smith – 200 Fabio Wardley – 242.7", [pw]), [], "not side by side");
});

test("round 229: weights given only in kilograms, converted to pounds; pounds win when the page gives both", () => {
  const kh: Candidate = { date: "2026-03-28", red: "Agit Kabayel", blue: "Nelson Hysa" };
  assert.deepEqual(got("Agit Kabayel and Nelson Hysa weigh-in. Agit Kabayel weighed in at 106.4 kg. Nelson Hysa weighed in at 113.2 kg.", [kh]), [["Agit Kabayel", 234.6], ["Nelson Hysa", 249.6]]);
  const tj: Candidate = { date: "2025-11-01", red: "Keith Thurman", blue: "Brock Jarvis" };
  assert.deepEqual(got("Fight Card Lineup (with Weights) Keith Thurman (69.76kg) vs. Brock Jarvis (69.74kg)", [tj]), [["Keith Thurman", 153.8], ["Brock Jarvis", 153.8]]);
  assert.deepEqual(got("Agit Kabayel and Nelson Hysa weigh-in. Agit Kabayel weighed in at 234.5 lbs (106.4 kg).", [kh]), [["Agit Kabayel", 234.5]], "pounds first");
  assert.deepEqual(got("Agit Kabayel and Nelson Hysa weigh-in. Agit Kabayel weighed in at 108 kg on fight night.", [kh]), [], "not the official weigh-in");
  assert.deepEqual(got("Agit Kabayel and Nelson Hysa weights. Kabayel trained at 110 kg in camp.", [kh]), [], "no weigh-in verb");
});

test("round 229: an earlier fight named by its year, and a rough weight, are not the official weigh-in", () => {
  const fp: Candidate = { date: "2018-08-18", red: "Tyson Fury", blue: "Francesco Pianeta" };
  assert.deepEqual(got("Tyson Fury and Francesco Pianeta weigh-in. That was the heaviest weight of Fury's pro career, edging out his 2014 fight where he weighed 274 pounds.", [fp]), []);
  const wo: Candidate = { date: "2019-11-23", red: "Deontay Wilder", blue: "Luis Ortiz" };
  assert.deepEqual(got("Deontay Wilder and Luis Ortiz weigh-in. Current champ Wilder, weighing in at about 215 pounds, is committed.", [wo]), []);
  assert.deepEqual(got("Deontay Wilder and Luis Ortiz weigh-in. Wilder weighed 219.5 pounds, while Ortiz was 236 pounds.", [wo]), [["Deontay Wilder", 219.5], ["Luis Ortiz", 236]]);
});

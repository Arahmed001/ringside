import test from "node:test";
import assert from "node:assert/strict";
import { namesAnotherOpponent, proseWeights, sentencesOf } from "../lib/scrape/weighins-prose";

// round 233: the misreads behind the conflicts Boxing News 24 and Boxing Insider brought in

const read = (lines: string[], red: string, blue: string, date = "2020-01-01") =>
  proseWeights([`${red} and ${blue} weighed in on Friday.`, ...lines].join("\n"), [{ date, red, blue }]).map((p) => [p.fighter, p.lb]);

test("round 233: a weight from another fight, a rule, a claim or a guess is not read", () => {
  assert.deepEqual(read(["Hrgovic weighed 247 lbs for his fight against Dubois, and he gassed out after five rounds."], "Joe Joyce", "Filip Hrgovic"), []);
  assert.deepEqual(read(["To show you how out of shape Fury is, just last year, he weighed 224 lbs for his fight against Alexander Povetkin."], "Hughie Fury", "Mariusz Wach"), []);
  assert.deepEqual(read(["We don't know how well Ruiz Jr will perform because he started at 310 lbs, not the 283 he weighed for the Joshua rematch."], "Andy Ruiz", "Chris Arreola"), []);
  assert.deepEqual(read(["As this writer mentioned already, Canelo and Jacobs can't weigh over 170 lbs tomorrow morning."], "Saul Alvarez", "Daniel Jacobs"), []);
  assert.deepEqual(read(["Eddie Hearn agreed to pay if Jacobs came in over the 170 lb. secondary weigh-in."], "Saul Alvarez", "Daniel Jacobs"), []);
  assert.deepEqual(read(["Tyson Fury claims he's weighing 19 stone [266 lbs] for Saturday's fight against Oleksandr Usyk."], "Tyson Fury", "Oleksandr Usyk"), []);
  assert.deepEqual(read(["The first time around, Eubank came in at 169.4lbs but ended up in hospital."], "Conor Benn", "Chris Eubank"), []);
  assert.deepEqual(read(["For that fight, Joshua weighed 247 lbs, and gassed out after just 3 rounds."], "Andy Ruiz", "Anthony Joshua"), []);
  assert.deepEqual(read(["It's possible that he could soon be weighing 260 lbs. for his fights, Joshua said."], "Anthony Joshua", "Kubrat Pulev"), []);
  assert.deepEqual(read(["Over the past few years, Tyson Fury has tipped the scales north of 270 pounds."], "Tyson Fury", "Dillian Whyte"), []);
  assert.deepEqual(read(["Mayweather is on pace to make weight at 147 pounds, the team said."], "Floyd Mayweather", "Robert Guerrero"), []);
});

test("round 233: a fight against a named opponent of this bout, or a title before the name, still counts", () => {
  assert.deepEqual(read(["Kambosos came in at 135.36 lbs for his undisputed 135-lb championship fight against WBC champion Devin Haney."], "George Kambosos", "Devin Haney"), [["George Kambosos", 135.36]]);
  assert.deepEqual(read(["David Haye came in at a very trim 210.5 pounds for his Saturday fight with Audley Harrison."], "David Haye", "Audley Harrison"), [["David Haye", 210.5]]);
  assert.equal(namesAnotherOpponent("Price weighed 257 pounds for his 12 round fight against a highly motivated Dave Allen", { date: "", red: "David Price", blue: "Dave Allen" }), false);
  assert.equal(namesAnotherOpponent("Hrgovic weighed 247 lbs for his fight against Dubois", { date: "", red: "Joe Joyce", blue: "Filip Hrgovic" }), true);
});

test("round 233: a name before \"'s opponent\" is not the one weighed; the opponent named after it is", () => {
  assert.deepEqual(read(["Miller's opponent 32-year-old Dinu came in at a much more reasonable 237 1/2 lbs."], "Jarrell Miller", "Bogdan Dinu"), [["Bogdan Dinu", 237.5]]);
  assert.deepEqual(read(["Miller's opponent former heavyweight world title challenger Johann Duhaupas weighed in at 244.2 lbs."], "Jarrell Miller", "Johann Duhaupas"), [["Johann Duhaupas", 244.2]]);
});

test("round 233: a sentence ends after a result in capitals and after a fraction", () => {
  assert.deepEqual(sentencesOf("Rios won via seventh round TKO. Rios is favored to repeat."), ["Rios won via seventh round TKO.", "Rios is favored to repeat."]);
  assert.deepEqual(sentencesOf("Brant weighed in at 161¼, with Kopylenko at 159½. There will be another fight."), ["Brant weighed in at 161¼, with Kopylenko at 159½.", "There will be another fight."]);
  assert.deepEqual(read(["Brandon Rios and Mike Alvarado both came in at 140 pounds for their rematch, which Rios won via seventh round TKO. Alvarado lost the slugfest the first time around."], "Brandon Rios", "Mike Alvarado"), [["Brandon Rios", 140], ["Mike Alvarado", 140]]);
});

test("round 233: a first try on the scale is not the official weight, and a page titled \"on pace to make weight\" is not a weigh-in", async () => {
  assert.deepEqual(read(["When he first stepped on to the scales Algieri, who has come up from light-welter, weighed 144.4lbs."], "Manny Pacquiao", "Chris Algieri"), []);
  const { notOfficial } = await import("../lib/scrape/weighins");
  assert.equal(notOfficial("Mayweather and Guerrero on pace to make weight"), true);
});

test("round 233: Seconds Out is read, and its copy of a Queensberry report is not a second source", async () => {
  const { SITES } = await import("../lib/scrape/sites");
  const { checkFacts, publisherOf } = await import("../lib/research/check");
  assert.equal(SITES.secondsout.name, "Seconds Out");
  assert.ok(!("skysports" in SITES), "Sky Sports has only a two-day news sitemap");
  assert.equal(publisherOf("secondsout.com"), "queensberry.co.uk");
  const text = "Alpha Smith weighed 146.8 pounds.";
  const pages: Record<string, string> = { "https://queensberry.co.uk/w": text, "https://www.secondsout.com/w": text, "https://espn.com/w": "Alpha Smith weighed 140 pounds." };
  const getPage = async (url: string) => (url in pages ? { ok: true as const, url, text: pages[url], fromCache: false, status: 200 } : { ok: false as const, url, reason: "http" as const, detail: "404" });
  const ev = { name: "Alpha vs Bravo", date: "2026-01-10", fighters: ["Alpha Smith", "Bravo Jones"] };
  const claim = (url: string, lb: number) => ({ kind: "weigh_in" as const, event: ev, fighter: "Alpha Smith", values: { officialLb: lb }, basis: "reported" as const, source: new URL(url).host, sourceUrl: url, quote: pages[url], accessedAt: "2026-12-21" });
  const two = await checkFacts([claim("https://queensberry.co.uk/w", 146.8), claim("https://www.secondsout.com/w", 146.8)], { getPage });
  assert.deepEqual(two.map((c) => c.fields?.officialLb), ["single_source", "single_source"]);
  const three = await checkFacts([claim("https://queensberry.co.uk/w", 146.8), claim("https://www.secondsout.com/w", 146.8), claim("https://espn.com/w", 140)], { getPage });
  assert.deepEqual(three.map((c) => c.fields?.officialLb), ["conflict", "conflict", "conflict"], "one publisher against one other: no majority");
});

test("round 233: a bound is not a weight", () => {
  assert.deepEqual(read(["By the middle of the week, it was evident that Lara couldn't achieve the required weight, weighing in above 129lbs."], "Mauricio Lara", "Leigh Wood"), []);
  assert.deepEqual(read(["Chisora weighed in just over 260 pounds."], "Derek Chisora", "Otto Wallin"), []);
});

test("round 233: names on one line and \"283lbs 7oz vs 237lbs 8oz\" under them give each boxer his own weight (Seconds Out)", async () => {
  const { parseWeighLines } = await import("../lib/scrape/weighins");
  const page = "All the weights from the weigh-in\nHeavyweight\nAndy Ruiz Jr vs Anthony Joshua\n283lbs 7oz vs 237lbs 8oz\nWorld Boxing Association\nHeavyweight\nMahammadrasul Majidov vs Tom Little\n231lbs vs 251lbs";
  assert.deepEqual(parseWeighLines(page).map((l) => [l.a.name, l.a.lb, l.b.name, l.b.lb]), [["Andy Ruiz Jr", 283.4375, "Anthony Joshua", 237.5], ["Mahammadrasul Majidov", 231, "Tom Little", 251]]);
  assert.deepEqual(proseWeights(page, [{ date: "2019-12-07", red: "Andy Ruiz Jr.", blue: "Anthony Joshua" }, { date: "2019-12-07", red: "Mahammadrasul Majidov", blue: "Tom Little" }]), [], "prose leaves the paired line to the list reader");
});

test("round 233: a limit missed, a win over someone else, a first contest months ago and a preview are not this weigh-in", async () => {
  assert.deepEqual(read(["Tapales lost his title on the scale after failing to make the 118lb for his title defence."], "Marlon Tapales", "Shohei Omari"), []);
  assert.deepEqual(read(["Then he came in at 262 pounds for his April win over Dimitrenko."], "Andy Ruiz", "Anthony Joshua"), []);
  assert.deepEqual(read(["During their first contest, which took place seven months ago, saw Parker weigh in at 241 pounds."], "Joseph Parker", "Derek Chisora"), []);
});

test("round 233: another fight or a missed weight mentioned beside this fight's weight leaves it read", () => {
  assert.deepEqual(read(["The 33-year-old Mathews, fresh off a disappointing loss to Terry Flanagan last March, weighed in at 135 ½ pounds."], "Derry Mathews", "Luke Campbell"), [["Derry Mathews", 135.5]]);
  assert.deepEqual(read(["Chris Arreola came in at a reasonably trim 246.8 pounds, well below the 262 he weighed for his March win over Curtis Harper."], "Chris Arreola", "Fred Kassi"), [["Chris Arreola", 246.8]]);
  assert.deepEqual(read(["Edgar Berlanga failed to make weight today, coming in at 169 1/2 pounds at the weigh-in."], "Edgar Berlanga", "Jonathan Gonzalez"), [["Edgar Berlanga", 169.5]]);
  assert.deepEqual(read(["Usyk weighed in at 221 1/2lbs for his rematch with Anthony Joshua, heavier than when he outpointed the Englishman 11 months ago."], "Oleksandr Usyk", "Anthony Joshua"), [["Oleksandr Usyk", 221.5]]);
});

import test from "node:test";
import assert from "node:assert/strict";
import { prosePurses } from "../lib/scrape/purses";
import { PURSE_URL } from "../lib/scrape/sites";

const cs = { date: "2025-09-13", red: "Canelo Alvarez", blue: "Terence Crawford" };
const got = (t: string, intro = "Canelo Alvarez meets Terence Crawford. ") => prosePurses(intro + t, [cs]).map((p) => [p.fighter, p.key, p.usd]);

test("prose purses: one boxer per clause, guarantees, 'both'; nothing hedged", () => {
  assert.deepEqual(got("Alvarez will earn a guaranteed $50 million, while Crawford is set to make $10 million."), [["Canelo Alvarez", "guaranteedUsd", 50_000_000], ["Terence Crawford", "totalUsd", 10_000_000]]);
  assert.deepEqual(got("Alvarez and Crawford were both guaranteed $5 million by the commission."), [["Canelo Alvarez", "guaranteedUsd", 5_000_000], ["Terence Crawford", "guaranteedUsd", 5_000_000]]);
  assert.deepEqual(got("Crawford's purse was $1,250,000 according to the commission."), [["Terence Crawford", "totalUsd", 1_250_000]]);
  assert.deepEqual(got("Alvarez could earn up to $100 million."), []);
  assert.deepEqual(got("Alvarez reportedly earned $80 million."), []);
  assert.deepEqual(got("Crawford earned more than $10 million."), []);
  assert.deepEqual(got("Alvarez will earn £20 million."), [], "dollars only");
  assert.deepEqual(got("Alvarez earned $50 million. Alvarez earned $45 million."), [], "two figures for one boxer: neither");
  assert.deepEqual(got("Usyk earned $40 million."), [], "not a boxer of the card");
  assert.deepEqual(got("Saul Alvarez earned $50 million.", "Crawford fights an Alvarez. "), [], "another Alvarez: the first name is not on the page");
  assert.deepEqual(got("Their fight is in Riyadh because Alvarez's approximate $10 million purse is paid there."), []);
  assert.deepEqual(got("Alvarez paid a sanctioning fee in excess of $80,000 to the IBF."), []);
  assert.deepEqual(got("Alvarez's purses for his last 2 fights: $72M"), []);
  assert.deepEqual(got("Alvarez named the second-highest paid athlete after earning $137M in 2025"), []);
  assert.deepEqual(got("His two cash offers for Crawford to fight, for $5 million, were laughed at; Alvarez made nothing."), []);
});

test("purse addresses, not purse bids", () => {
  assert.ok(PURSE_URL.test("/canelo-crawford-purses-revealed/"));
  assert.ok(!PURSE_URL.test("/wbo-orders-purse-bid-for-stevenson-muratalla/"));
});

test("round 215: more ways of saying a purse, accents, and script data", () => {
  const ka = { date: "2014-04-19", red: "Amir Khan", blue: "Devon Alexander" };
  const k = (t: string) => prosePurses("Amir Khan meets Devon Alexander. " + t, [ka]).map((p) => [p.fighter, p.key, p.usd]);
  assert.deepEqual(k("Over at the MGM Grand Garden Arena, Amir Khan is set to pick up $950,000 while his rival, Devon Alexander , will bank $600,000."), [["Amir Khan", "totalUsd", 950000], ["Devon Alexander", "totalUsd", 600000]]);
  assert.deepEqual(k("Khan will walk out with a fairly low $500,000 paycheck."), [["Amir Khan", "totalUsd", 500000]]);
  assert.deepEqual(k("Khan will be collecting $1.5 million in the fight, according to the promoter."), [["Amir Khan", "totalUsd", 1500000]]);
  const accented = { date: "2025-09-13", red: "Canelo Álvarez", blue: "Terence Crawford" };
  assert.deepEqual(prosePurses("Canelo Alvarez meets Terence Crawford. Alvarez will earn a guaranteed $100 million.", [accented]).map((p) => [p.fighter, p.usd]), [["Canelo Álvarez", 100000000]]);
  assert.deepEqual(got(String.raw`Crawford will earn \",\"nodeType\":\"text\",\"value\":\"$50 million\"}`), []);
  assert.deepEqual(got("Crawford can bank on a rematch clause worth $50 million if he wins."), [], "still hedged");
});

test("round 215: \"over\" hedges an amount, not a place", () => {
  assert.deepEqual(got("Crawford will earn over $50 million."), []);
});

test("round 220: another fight's purse, and \"under $1 million\", are not read (Bad Left Hook's purse posts)", () => {
  const mc = { date: "2012-05-05", red: "Floyd Mayweather", blue: "Miguel Cotto" };
  const am = { date: "2012-05-05", red: "Canelo Alvarez", blue: "Shane Mosley" };
  const mo = { date: "2011-09-17", red: "Floyd Mayweather", blue: "Victor Ortiz" };
  const read = (t: string, c: typeof mc) => prosePurses(`${c.red} meets ${c.blue}. ` + t, [c]).map((p) => [p.fighter, p.usd]);
  assert.deepEqual(read("Cotto made a $4 million purse when he fought Pacquiao in November 2009, and had a 35% share of the PPV pot.", mc), []);
  assert.deepEqual(read("In March, in a fight that wasn’t even on this level, let alone a Mayweather or Pacquiao fight, Cotto made a $1 million guarantee against Ricardo Mayorga.", mo), []);
  assert.deepEqual(read("Mosley (46-7-1, 39 KO) is taking a pretty substantial cut in pay with this one, as he’ll be earning under $1 million for the first time in a long time.", am), []);
  // this fight's purse still reads, "never" in it or not
  assert.deepEqual(read("Floyd Mayweather and Miguel Cotto will both make $5,000,000, a matchup against a crafty old vet who's never been stopped.", mc), [["Floyd Mayweather", 5000000], ["Miguel Cotto", 5000000]]);
  assert.deepEqual(read("Floyd Mayweather’s purse for tomorrow night’s fight will be $32 million.", mc), [["Floyd Mayweather", 32000000]]);
});

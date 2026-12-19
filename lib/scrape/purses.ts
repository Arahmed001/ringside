import { nameKey } from "../research/check";
import { numbersIn } from "../research/text";
import { firstOnPage, fold, otherFirstName, sentencesOf, surnameOf, type Candidate } from "./weighins-prose";

/**
 * Purses as boxing news reports them around a fight: "Canelo will earn a guaranteed $50 million, while Scull is set to make $1.5 million",
 * "According to the commission, Fury and Wilder had base purses of $5 million". Strict like the prose weigh-ins:
 *
 * - only the two boxers of a bout in the database near the page's date, both named on the page; a surname two boxers share is nobody;
 * - US dollars only ("$"), one amount in the clause, the boxer named before it; "both ... $X" gives both;
 * - the boxer's first name is on the page too, so "Canelo Alvarez" is not read as another Alvarez of the week;
 * - nothing hedged or hypothetical: could, would, reportedly, rumoured, estimated, projected, up to, potential, bid, offer, if, career, total earnings;
 * - nothing that is not one purse: fees, sums over several fights ("fights", "last two"), yearly or list earnings ("in 2025", "highest-paid"), combined or split figures;
 * - "guaranteed" or "base purse" makes it the guarantee, anything else the purse as reported (totalUsd); the quote is the whole sentence.
 */
export interface PurseFound { bout: Candidate; fighter: string; key: "guaranteedUsd" | "totalUsd"; usd: number; quote: string }

const MONEY_WORD = /\b(purse|purses|guarantee|guaranteed|earn|earns|earned|earning|paid|payday|make|makes|made|receive|receives|received|take home|takes home|pocket|pocketed|collect|collected|collecting|collects|pick up|picks up|picking up|bank|banks|banked|banking|paycheck|pay check|walks? (?:out|away) with)\b/i;
const HEDGE = /\b(could|would|might|may|reportedly|rumou?red|rumou?rs?|estimated|estimate|projected|expected to|up to|potential|potentially|bid|bids|offers?|offered|if|career|in excess of|fees?|sanctioning|fights|bouts|last \d+|last (?:two|three|four|five)|combined|highest[\s-]paid|paid athletes?|in (?:19|20)\d\d|list|split|net worth|forbes|sportico|total earnings|per year|a year|annual|lifetime|more than|over \$|under \$|less than|at least|upwards|nearly|almost|around|about|roughly|approximate|approximately|combined|purses)\b/i;
/** A page's script data, not its text (as in the weigh-in reader). */
const SCRIPT_DATA = /\\"|"nodeType"|\{"|":\s*[\[{"]/;
const AMOUNT = /\$\s?(\d[\d,]*(?:\.\d+)?)\s*(million|m|mn|billion|bn|k|thousand)?\b/gi;

function amountsIn(clause: string): { usd: number; at: number }[] {
  const out: { usd: number; at: number }[] = [];
  for (const m of clause.matchAll(AMOUNT)) {
    const base = Number(m[1].replace(/,/g, ""));
    const unit = (m[2] ?? "").toLowerCase();
    const mult = unit.startsWith("b") ? 1e9 : unit === "k" || unit === "thousand" ? 1e3 : unit ? 1e6 : 1;
    const usd = Math.round(base * mult);
    if (usd >= 1000 && usd <= 1e9) out.push({ usd, at: m.index ?? 0 });
  }
  return out;
}

/** Another fight named as such (narrower than the weigh-in reader's list, whose "never" dropped "a crafty old vet who's never been stopped"). */
const OTHER_FIGHT = /\bwhen (?:he|she|they) (?:fought|met|faced|beat|lost to|took on)\b/i;
/** A sentence set at another time: "In March, …", "Back in 2009, …". */
const OTHER_TIME = /^(?:back )?in (?:january|february|march|april|may|june|july|august|september|october|november|december|(?:19|20)\d\d)\b/i;

export function prosePurses(text: string, candidates: Candidate[]): PurseFound[] {
  const who = new Map<string, { bout: Candidate; fighter: string } | null>();
  for (const c of candidates) for (const f of [c.red, c.blue]) {
    const k = nameKey(surnameOf(f));
    const have = who.get(k);
    who.set(k, have === undefined ? { bout: c, fighter: f } : have && have.fighter === f && have.bout === c ? have : null);
  }
  const names = [...who.values()].filter((v): v is { bout: Candidate; fighter: string } => !!v && firstOnPage(v.fighter, text)).map((v) => ({ ...v, re: new RegExp(`(?<![\\p{L}])${fold(surnameOf(v.fighter)).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}])`, "iu") }));
  const out = new Map<string, PurseFound | null>();
  const add = (n: (typeof names)[number], key: PurseFound["key"], usd: number, quote: string) => {
    const k = `${n.bout.date}|${n.bout.red}|${n.bout.blue}|${n.fighter}|${key}`;
    const have = out.get(k);
    if (have === undefined) out.set(k, { bout: n.bout, fighter: n.fighter, key, usd, quote });
    else if (have && have.usd !== usd) out.set(k, null); // two different figures on one page: neither
  };
  for (const quote of sentencesOf(text)) {
    // names are matched without accents ("Álvarez" = "Alvarez", round 215); the quote stays as written
    const s = fold(quote);
    if (!MONEY_WORD.test(s) || HEDGE.test(s) || !s.includes("$") || SCRIPT_DATA.test(s)) continue;
    // round 220: another fight's purse ("Cotto made a $4 million purse when he fought Pacquiao in November 2009"; "In March, … Cotto made a $1 million
    // guarantee against Ricardo Mayorga"), read from Bad Left Hook's purse posts
    if (OTHER_FIGHT.test(s) || OTHER_TIME.test(s)) continue;
    for (const clause of s.split(/,\s*(?:while|whereas|and|but)\s+|;\s*|\s+(?:while|whereas)\s+/)) {
      if (!MONEY_WORD.test(clause)) continue;
      const amounts = amountsIn(clause);
      if (amounts.length !== 1) continue;
      const hits = names.map((n) => ({ n, at: clause.search(n.re) })).filter((h) => h.at >= 0 && h.at < amounts[0].at && !otherFirstName(clause, h.at, h.n.fighter)).sort((a, b) => a.at - b.at);
      const key = /guarantee|base purse/i.test(clause) ? "guaranteedUsd" : "totalUsd";
      // the number the checker will look for must be in the sentence as written
      if (!numbersIn(s).some((x) => Math.abs(x - amounts[0].usd) / amounts[0].usd < 0.006)) continue;
      if (hits.length === 1) add(hits[0].n, key, amounts[0].usd, quote);
      else if (hits.length === 2 && /\bboth\b|\beach\b|\bapiece\b/i.test(clause) && hits[0].n.bout === hits[1].n.bout) { add(hits[0].n, key, amounts[0].usd, quote); add(hits[1].n, key, amounts[0].usd, quote); }
    }
  }
  return [...out.values()].filter((x): x is PurseFound => !!x);
}

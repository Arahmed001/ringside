import type { BoxerFull } from "./types";
import { WEIGHT_CLASSES } from "./types";
import type { World } from "./world";
import { careerCounts, careerView, knockouts, koView, recordStr } from "./world";
import { archetype } from "./style";
import { predict } from "./predict";
import { missCount } from "./weights";
import { recentTrainerChanges } from "./team";
import { belts, reignsOf } from "./lineage";
import { msg, tEn, type T } from "./i18n/t";
import { COUNTRY_ALIASES } from "./nationalities";
import { divisionLabel } from "./divisions";
import { countryName, fmtDate, hasCountry } from "./format";
import { DIVISIONS } from "./divisions";
import { normalize, isEmptyTable } from "./fighter-search";
import { sharedWeakMap } from "./memo";
import { dictOf } from "./i18n/dicts";
import { AiFailed, aiPaused, noteAiFailure, notRemembered, reserveAiCall, AiLimited } from "./ai-guard";
import { Lru } from "./lru";
import { peelQuantities } from "./search-quantities";
import { peelRecord } from "./search-record";
import { countsInRecord } from "./methods";
import { peelQuantitiesAr } from "./search-quantities-ar";
import { peelRecordAr } from "./search-record-ar";

const MODEL = process.env.ANTHROPIC_MODEL ?? "claude-haiku-4-5-20251001";
export const hasKey = () => !!process.env.ANTHROPIC_API_KEY;

/** One model call. `client` identifies the visitor for the per-client limit; throws AiLimited when a limit says no (see ai-guard.ts). */
export async function claude(system: string, user: string, maxTokens = 600, client?: string): Promise<string> {
  if (aiPaused()) throw new AiFailed("paused after a failed call");
  const verdict = reserveAiCall(client);
  if (verdict !== "ok") throw new AiLimited(verdict);
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY!, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`Anthropic answered ${res.status}${res.status === 401 ? " (the key was refused)" : res.status === 404 ? ` (is the model name ${MODEL} right?)` : ""}`);
    const j = (await res.json()) as { content: { type: string; text?: string }[] };
    return j.content.filter((c) => c.type === "text").map((c) => c.text).join("");
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    noteAiFailure(reason);
    throw new AiFailed(reason);
  }
}

/* ---------- Natural-language search ---------- */

export interface Filters {
  weightClass?: string;
  stance?: "Orthodox" | "Southpaw" | "Switch";
  sex?: "male" | "female";
  country?: string;
  active?: boolean;
  undefeated?: boolean;
  minWins?: number;
  maxWins?: number;
  minKOs?: number;
  maxKOs?: number;
  minKoRate?: number; // 0-1
  maxKoRate?: number;
  minLosses?: number;
  maxLosses?: number;
  minStopped?: number; // times lost by knockout, technical knockout or corner stoppage
  maxStopped?: number;
  minDraws?: number;
  maxDraws?: number;
  minWinStreak?: number; // the current run of wins
  minLossStreak?: number; // the current run of losses
  unbeatenIn?: number; // no loss in the last N fights (and at least N fights)
  lastFightAfter?: string; // YYYY-MM-DD, inclusive
  lastFightBefore?: string;
  minBouts?: number; // fights
  maxBouts?: number;
  record?: "winning" | "losing"; // more wins than losses, or the other way round
  champion?: "current" | "former" | "ever"; // holds a live belt now; held one and no longer does; has ever held one
  debutAfter?: number;
  debutBefore?: number;
  minReach?: number;
  maxReach?: number;
  minRating?: number; // as shown (rounded)
  maxRating?: number;
  minHeight?: number; // cm
  maxHeight?: number;
  minAge?: number;
  maxAge?: number;
  archetype?: string;
  text?: string; // name fragment
  trainer?: string; // head trainer name fragment (ever)
  trainerCurrent?: boolean; // ...restricted to the current head trainer
  manager?: string;
  gym?: string;
  promoter?: string;
  missedWeight?: boolean; // has missed weight at least once
  newTrainer?: boolean; // changed head trainer in the last 9 months
  bornIn?: string; // birthplace fragment
  sort?: "rating" | "wins" | "kos" | "koRate" | "age" | "youngest" | "reach" | "height" | "shortest" | "bouts" | "lowRating" | "lowKoRate" | "winRate" | "losses" | "draws" | "stopped";
}

/** Country names a question can use even when no fighter in the data is from there: "boxers from Spain" is a search that finds no one, not one that ignores Spain. */
const WORLD_COUNTRIES = [...new Set(Object.values(COUNTRY_ALIASES))].filter((c) => c !== "United States");
const CLASS_ALIASES: Record<string, string> = {
  fly: "Flyweight", bantam: "Bantamweight", feather: "Featherweight", lightweight: "Lightweight", welter: "Welterweight",
  middle: "Middleweight", "light heavy": "Light Heavyweight", "light-heavy": "Light Heavyweight", heavy: "Heavyweight", cruiser: "Light Heavyweight",
};

const NAME = "([\\p{L}.'\\- ]+?)";
const END = "(?=$|,| with | and | who | in | from | over | under | after | before | at )";

/** Pulls "trained by X", "managed by X", "promoted by X", "out of the X gym" out of the query so names don't trip the other rules. */
function peelTeam(q: string, f: Filters): string {
  const take = (re: RegExp, set: (m: RegExpMatchArray) => void) => { const m = q.match(re); if (m) { set(m); q = q.replace(m[0], " "); } };
  take(new RegExp(`(?:currently |now )?(?:trained|coached) by ${NAME}${END}`, "iu"), (m) => { f.trainer = m[1].trim(); if (/currently|now/i.test(m[0])) f.trainerCurrent = true; });
  take(new RegExp(`managed by ${NAME}${END}`, "iu"), (m) => { f.manager = m[1].trim(); });
  take(new RegExp(`(?:promoted by|signed to|with promoter) ${NAME}${END}`, "iu"), (m) => { f.promoter = m[1].trim(); });
  take(new RegExp(`(?:out of|from|at|training at) (?:the )?${NAME} (?:gym|boxing club|academy|training camp|club)${END}`, "iu"), (m) => { f.gym = m[1].trim(); });
  take(new RegExp(`born in ${NAME}${END}`, "iu"), (m) => { f.bornIn = m[1].trim(); });
  take(/(?:ever )?(?:missed|failed to make|came in over)\s*(?:the )?weight|weight (?:miss|cut problems)/i, () => { f.missedWeight = true; });
  take(/new trainer|changed trainers?|switched trainers?|recently (?:changed|switched) (?:trainers?|corners?)/i, () => { f.newTrainer = true; });
  return q;
}

/** The stems of a country's nationality adjective in Arabic (folded letters): stem + ي / يه / يين / يون / يات ("سعودي", "سعوديين"). */
const DEMONYM_STEMS_AR: Record<string, string[]> = {
  Argentina: ["ارجنتين"], Mexico: ["مكسيك"], Ukraine: ["اوكران"], Japan: ["يابان"], Philippines: ["فلبين"], Nigeria: ["نيجير"], Germany: ["المان"], "United Kingdom": ["بريطان", "انجليز"],
  "United States": ["امريك"], "Saudi Arabia": ["سعود"], Egypt: ["مصر"], Cuba: ["كوب"], Brazil: ["برازيل"], Russia: ["روس"], China: ["صين"], France: ["فرنس"], Spain: ["اسبان"], Italy: ["ايطال"],
  Ghana: ["غان"], Turkey: ["ترك"], Ireland: ["ايرلند"], Canada: ["كند"], Australia: ["استرال"], "South Africa": ["جنوب افريق"], Morocco: ["مغرب"], Iraq: ["عراق"], Jordan: ["اردن"], Kazakhstan: ["كازاخستان"],
};

/** Nationalities with their own plural ("ألمان", "أتراك", "أمريكان"). */
const DEMONYM_BARE_AR: Record<string, string[]> = { Germany: ["المان"], Turkey: ["اتراك"], "United States": ["امريكان"], Spain: ["اسبان"] };

/** How a division is said in Arabic besides its name in the dictionary (compared after normalize()). */
const DIVISION_SAYINGS_AR: Record<string, string[]> = {
  Heavyweight: ["ثقيلو الوزن", "ثقيلي الوزن", "ثقيل الوزن", "وزن ثقيل", "الثقيل"], "Light Heavyweight": ["نصف الثقيل", "وزن نصف ثقيل", "نصف ثقيل"],
  Middleweight: ["متوسطو الوزن", "متوسطي الوزن", "متوسط الوزن", "وزن متوسط", "وزن الوسط"], "Super Middleweight": ["فوق المتوسط"],
  Lightweight: ["خفيفو الوزن", "خفيفي الوزن", "خفيف الوزن", "وزن خفيف"], Welterweight: ["ويلتر"], "Super Welterweight": ["فوق الويلتر"], Cruiserweight: ["كروزر"],
  Featherweight: ["ريشه"], "Super Featherweight": ["فوق الريشه"], Bantamweight: ["ديك"], "Super Bantamweight": ["فوق الديك"],
  Flyweight: ["ذبابه"], "Super Flyweight": ["فوق الذبابه"], "Light Flyweight": ["الذبابه الخفيف"],
};

/** Arabic phrases the rule-based parser understands (with a key, Claude parses any wording; this is the no-key fallback). Compared after normalize(). */
function arabicHints(q: string, f: Filters, countries: string[], today?: string) {
  const folded = normalize(q);
  if (!/[\u0600-\u06ff]/.test(folded)) return;
  const s = peelQuantitiesAr(peelRecordAr(folded, f, today), f); // the numbers first, so "أكثر من 20 فوزا" is not just "20 wins" and "10 هزائم" is not read for anything else
  const ar = dictOf("ar");
  const tr = (en: string) => { const v = ar[en]; return typeof v === "string" ? normalize(v) : ""; };
  // the division by its name in the dictionary, or by the way people say it ("ثقيلو الوزن", "فوق المتوسط"); the longest phrase first, so "نصف الثقيل" is not "الثقيل"
  const phrases = [...DIVISIONS.map((d) => [tr(d.name), d.name] as const), ...Object.entries(DIVISION_SAYINGS_AR).flatMap(([name, said]) => said.map((x) => [x, name] as const))].filter(([x]) => x);
  for (const [x, name] of phrases.sort((a, b) => b[0].length - a[0].length)) if (s.includes(x)) { f.weightClass ??= name; break; }
  for (const c of [...new Set([...countries, ...WORLD_COUNTRIES])]) { const x = normalize(countryName(c, "ar")); if (x !== normalize(c) && s.includes(x)) f.country ??= c; }
  // a country said as a nationality ("سعوديين", "مكسيكيون", "يابانية"): the name's stem and an adjective ending
  for (const [c, bare] of Object.entries(DEMONYM_BARE_AR)) if (new RegExp(`(?<![\\u0600-\\u06ff])(?:${bare.join("|")})(?![\\u0600-\\u06ff])`).test(s)) f.country ??= c;
  for (const [c, stems] of Object.entries(DEMONYM_STEMS_AR)) if (new RegExp(`(?<![\\u0600-\\u06ff])(?:ال)?(?:${stems.join("|")})(?:ي|يه|يين|يون|يات)(?![\\u0600-\\u06ff])`).test(s)) f.country ??= c;
  const has = (re: RegExp) => re.test(s);
  // the youngest and the oldest are an order to sort in ("أصغر ملاكم", "الأكبر سنا"), not a filter
  if (has(/اكثر ملاكم نزالا|اكثرهم نزالا|اكثر (?:ال)?ملاكمين نزالا/)) f.sort = "bouts";
  if (has(/اصغر (?:ملاكم|ملاكمين|ملاكمه|بطل)|الاصغر سنا|اصغرهم|اصغر سنا/)) f.sort = "youngest";
  else if (has(/اكبر (?:ملاكم|ملاكمين|ملاكمه|بطل)(?: \S+)? سنا|الاكبر سنا|اكبرهم سنا|اكبر سنا/)) f.sort = "age";
  if (has(/ساوثباو|اعسر|يسار/)) f.stance ??= "Southpaw";
  if (has(/ارثوذكس|ستاندرد|يمني|يمين(?:ي|يه|يون|يين)/)) f.stance ??= "Orthodox"; // the question is folded (ى is ي) before it is read
  if (has(/نساء|سيدات|اناث|ملاكمات|ملاكمه/)) f.sex ??= "female"; else if (has(/رجال|ذكور/)) f.sex ??= "male";
  if (has(/لم يهزم|لم يخسر|بدون هزيمه|بدون خساره|دون خساره|غير مهزوم|ارقام مثاليه/)) f.undefeated = true;
  if (has(/معتزل/)) f.active = false; else if (has(/نشط|حاليا/)) f.active ??= true;
  // champions: now (the live belts), formerly, or ever; a champion who is also something else is a search, not the champions list
  const AR = "\\u0600-\\u06ff";
  if (new RegExp(`(?<![${AR}])(?:ابطال|بطل|بطله)(?:ا|ان|ين)?\\s+سابق\\S*|(?<![${AR}])سابق\\S*\\s+(?:ابطال|بطل)`).test(s)) f.champion = "former";
  else if (new RegExp(`كانوا ابطال|كان بطلا|كانت بطله|سبق\\S*\\s+(?:\\S+\\s+){0,3}(?:بطل|ابطال|حزام|احزمه|لقب)`).test(s) || (has(/معتزل/) && new RegExp(`(?<![${AR}])(?:ابطال|بطل)(?![${AR}])`).test(s))) f.champion = "ever";
  else if (new RegExp(`(?<![${AR}])(?:ابطال|بطل)(?![${AR}])`).test(s)) f.champion = "current";
  if (has(/ضربات قاضيه|(?:ضربه|لكمه|لكمات) قاتل|لكمه قويه|قوه ضرب/)) f.archetype ??= "Knockout Artist"; // (a count of them was taken out above)
  if (has(/تقني|فني/)) f.archetype ??= "Technician";
  if (has(/هجوم مضاد/)) f.archetype ??= "Counter-Puncher";
  if (has(/شاب|صاعد|واعد/)) f.maxAge ??= 26;
  if (has(/مخضرم|كبار السن/)) f.minAge ??= 35;
  if (has(/افضل|الاعلي تصنيفا|الاقوي/)) f.sort ??= "rating";
}

export function heuristicParse(q: string, countries: string[], today?: string): Filters {
  const f: Filters = {};
  const original = q;
  q = peelTeam(q, f);
  q = peelRecord(q, f, today);
  q = peelQuantities(q, f);
  const s = q.toLowerCase();
  for (const wc of [...WEIGHT_CLASSES].sort((a, b) => b.length - a.length)) if (s.includes(wc.toLowerCase())) { f.weightClass = wc; break; }
  if (!f.weightClass) {
    for (const [k, v] of Object.entries(CLASS_ALIASES).sort((a, b) => b[0].length - a[0].length)) if (new RegExp(`\\b${k}`).test(s)) { f.weightClass = v; break; }
  }
  if (/southpaw|lefty|lefties|left.?hand/.test(s)) f.stance = "Southpaw";
  if (/orthodox|right-hand/.test(s)) f.stance = "Orthodox";
  if (/\bswitch\b|ambidextrous|switch-hitter/.test(s)) f.stance = "Switch";
  if (/\bwom[ae]n['’]?s?\b|\bfemale\b|\bladies\b/.test(s)) f.sex = "female";
  else if (/\bmen['’]?s?\b|\bmale\b|\bguys\b/.test(s)) f.sex = "male";
  // a country by its name, as whole words and the longest first: "Somalia" is not Mali, "South Sudan" is not Sudan, "Papua New Guinea" is not Guinea (found on the first real league, which has 196 countries)
  for (const c of [...new Set([...countries, ...WORLD_COUNTRIES])]) if (new RegExp(`(?<![a-z])${c.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z])`).test(s) && (!f.country || c.length > f.country.length)) f.country = c;
  // a country said as a nationality ("Mexican", "Mexicans"), unless the word is part of a country's name already found ("French Polynesia" is not France, "American Samoa" is not the United States)
  for (const [k, v] of Object.entries(COUNTRY_ALIASES)) if (new RegExp(`\\b${k}s?\\b`).test(s) && !(f.country && f.country.toLowerCase().split(/\s+/).includes(k) && f.country !== v)) f.country = v;
  if (/undefeated|unbeaten|perfect record/.test(s)) f.undefeated = true;
  if (/\b(?:former|ex|past|one-time|two-time|multiple-time|multi-time)[ -]?champions?\b|\bonce (?:a )?champions?\b|\bused to be champions?\b|\bformer title.?holders?\b/.test(s)) f.champion = "former";
  else if (/\bretired\b.*\bchampions?\b|\bchampions?\b.*\bretired\b|\b(?:were|was|have been|has been|had been) (?:a |the )?(?:world )?champions?\b|\bever (?:been|won|held) (?:a |the )?(?:world )?(?:champions?|belt|title)/.test(s)) f.champion = "ever";
  else if (/\b(?:current|reigning|defending|world|live|belt|title)[ -]?(?:champions?|holders?)\b|\bchampions?\b|\bchamps?\b|\btitle.?holders?\b|\bbelt.?holders?\b/.test(s)) f.champion = "current";
  if (/\bretired\b/.test(s)) f.active = false;
  else if (/\bactive\b|currently/.test(s)) f.active = true;
  const korMax = s.match(/(?:ko|knockout) (?:rate|percentage|ratio)\s*(?:of|is)?\s*(?:under|below|less than|at most|no more than|up to)\s*(\d+)\s*%/); if (korMax) f.maxKoRate = +korMax[1] / 100;
  const kor = s.match(/(\d+)\s*%\s*(?:ko|knockout)/) ?? s.match(/(?:ko|knockout) (?:rate|percentage|ratio)\s*(?:of|over|above|at least|>)?\s*(\d+)\s*%/); if (kor) f.minKoRate = +kor[1] / 100;
  if (/big puncher|heavy hand|power puncher|knockout artist|\bko artists?\b|devastating/.test(s)) f.archetype = "Knockout Artist";
  if (/technician|technical(?! knock)|skilled boxer/.test(s)) f.archetype = "Technician";
  if (/counter/.test(s)) f.archetype = "Counter-Puncher";
  if (/brawler/.test(s)) f.archetype = "Iron-Chin Brawler";
  if (/volume|workrate|work rate/.test(s)) f.archetype = "Volume Boxer";
  if (/journeyman|journeymen|gatekeeper/.test(s)) f.archetype = "Journeyman";
  const inYear = s.match(/(?:turned pro|went pro|debuted|debut|pro debut)\s+(?:in|during)\s+((?:19|20)\d\d)/); if (inYear) { f.debutAfter = +inYear[1]; f.debutBefore = +inYear[1]; }
  const since = s.match(/(?:since|from)\s+(20\d\d)/); if (since) f.debutAfter ??= +since[1];
  const after = s.match(/after\s+(20\d\d)/); if (after) f.debutAfter ??= +after[1] + 1; // "after 2015" is 2016 on
  const before = s.match(/before\s+(20\d\d)/); if (before) f.debutBefore ??= +before[1] - 1;
  if (/\byoung\b|\bprospects?\b/.test(s) && !f.maxAge) f.maxAge = 26;
  if (/\bveterans?\b|\bold\b|\bolder\b/.test(s) && !f.minAge) f.minAge = 35; // whole words: "holds" and "gold" are not an age
  if (/\b(?:best|top|highest rated|rated highest|greatest)\b/.test(s)) f.sort = "rating";
  // the other orders: the lowest rating, the lowest knockout rate, the best record, the most losses, draws or times stopped
  if (/\blowest[- ]rated\b|\blowest (?:rating|elo)\b/.test(s)) f.sort = "lowRating";
  if (/\blowest (?:ko|knockout) (?:rate|percentage|ratio)\b/.test(s)) f.sort = "lowKoRate";
  if (/\bbest (?:record|win(?:ning)? (?:rate|percentage))\b|\bhighest win(?:ning)? (?:rate|percentage)\b/.test(s)) f.sort = "winRate";
  if (/\bmost (?:losses|defeats)\b/.test(s)) f.sort = "losses";
  if (/\bmost draws\b|\bdrawn the most\b/.test(s)) f.sort = "draws";
  if (/\bmost (?:ko|knockout) (?:losses|defeats)\b|\bmost (?:losses|defeats) (?:by|via) (?:a )?(?:ko|knockout|stoppage)\b|\bmost times (?:stopped|knocked out)\b|\b(?:stopped|knocked out) the most\b|\bbeen (?:stopped|knocked out) the most\b/.test(s)) f.sort = "stopped";
  // "rank / sort / order the welterweights by knockouts": the order asked for
  const by = s.match(/\b(?:rank|ranked|sort|sorted|order|ordered|list)\b.*?\bby\s+(?:their\s+)?(rating|wins|knockouts?|kos?|ko rate|age|height|reach|fights|bouts)\b/);
  if (by) f.sort = ({ rating: "rating", wins: "wins", knockout: "kos", knockouts: "kos", ko: "kos", kos: "kos", "ko rate": "koRate", age: "age", height: "height", reach: "reach", fights: "bouts", bouts: "bouts" } as const)[by[1] as "rating"]; // whole words: "stopped" has a "top" in it
  if (/most (?:ko|knockout)/.test(s)) f.sort = "kos";
  if (/most wins/.test(s)) f.sort = "wins";
  if (/most (?:fights|bouts)|fought the most|most experienced|most active/.test(s)) f.sort = "bouts";
  if (/longest reach|biggest reach|longest arms|reach advantage/.test(s)) f.sort = "reach";
  // a superlative of a measure is the order to sort in, after "best" and "top" have had their say
  if (/\btallest\b/.test(s)) f.sort = "height";
  else if (/\bshortest\b/.test(s) && !/shortest (reach|arms)/.test(s)) f.sort = "shortest";
  if (/\byoungest\b/.test(s)) f.sort = "youngest";
  else if (/\boldest\b/.test(s)) f.sort = "age";
  arabicHints(original, f, countries, today);
  // "undefeated in 2025" is not a filter we have (no loss within a year): no result, not all the undefeated
  if (/\b(?:undefeated|unbeaten)\s+in\s+(?:19|20)\d\d\b/.test(s)) { delete f.undefeated; f.text = original.trim(); }
  if (!Object.keys(f).length && q.trim()) f.text = q.trim();
  return f;
}

const MAX_QUERY = 200;
const queryCache = new Lru<string, { filters: Filters; source: "ai" | "rules" }>(2000);
const queryInflight = new Map<string, Promise<{ filters: Filters; source: "ai" | "rules" }>>();

/**
 * Turns a plain-English search into filters. With a key Claude parses it; the answer is cached per day and query (so a repeat
 * search costs nothing) and concurrent identical searches share one call. A refused call (see ai-guard.ts) answers with the rules
 * for this request only: it is not cached, so it never stops someone else from getting the model's answer.
 */
export async function parseQuery(q: string, w: World, client?: string): Promise<{ filters: Filters; source: "ai" | "rules" }> {
  const countries = [...new Set(w.boxers.map((b) => b.country))];
  q = q.trim().slice(0, MAX_QUERY);
  if (!hasKey()) return { filters: heuristicParse(q, countries, w.today), source: "rules" };
  const key = `${w.today}|${q.toLowerCase().replace(/\s+/g, " ")}`;
  const hit = queryCache.get(key);
  if (hit) return hit;
  const running = queryInflight.get(key);
  if (running) return running;
  const job = (async () => {
    let cacheable = true;
    let out: { filters: Filters; source: "ai" | "rules" };
    try {
      const sys = `You turn boxing database search requests into JSON filters. The request may be in English or Arabic. Respond with ONLY a JSON object, no prose.
Allowed keys: weightClass (one of ${WEIGHT_CLASSES.join(", ")}), stance (Orthodox|Southpaw|Switch), sex (male|female), country (one of ${countries.join(", ")}), active (bool), undefeated (bool), minWins, maxWins, minKOs, maxKOs, minLosses, maxLosses, minStopped, maxStopped (times lost by knockout; "never been knocked out" is maxStopped 0), minDraws, maxDraws, minWinStreak, minLossStreak (current run), unbeatenIn (no loss in the last N fights), lastFightAfter, lastFightBefore (YYYY-MM-DD, when they last fought), minBouts, maxBouts (ints; "no losses" is maxLosses 0; "over 10" means minimum 11, "under 10" means maximum 9), minKoRate, maxKoRate (0-1), record (winning|losing: more wins than losses, or the reverse), champion (current|former|ever: holds a belt now, held one and no longer does, has ever held one), debutAfter, debutBefore (years), minReach, maxReach (cm), minRating, maxRating (the rating as shown, a whole number such as 1600), minHeight, maxHeight (cm), minAge, maxAge, archetype (Knockout Artist|Volume Boxer|Technician|Iron-Chin Brawler|Counter-Puncher|Journeyman|Prospect), text (name fragment), trainer, manager, gym, promoter, bornIn (name fragments), trainerCurrent, missedWeight, newTrainer (bools), sort (rating|wins|kos|koRate|age|reach). Omit keys that do not apply.`;
      const reply = await claude(sys, q, 300, client);
      const json = JSON.parse(reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1));
      out = { filters: sanitizeFilters(json, countries), source: "ai" };
    } catch (e) {
      if (notRemembered(e)) cacheable = false; // this visitor is over a limit, or the model is down; the next one may be fine
      out = { filters: heuristicParse(q, countries, w.today), source: "rules" };
    }
    if (cacheable) queryCache.set(key, out);
    return out;
  })().finally(() => queryInflight.delete(key));
  queryInflight.set(key, job);
  return job;
}

export function sanitizeFilters(j: Record<string, unknown>, countries: string[]): Filters {
  const f: Filters = {};
  const num = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : undefined);
  if (typeof j.weightClass === "string" && (WEIGHT_CLASSES as readonly string[]).includes(j.weightClass)) f.weightClass = j.weightClass;
  if (j.stance === "Orthodox" || j.stance === "Southpaw" || j.stance === "Switch") f.stance = j.stance;
  if (j.sex === "male" || j.sex === "female") f.sex = j.sex;
  if (typeof j.country === "string" && countries.includes(j.country)) f.country = j.country;
  if (typeof j.active === "boolean") f.active = j.active;
  if (typeof j.undefeated === "boolean") f.undefeated = j.undefeated;
  for (const k of ["minWins", "maxWins", "minKOs", "maxKOs", "minKoRate", "maxKoRate", "minLosses", "maxLosses", "minStopped", "maxStopped", "minDraws", "maxDraws", "minWinStreak", "minLossStreak", "unbeatenIn", "minBouts", "maxBouts", "debutAfter", "debutBefore", "minReach", "maxReach", "minRating", "maxRating", "minHeight", "maxHeight", "minAge", "maxAge"] as const) {
    const v = num(j[k]); if (v !== undefined) f[k] = v;
  }
  for (const k of ["lastFightAfter", "lastFightBefore"] as const) if (typeof j[k] === "string" && /^\d{4}-\d{2}-\d{2}$/.test(j[k] as string)) f[k] = j[k] as string;
  if (j.record === "winning" || j.record === "losing") f.record = j.record;
  if (j.champion === "current" || j.champion === "former" || j.champion === "ever") f.champion = j.champion;
  if (typeof j.archetype === "string") f.archetype = j.archetype;
  if (typeof j.text === "string") f.text = j.text.slice(0, 60);
  for (const k of ["trainer", "manager", "gym", "promoter", "bornIn"] as const) if (typeof j[k] === "string" && j[k]) f[k] = (j[k] as string).slice(0, 60);
  for (const k of ["trainerCurrent", "missedWeight", "newTrainer"] as const) if (typeof j[k] === "boolean") f[k] = j[k] as boolean;
  if (typeof j.sort === "string" && ["rating", "wins", "kos", "koRate", "age", "youngest", "reach", "height", "shortest", "bouts", "lowRating", "lowKoRate", "winRate", "losses", "draws", "stopped"].includes(j.sort)) f.sort = j.sort as Filters["sort"];
  return f;
}

/** Boxer ids linked to people/orgs whose name matches, through stints in the given roles. */
function idsVia(w: World, frag: string, source: "person" | "org", roles: string[], currentOnly = false): Set<number> {
  const q = frag.toLowerCase();
  const ids = new Set<number>();
  if (source === "person") {
    for (const p of w.people.values()) if (p.name.toLowerCase().includes(q)) for (const st of w.stintsByPerson.get(p.id) ?? []) if (roles.includes(st.role) && (!currentOnly || st.end === null)) ids.add(st.boxerId);
  } else {
    for (const o of w.orgs.values()) if (o.name.toLowerCase().includes(q)) for (const st of w.stintsByOrg.get(o.id) ?? []) if (roles.includes(st.role) && (!currentOnly || st.end === null)) ids.add(st.boxerId);
  }
  return ids;
}

/** No loss in the last `n` fights that count in the record, and at least `n` of them. */
function unbeatenIn(w: World, b: BoxerFull, n: number): boolean {
  const list = (w.boutsByBoxer.get(b.id) ?? []).filter((x) => !x.upcoming && countsInRecord(x.method));
  return list.length >= n && list.slice(-n).every((x) => x.winnerId === null || x.winnerId === b.id);
}

const textKeys = sharedWeakMap<object, WeakMap<BoxerFull, string>>("ai.ts:fighter-text");
const NO_TABLE: object = ((globalThis as unknown as { __ringsideNoNames?: object }).__ringsideNoNames ??= Object.freeze({}));
/** The kept texts of one language table. Looked up once per search, not per fighter: telling an empty table from a full one walks a large table's keys. */
function textsFor(names: Record<string, string>): WeakMap<BoxerFull, string> {
  const table = isEmptyTable(names) ? NO_TABLE : names;
  let m = textKeys.get(table);
  if (!m) { m = new WeakMap(); textKeys.set(table, m); }
  return m;
}
/**
 * What a text search matches a fighter against: the name, its translation, the nickname and its translation, normalised. Worked out once per fighter and
 * language table (a fighter is a new object whenever the world is rebuilt, so the cache follows the data) instead of for every fighter on every search:
 * 160 to 210 ms of one thread per request at 35,000 fighters (docs/capacity.md). The text is exactly what the search used to build on each call.
 */
export function searchTextOf(b: BoxerFull, names: Record<string, string>, texts: WeakMap<BoxerFull, string> = textsFor(names)): string {
  let t = texts.get(b);
  if (t === undefined) { t = normalize(`${b.name} ${names[b.name] ?? ""} ${b.nickname ?? ""} ${b.nickname ? names[b.nickname] ?? "" : ""}`); texts.set(b, t); }
  return t;
}

export function applyFilters(boxers: BoxerFull[], f: Filters, w?: World, names: Record<string, string> = {}): BoxerFull[] {
  const needle = f.text ? normalize(f.text) : "", texts = f.text ? textsFor(names) : undefined;
  const via = new Map<string, Set<number>>();
  if (w) {
    if (f.trainer) via.set("trainer", idsVia(w, f.trainer, "person", ["head_trainer", "assistant_trainer"], !!f.trainerCurrent));
    if (f.manager) via.set("manager", idsVia(w, f.manager, "person", ["manager"], false));
    if (f.gym) via.set("gym", idsVia(w, f.gym, "org", ["gym"], false));
    if (f.promoter) via.set("promoter", idsVia(w, f.promoter, "org", ["promoter"], false));
    if (f.champion) {
      const live = new Set(belts(w).filter((b) => b.current && !b.stale).map((b) => b.current!.boxerId)); // the champions the champions page lists
      const ever = new Set(w.boxers.filter((b) => reignsOf(w, b.id).length > 0).map((b) => b.id));
      via.set("champion", f.champion === "current" ? live : f.champion === "ever" ? ever : new Set([...ever].filter((id) => !live.has(id))));
    }
    if (f.newTrainer) via.set("newTrainer", new Set(recentTrainerChanges(w, 9).map((c) => c.boxer.id)));
  }
  const out = boxers.filter((b) =>
    // a team or belt filter with no world to look in matches nobody, not everybody
    (!f.trainer || via.get("trainer")?.has(b.id)) && (!f.manager || via.get("manager")?.has(b.id)) &&
    (!f.gym || via.get("gym")?.has(b.id)) && (!f.promoter || via.get("promoter")?.has(b.id)) &&
    (!f.champion || via.get("champion")?.has(b.id)) &&
    (!f.newTrainer || via.get("newTrainer")?.has(b.id)) &&
    (!f.missedWeight || (!!w && missCount(w, b.id) > 0)) &&
    (!f.bornIn || (b.birthPlace ?? "").toLowerCase().includes(f.bornIn.toLowerCase())) &&
    (!f.weightClass || b.weightClass === f.weightClass) &&
    (!f.stance || b.stance === f.stance) &&
    (!f.sex || b.sex === f.sex) &&
    (!f.country || b.country === f.country) &&
    (f.active === undefined || b.active === f.active) &&
    (!f.undefeated || (careerCounts(b).losses === 0 && careerCounts(b).bouts > 0)) &&
    (f.minWins === undefined || careerCounts(b).wins >= f.minWins) &&
    (f.maxWins === undefined || careerCounts(b).wins <= f.maxWins) &&
    (f.minKOs === undefined || (knockouts(b) !== null && knockouts(b)!.kos >= f.minKOs)) &&
    (f.maxKOs === undefined || (knockouts(b) !== null && knockouts(b)!.kos <= f.maxKOs)) &&
    (f.minKoRate === undefined || (knockouts(b) !== null && knockouts(b)!.rate >= f.minKoRate)) &&
    (f.maxKoRate === undefined || (knockouts(b) !== null && careerCounts(b).wins > 0 && knockouts(b)!.rate <= f.maxKoRate)) &&
    (f.minLosses === undefined || careerCounts(b).losses >= f.minLosses) &&
    (f.maxLosses === undefined || careerCounts(b).losses <= f.maxLosses) &&
    (f.minStopped === undefined || (knockouts(b)?.stopped != null && knockouts(b)!.stopped! >= f.minStopped)) &&
    (f.maxStopped === undefined || (knockouts(b)?.stopped != null && knockouts(b)!.stopped! <= f.maxStopped)) &&
    (f.minDraws === undefined || careerCounts(b).draws >= f.minDraws) &&
    (f.maxDraws === undefined || careerCounts(b).draws <= f.maxDraws) &&
    (f.minWinStreak === undefined || (b.streak.type === "W" && b.streak.count >= f.minWinStreak)) &&
    (f.minLossStreak === undefined || (b.streak.type === "L" && b.streak.count >= f.minLossStreak)) &&
    (f.unbeatenIn === undefined || (!!w && unbeatenIn(w, b, f.unbeatenIn))) &&
    (f.lastFightAfter === undefined || (b.lastFight !== null && b.lastFight >= f.lastFightAfter)) && // a fighter who has not fought has no last fight to compare
    (f.lastFightBefore === undefined || (b.lastFight !== null && b.lastFight <= f.lastFightBefore)) &&
    (f.minBouts === undefined || careerCounts(b).bouts >= f.minBouts) &&
    (f.maxBouts === undefined || careerCounts(b).bouts <= f.maxBouts) &&
    (!f.record || (f.record === "winning" ? careerCounts(b).wins > careerCounts(b).losses : careerCounts(b).losses > careerCounts(b).wins)) &&
    (f.debutAfter === undefined || (b.turnedPro !== null && b.turnedPro >= f.debutAfter)) && // a fact the data does not have never satisfies a filter on it
    (f.debutBefore === undefined || (b.turnedPro !== null && b.turnedPro <= f.debutBefore)) &&
    (f.minReach === undefined || (b.reachCm !== null && b.reachCm >= f.minReach)) &&
    (f.maxReach === undefined || (b.reachCm !== null && b.reachCm <= f.maxReach)) &&
    (f.minRating === undefined || Math.round(b.rating) >= f.minRating) &&
    (f.maxRating === undefined || Math.round(b.rating) <= f.maxRating) &&
    (f.minHeight === undefined || (b.heightCm !== null && b.heightCm >= f.minHeight)) &&
    (f.maxHeight === undefined || (b.heightCm !== null && b.heightCm <= f.maxHeight)) &&
    (f.minAge === undefined || (b.age !== null && b.age >= f.minAge)) &&
    (f.maxAge === undefined || (b.age !== null && b.age <= f.maxAge)) &&
    (!f.archetype || archetype(b) === f.archetype) &&
    (!f.text || searchTextOf(b, names, texts).includes(needle)),
  );
  const key = f.sort ?? "rating";
  // the sort keys compare the career as the page shows it (a fighter held in part by the fights Ringside has is compared by the supplier's totals); where those say nothing (knockouts of a part-held career) the value is unknown and sorts last
  const val = (b: BoxerFull): number | null => {
    const c = careerCounts(b), k = knockouts(b), held = careerView(b).source === "loaded";
    return ({ lowRating: -b.rating, lowKoRate: k && c.wins > 0 ? -k.rate : null, winRate: c.bouts ? (held ? b.winRate : c.wins / c.bouts) : null, losses: c.losses, draws: c.draws, stopped: k?.stopped ?? null, rating: b.rating, wins: c.wins, kos: k ? k.kos : null, koRate: k ? k.rate : null, age: b.age, youngest: b.age === null ? null : -b.age, reach: b.reachCm, height: b.heightCm, shortest: b.heightCm === null ? null : -b.heightCm, bouts: c.bouts })[key];
  };
  // fighters with an unknown value for the sort key go last, whichever way it sorts
  return out.sort((a, b) => { const x = val(a), y = val(b); return x === null ? (y === null ? 0 : 1) : y === null ? -1 : y - x; });
}

const SORT_LABEL: Record<string, string> = { rating: "rating", wins: "wins", kos: "knockouts", koRate: "KO rate", age: "age, oldest first", youngest: "age, youngest first", reach: "reach", height: "height", shortest: "height, shortest first", bouts: "fights", lowRating: "rating, lowest first", lowKoRate: "KO rate, lowest first", winRate: "win rate", losses: "losses", draws: "draws", stopped: "times stopped" };

/** The chips under a search box: what the parser understood. `t` localises the wording; names and numbers pass through. */
export function describeFilters(f: Filters, t: T = tEn): string[] {
  const c: string[] = [];
  if (f.weightClass) c.push(t(f.weightClass));
  if (f.stance) c.push(t(f.stance));
  if (f.sex) c.push(f.sex === "female" ? t("Women") : t("Men"));
  if (f.country) c.push(countryName(f.country, t.locale));
  if (f.active !== undefined) c.push(f.active ? t("Active") : t("Retired"));
  if (f.undefeated) c.push(t("Undefeated"));
  if (f.champion) c.push(f.champion === "current" ? t("Current champions") : f.champion === "former" ? t("Former champions") : t("Has held a belt"));
  if (f.record) c.push(f.record === "winning" ? t("Winning record") : t("Losing record"));
  if (f.minWins !== undefined) c.push(t("{n}+ wins", { n: f.minWins }));
  if (f.maxWins !== undefined) c.push(t("Wins ≤ {n}", { n: f.maxWins }));
  if (f.minKOs !== undefined) c.push(t("{n}+ KOs", { n: f.minKOs }));
  if (f.maxKOs !== undefined) c.push(t("KOs ≤ {n}", { n: f.maxKOs }));
  if (f.minKoRate !== undefined) c.push(t("KO rate ≥ {n}%", { n: Math.round(f.minKoRate * 100) }));
  if (f.maxKoRate !== undefined) c.push(t("KO rate ≤ {n}%", { n: Math.round(f.maxKoRate * 100) }));
  if (f.minLosses !== undefined) c.push(t("{n}+ losses", { n: f.minLosses }));
  if (f.maxLosses !== undefined && !f.undefeated) c.push(t("Losses ≤ {n}", { n: f.maxLosses }));
  if (f.minStopped !== undefined) c.push(t("Stopped ≥ {n} times", { n: f.minStopped }));
  if (f.maxStopped !== undefined) c.push(f.maxStopped === 0 ? t("Never stopped") : t("Stopped ≤ {n} times", { n: f.maxStopped }));
  if (f.minDraws !== undefined) c.push(t("Draws ≥ {n}", { n: f.minDraws }));
  if (f.maxDraws !== undefined) c.push(f.maxDraws === 0 ? t("No draws") : t("Draws ≤ {n}", { n: f.maxDraws }));
  if (f.minWinStreak !== undefined) c.push(t("Win streak ≥ {n}", { n: f.minWinStreak }));
  if (f.minLossStreak !== undefined) c.push(t("Losing streak ≥ {n}", { n: f.minLossStreak }));
  if (f.unbeatenIn !== undefined) c.push(t("Unbeaten in last {n}", { n: f.unbeatenIn }));
  if (f.lastFightAfter !== undefined) c.push(t("Last fought since {date}", { date: fmtDate(f.lastFightAfter, undefined, t.locale) }));
  if (f.lastFightBefore !== undefined) c.push(t("Last fought by {date}", { date: fmtDate(f.lastFightBefore, undefined, t.locale) }));
  if (f.minBouts !== undefined) c.push(t("Fights ≥ {n}", { n: f.minBouts }));
  if (f.maxBouts !== undefined) c.push(t("Fights ≤ {n}", { n: f.maxBouts }));
  if (f.debutAfter !== undefined) c.push(t("Pro debut ≥ {year}", { year: f.debutAfter }));
  if (f.debutBefore !== undefined) c.push(t("Pro debut ≤ {year}", { year: f.debutBefore }));
  if (f.minReach !== undefined) c.push(t("Reach ≥ {n}cm", { n: f.minReach }));
  if (f.maxReach !== undefined) c.push(t("Reach ≤ {n}cm", { n: f.maxReach }));
  if (f.minRating !== undefined) c.push(t("Rating ≥ {n}", { n: f.minRating }));
  if (f.maxRating !== undefined) c.push(t("Rating ≤ {n}", { n: f.maxRating }));
  if (f.minHeight !== undefined) c.push(t("Height ≥ {n}cm", { n: f.minHeight }));
  if (f.maxHeight !== undefined) c.push(t("Height ≤ {n}cm", { n: f.maxHeight }));
  if (f.minAge !== undefined) c.push(t("Age ≥ {n}", { n: f.minAge }));
  if (f.maxAge !== undefined) c.push(t("Age ≤ {n}", { n: f.maxAge }));
  if (f.archetype) c.push(t(f.archetype));
  if (f.text) c.push(t("Name “{text}”", { text: f.text }));
  if (f.trainer) c.push(f.trainerCurrent ? t("Currently trained by {name}", { name: t.name(f.trainer) }) : t("Trained by {name}", { name: t.name(f.trainer) }));
  if (f.manager) c.push(t("Managed by {name}", { name: t.name(f.manager) }));
  if (f.promoter) c.push(t("Promoter {name}", { name: t.name(f.promoter) }));
  if (f.gym) c.push(t("Gym {name}", { name: t.name(f.gym) }));
  if (f.bornIn) c.push(t("Born in {place}", { place: f.bornIn }));
  if (f.missedWeight) c.push(t("Has missed weight"));
  if (f.newTrainer) c.push(t("New trainer (9 months)"));
  if (f.sort) c.push(t("Sorted by {sort}", { sort: t(SORT_LABEL[f.sort] ?? f.sort) }));
  return c;
}

/* ---------- Scouting reports ---------- */

const reportCache = new Lru<string, { text: string; source: "ai" | "rules" }>(2000);

const STYLE_TEXT: Record<string, [string, string]> = { // [male, female]; Arabic verbs and pronouns are gendered
  "Knockout Artist": [msg("He fights to finish: short fights, heavy shots, and opponents who rarely hear the final bell."), msg("She fights to finish: short fights, heavy shots, and opponents who rarely hear the final bell.")],
  "Volume Boxer": [msg("He wins by accumulation, throwing in volume and trusting the scorecards over a single big shot."), msg("She wins by accumulation, throwing in volume and trusting the scorecards over a single big shot.")],
  Technician: [msg("A clean, economical boxer who wins on timing and distance rather than raw power."), msg("A clean, economical boxer who wins on timing and distance rather than raw power.")],
  "Iron-Chin Brawler": [msg("A pressure fighter who walks through return fire and bets his chin beats yours."), msg("A pressure fighter who walks through return fire and bets her chin beats yours.")],
  "Counter-Puncher": [msg("He lets opponents lead, punishing mistakes — outcomes hinge on who forces the pace."), msg("She lets opponents lead, punishing mistakes — outcomes hinge on who forces the pace.")],
  Journeyman: [msg("A durable professional who takes tough fights on short notice; he tests rising contenders more often than he beats them."), msg("A durable professional who takes tough fights on short notice; she tests rising contenders more often than she beats them.")],
  Prospect: [msg("Too few rounds on the record to pin down a style; every fight right now is a data point."), msg("Too few rounds on the record to pin down a style; every fight right now is a data point.")],
  Unclassified: [msg("Too little of his career is held here to read a style from; the record above is the whole career."), msg("Too little of her career is held here to read a style from; the record above is the whole career.")],
};

export function rulesReport(b: BoxerFull, w: World, t: T = tEn): string {
  const a = archetype(b);
  const f = b.sex === "female";
  const rank = w.boxers.filter((x) => x.weightClass === b.weightClass && x.sex === b.sex && x.active && x.rating > b.rating).length + 1;
  const division = divisionLabel(b.weightClass, b.sex, t).toLowerCase();
  const parts: string[] = [];
  const intro = { name: t.name(b.name), nick: b.nickname ? ` “${t.name(b.nickname)}”` : "", division, country: countryName(b.country, t.locale), record: recordStr(b), kos: koView(b).kos, pct: Math.round(koView(b).rate * 100) };
  // a fact the data does not have is left out of the sentence, not guessed
  // (so is the country: a fighter stored as "Unknown" is never "from Unknown")
  // a career held only in part whose knockouts the supplier does not give: the sentence says the record and no knockout count (one counted from the fights held is not the career's)
  if (knockouts(b) !== null)
    parts.push(!hasCountry(b.country) ? (b.age !== null && b.stance ? t("{name}{nick} is a {age}-year-old {stance} {division}, {record} with {kos} knockouts ({pct}% of wins).", { ...intro, age: b.age, stance: t(b.stance).toLowerCase() })
      : b.age !== null ? t("{name}{nick} is a {age}-year-old {division}, {record} with {kos} knockouts ({pct}% of wins).", { ...intro, age: b.age })
      : b.stance ? t("{name}{nick} is a {stance} {division}, {record} with {kos} knockouts ({pct}% of wins).", { ...intro, stance: t(b.stance).toLowerCase() })
      : t("{name}{nick} is a {division}, {record} with {kos} knockouts ({pct}% of wins).", intro))
      : b.age !== null && b.stance ? t("{name}{nick} is a {age}-year-old {stance} {division} from {country}, {record} with {kos} knockouts ({pct}% of wins).", { ...intro, age: b.age, stance: t(b.stance).toLowerCase() })
      : b.age !== null ? t("{name}{nick} is a {age}-year-old {division} from {country}, {record} with {kos} knockouts ({pct}% of wins).", { ...intro, age: b.age })
      : b.stance ? t("{name}{nick} is a {stance} {division} from {country}, {record} with {kos} knockouts ({pct}% of wins).", { ...intro, stance: t(b.stance).toLowerCase() })
      : t("{name}{nick} is a {division} from {country}, {record} with {kos} knockouts ({pct}% of wins).", intro));
  else
    parts.push(!hasCountry(b.country) ? (b.age !== null && b.stance ? t("{name}{nick} is a {age}-year-old {stance} {division}, {record}.", { ...intro, age: b.age, stance: t(b.stance).toLowerCase() })
      : b.age !== null ? t("{name}{nick} is a {age}-year-old {division}, {record}.", { ...intro, age: b.age })
      : b.stance ? t("{name}{nick} is a {stance} {division}, {record}.", { ...intro, stance: t(b.stance).toLowerCase() })
      : t("{name}{nick} is a {division}, {record}.", intro))
      : b.age !== null && b.stance ? t("{name}{nick} is a {age}-year-old {stance} {division} from {country}, {record}.", { ...intro, age: b.age, stance: t(b.stance).toLowerCase() })
      : b.age !== null ? t("{name}{nick} is a {age}-year-old {division} from {country}, {record}.", { ...intro, age: b.age })
      : b.stance ? t("{name}{nick} is a {stance} {division} from {country}, {record}.", { ...intro, stance: t(b.stance).toLowerCase() })
      : t("{name}{nick} is a {division} from {country}, {record}.", intro));
  parts.push(t("Style: {style}. {description}", { style: t(a), description: t(STYLE_TEXT[a][f ? 1 : 0]) }));
  const streak = b.streak.type === "W" && b.streak.count >= 3
    ? " " + (f ? t("She arrives on a {n}-fight win streak.", { n: b.streak.count }) : t("He arrives on a {n}-fight win streak.", { n: b.streak.count }))
    : b.streak.type === "L" && b.streak.count >= 2 ? " " + (f ? t("She has lost her last {n} and needs a response.", { n: b.streak.count }) : t("He has lost his last {n} and needs a response.", { n: b.streak.count })) : "";
  parts.push(t("Rated {elo} Elo, currently #{rank} among all {division} fighters in the database.{streak}", { elo: Math.round(b.rating), rank, division, streak }));
  const rh = b.reachCm !== null && b.heightCm !== null ? b.reachCm - b.heightCm : null;
  if (rh !== null && rh >= 5) parts.push(f ? t("A {cm}cm reach-over-height advantage gives her a natural jab.", { cm: rh }) : t("A {cm}cm reach-over-height advantage gives him a natural jab.", { cm: rh }));
  // the career's losses and stoppages, as the page shows them; none when the supplier does not say how often a career held in part was stopped
  const kv = knockouts(b), losses = careerView(b).losses;
  if (kv && kv.stopped !== null && losses && kv.stopped / losses >= 0.6) parts.push(f ? t("Concern: most of her defeats came by stoppage.") : t("Concern: most of his defeats came by stoppage."));
  return parts.join(" ");
}

export async function scoutingReport(b: BoxerFull, w: World, t: T = tEn, client?: string) {
  const key = `${b.slug}|${w.today}|${t.locale}`;
  const cached = reportCache.get(key);
  if (cached) return cached;
  let result = { text: rulesReport(b, w, t), source: "rules" as "ai" | "rules" };
  let cacheable = true;
  if (hasKey()) {
    try {
      const recent = (w.boutsByBoxer.get(b.id) ?? []).filter((x) => !x.upcoming && x.method).slice(-6).map((x) => {
        const opp = x.redId === b.id ? x.blueName : x.redName;
        const r = x.winnerId === null ? "D" : x.winnerId === b.id ? "W" : "L";
        return `${r} ${x.method}${x.endRound ? " R" + x.endRound : ""} vs ${t.name(opp)}`;
      });
      const facts = `${t.name(b.name)} (${b.nickname ? t.name(b.nickname) : "no nickname"}), ${b.sex}, ${b.age ?? "age unknown"}, ${b.country}, ${b.stance ?? "stance unknown"}, ${b.weightClass}, ${b.heightCm === null ? "height unknown" : b.heightCm + "cm"}/${b.reachCm === null ? "reach unknown" : b.reachCm + "cm reach"}, record ${recordStr(b)}, ${koView(b).kos} KOs, ${koView(b).stopped ?? b.koLosses} KO losses, Elo ${Math.round(b.rating)}, style archetype ${archetype(b)}, avg fight length ${b.avgRounds.toFixed(1)} rounds. Last fights: ${recent.join("; ")}.`;
      const language = t.locale === "ar" ? " Write in clear Modern Standard Arabic, the way a Saudi sports desk would; keep fighter names exactly as given in the facts and write numbers with Western digits (0-9)." : "";
      const text = await claude(
        `You are a boxing analyst writing a short scouting report (90-130 words, 2 paragraphs) for a stats site. Use ONLY the facts supplied; do not invent opponents, titles, or biography, and do not guess anything marked unknown. Note that this is a fictional demo dataset only if asked. Plain text, no headings.${language}`,
        facts, 400, client,
      );
      result = { text: text.trim(), source: "ai" };
    } catch (e) { if (notRemembered(e)) cacheable = false; /* keep rules; a refused or failed call is not remembered */ }
  }
  if (cacheable) reportCache.set(key, result);
  return result;
}

export function matchupBlurb(a: BoxerFull, b: BoxerFull, t: T = tEn): string {
  const p = predict(a, b, t);
  const fav = p.pA >= p.pB ? a : b;
  const pf = Math.max(p.pA, p.pB);
  return t("{confidence}: {name} {pct}%. {ending}", { confidence: t(p.confidence), name: t.name(fav.name), pct: Math.round(pf * 100), ending: p.koProb > 0.5 ? t("Expect a stoppage.") : t("Likely goes the distance.") });
}

/**
 * Round 247 (the owner's option 2, 2026-12-24): Japanese names spelled more than one way. Japanese pages write long vowels three ways (Ōhashi, Ohashi,
 * Ohhashi or Ohashi; Ohshima, Oshima; Yuuki, Yuki) and some write "jy" for "j" (Jyunya). `romaKey` folds those spellings together; it is only used as a
 * second try after the exact comparison fails, so a name like "John" is never read as "Jon" where the exact one fits.
 * `kanaToRomaji` reads a name written in kana (いしい たけし) in Hepburn ("ishii takeshi"), for pages that give a fighter's name only in Japanese.
 */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/['’‘`]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

export function romaKey(name: string): string {
  return fold(name).split(" ").map((w) => w
    .replace(/jy/g, "j")
    .replace(/oh(?=[^aeiou]|$)/g, "o")
    .replace(/ou(?![aeiou])/g, "o").replace(/oo/g, "o").replace(/uu/g, "u").replace(/ii$/g, "i")).join(" ");
}

/** A fighter's name for matching a row under the same name ("Jesse Hart Jr." and "Jesse Hart" are one). Only where something else (the title and the day) also has to agree. */
export const rowNameKey = (name: string): string => romaKey(name).replace(/ (?:jr|sr|i+)$/, "");

const KANA: Record<string, string> = {
  あ: "a", い: "i", う: "u", え: "e", お: "o", か: "ka", き: "ki", く: "ku", け: "ke", こ: "ko", さ: "sa", し: "shi", す: "su", せ: "se", そ: "so",
  た: "ta", ち: "chi", つ: "tsu", て: "te", と: "to", な: "na", に: "ni", ぬ: "nu", ね: "ne", の: "no", は: "ha", ひ: "hi", ふ: "fu", へ: "he", ほ: "ho",
  ま: "ma", み: "mi", む: "mu", め: "me", も: "mo", や: "ya", ゆ: "yu", よ: "yo", ら: "ra", り: "ri", る: "ru", れ: "re", ろ: "ro", わ: "wa", を: "o", ん: "n",
  が: "ga", ぎ: "gi", ぐ: "gu", げ: "ge", ご: "go", ざ: "za", じ: "ji", ず: "zu", ぜ: "ze", ぞ: "zo", だ: "da", ぢ: "ji", づ: "zu", で: "de", ど: "do",
  ば: "ba", び: "bi", ぶ: "bu", べ: "be", ぼ: "bo", ぱ: "pa", ぴ: "pi", ぷ: "pu", ぺ: "pe", ぽ: "po",
};
const SMALL: Record<string, string> = { ゃ: "ya", ゅ: "yu", ょ: "yo" };

/** Hiragana or katakana to Hepburn romaji, word by word; null if anything else is in it (kanji, Latin letters). */
export function kanaToRomaji(kana: string): string | null {
  const hira = kana.normalize("NFKC").replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/ー/g, "-");
  const words: string[] = [];
  for (const w of hira.trim().split(/[\s\u3000・]+/)) {
    let out = "", double = false;
    for (let i = 0; i < w.length; i++) {
      const c = w[i], next = w[i + 1];
      if (c === "っ") { double = true; continue; }
      if (c === "-") { out += out.at(-1) ?? ""; continue; }
      let r = KANA[c];
      if (!r) return null;
      // き+ょ = kyo; し+ょ = sho, ち+ょ = cho, じ+ょ = jo (the y is dropped after sh, ch and j)
      if (next && SMALL[next]) { r = r.slice(0, -1) + (/^(shi|chi|ji)$/.test(r) ? SMALL[next].slice(1) : SMALL[next]); i++; }
      if (double) { r = (r.startsWith("ch") ? "t" : r[0]) + r; double = false; }
      out += r;
    }
    if (out) words.push(out);
  }
  return words.length ? words.join(" ") : null;
}

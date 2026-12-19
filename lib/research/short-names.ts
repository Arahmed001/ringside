/** Short forms of first names (round 214, used by the research matcher; round 217, by the prose weigh-in reader too). */
/**
 * Short forms of a first name that are the same person ("Dave Allen" in the database, "David Allen" on the page). Only the first name is folded, and a match
 * still needs the same surname (and, wherever a bout is matched, the right opponent within days). Round 214.
 */
const SHORT: Record<string, string> = Object.fromEntries(([
  ["david", "dave"], ["michael", "mike"], ["joseph", "joe"], ["alexander", "alex"], ["anthony", "tony"], ["christopher", "chris"], ["nicholas", "nick"],
  ["matthew", "matt"], ["daniel", "danny", "dan"], ["james", "jim", "jimmy", "jamie"], ["robert", "rob", "robbie", "bob", "bobby"], ["samuel", "sam", "sammy"],
  ["benjamin", "ben"], ["thomas", "tom", "tommy"], ["william", "will", "billy", "bill", "willy"], ["jacob", "jake"], ["joshua", "josh"], ["zachary", "zach", "zack"],
  ["abraham", "abe"], ["edward", "eddie", "ed"], ["steven", "steve"], ["stephen", "steve"], ["andrew", "andy"], ["peter", "pete"], ["richard", "rick", "ricky", "rich"],
  ["frederick", "fred", "freddie"], ["jonathan", "jon", "jonny"], ["kenneth", "ken", "kenny"], ["timothy", "tim"], ["patrick", "pat", "paddy"],
  ["gregory", "greg"], ["jeffrey", "jeff"], ["lawrence", "larry"], ["leonard", "len", "lenny"], ["raymond", "ray"], ["ronald", "ron", "ronnie"], ["donald", "don", "donnie"],
  ["gerald", "gerry", "jerry"], ["charles", "charlie", "chuck"],
] as string[][]).flatMap(([full, ...shorts]) => shorts.map((sh) => [sh, full])));
export const firstOf = (w: string) => SHORT[w] ?? w;

/**
 * Nationality words and short forms to the country the site names: "Mexican" and "USA" to Mexico and the United States. Ask reads questions with it
 * ("Mexican southpaws"); the English, Scottish and Welsh are the United Kingdom there, as a question means them. A fighter's own country keeps the
 * home nations: see `nationalityWord` in lib/fighter-places.ts.
 */
export const COUNTRY_ALIASES: Record<string, string> = {
  american: "United States", usa: "United States", us: "United States", mexican: "Mexico", british: "United Kingdom", uk: "United Kingdom",
  english: "United Kingdom", japanese: "Japan", ukrainian: "Ukraine", filipino: "Philippines", nigerian: "Nigeria", argentine: "Argentina",
  argentinian: "Argentina", saudi: "Saudi Arabia", german: "Germany",
  brazilian: "Brazil", spanish: "Spain", french: "France", italian: "Italy", canadian: "Canada", australian: "Australia", cuban: "Cuba", russian: "Russia",
  polish: "Poland", irish: "Ireland", ghanaian: "Ghana", kazakh: "Kazakhstan", thai: "Thailand", korean: "South Korea", chinese: "China",
  "south african": "South Africa", colombian: "Colombia", venezuelan: "Venezuela", dominican: "Dominican Republic", "puerto rican": "Puerto Rico",
  panamanian: "Panama", peruvian: "Peru", ecuadorian: "Ecuador", armenian: "Armenia", georgian: "Georgia", belarusian: "Belarus", uzbek: "Uzbekistan",
  turkish: "Turkey", egyptian: "Egypt", moroccan: "Morocco", kenyan: "Kenya", ugandan: "Uganda", tanzanian: "Tanzania", emirati: "United Arab Emirates",
  scottish: "United Kingdom", welsh: "United Kingdom", indian: "India", indonesian: "Indonesia", vietnamese: "Vietnam", nicaraguan: "Nicaragua", chilean: "Chile",
  bulgarian: "Bulgaria", hungarian: "Hungary", romanian: "Romania", serbian: "Serbia", croatian: "Croatia", swedish: "Sweden", danish: "Denmark", dutch: "Netherlands",
};

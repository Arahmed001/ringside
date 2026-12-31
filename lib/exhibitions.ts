/**
 * Bouts that were billed as exhibitions: no official result, not in either fighter's professional record. The supplier lists them as ordinary
 * fights (a knockout win in a three-round "bout"), which put Floyd Mayweather's held record three wins above his real fifty. The list is
 * curated by hand from the events' own billing, each entry a date and the two fighters' names; a bout that matches is shown as an exhibition,
 * has no winner and stays out of every record and rating. Add a line here when a new one turns up.
 * Round 325: the bouts that a fighter's own Wikipedia article gives in its exhibition (or modified-rules) table, found by matching every linked article
 * against the held bouts. Two rest on more than that. Johnson v Datsik is an exhibition in Johnson's article and a professional bout in Datsik's:
 * Johnson's supplier total equals his record without it. Masternak v Barczynski (three rounds, on a mixed show) is in no table of Masternak's
 * article, whose professional record covers the date.
 */
const EXHIBITIONS: [string, string, string][] = [
  ["2018-12-31", "Floyd Mayweather", "Tenshin Nasukawa"],
  ["2020-11-28", "Mike Tyson", "Roy Jones Jr"],
  ["2021-06-06", "Floyd Mayweather", "Logan Paul"],
  ["2022-05-21", "Floyd Mayweather", "Don Moore"],
  ["2022-09-25", "Floyd Mayweather", "Mikuru Asakura"],
  ["2022-11-13", "Floyd Mayweather", "Oladeji Olatunji"],
  ["2022-12-11", "Manny Pacquiao", "DK Yoo"],
  ["2024-08-24", "Floyd Mayweather", "John Gotti III"],
  // round 325
  ["2021-01-16", "Thor Bjornsson", "Steven Ward"],
  ["2021-04-30", "Mateusz Masternak", "Bartosz Barczyński"],
  ["2021-05-28", "Thor Bjornsson", "Simon Vallily"],
  ["2021-06-11", "Marco Antonio Barrera", "Jesús Soto Karass"],
  ["2021-09-11", "David Haye", "Joe Fournier"],
  ["2021-09-11", "Evander Holyfield", "Vitor Belfort"],
  ["2021-11-20", "Marco Antonio Barrera", "Daniel Ponce de León"],
  ["2022-03-18", "Sergei Kharitonov", "Malik Scott"],
  ["2022-11-12", "Ricky Hatton", "Marco Antonio Barrera"],
  ["2022-12-16", "Vyacheslav Datsik", "Pavel Shulsky"],
  ["2023-03-31", "Kevin Johnson", "Vyacheslav Datsik"],
  ["2024-04-14", "Artem Suslenkov", "Michael Hunter"],
  ["2024-08-24", "Victor Ortiz", "Rodrigo Coria"],
  ["2024-09-14", "Adrian Błeszyński", "Krzysztof Włodarczyk"],
  ["2024-12-27", "Lukas Fajk", "Mariusz Wach"],
  ["2025-05-24", "Mariusz Wach", "Ryszard Raszkiewicz"],
  ["2025-09-06", "Roberto Soldić", "Tomasz Adamek"],
  ["2025-09-27", "Acelino Freitas", "Wanderlei Silva"],
  ["2026-06-13", "Tommy Fury", "Eddie Hall"],
];

const fold = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/ł/g, "l").replace(/[^a-z0-9]+/g, " ").trim();
const KEYS = new Set(EXHIBITIONS.map(([d, a, b]) => `${d}|${[fold(a), fold(b)].sort().join("|")}`));

/** Whether the bout on this date between these two fighters was an exhibition. */
export const isExhibition = (date: string, a: string, b: string): boolean => KEYS.has(`${date}|${[fold(a), fold(b)].sort().join("|")}`);

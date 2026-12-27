/** Two names that share a word of four letters or more, accents folded ("Jorge Garcia" and "Jorge García Pérez"). Round 278; its own file in 279. */
const words = (name: string) => new Set(name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4));
export function namesShareWord(x: string, y: string): boolean { const a = words(x); for (const w of words(y)) if (a.has(w)) return true; return false; }

/**
 * Finding words the way people type them, for Find in a document and the search inside all documents. Case, accents and the
 * width of a character do not matter, and any run of spaces or line breaks equals one space. In Arabic neither do the short
 * vowels, the tatweel, or which form of alef, yaa and taa marbuta is written, and Arabic digits equal 0 to 9.
 */
export interface FoldedText {
  folded: string;
  /** For each character of `folded`, where the character it came from starts in the original; then the original's length. */
  map: number[];
}
/** A match's place in the original text: `text.slice(start, end)`. */
export interface TextMatch { start: number; end: number }

/** Marks that sit on a letter in Latin, Greek, Cyrillic, Hebrew and Arabic. Other scripts write vowels as marks, and keep them. */
const marks = /[\u0300-\u036f\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06dc\u06df-\u06e4\u06e7\u06e8\u06ea-\u06ed\u08d3-\u08e1\u08e3-\u08ff]/;
/** Characters without a shape of their own: soft hyphen, zero-width characters, direction marks, and the Arabic tatweel. */
const invisible = /[\u00ad\u0640\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
const space = /\s/;
/** Hyphens, dashes and the minus sign, typed as one key. */
const dash = /[\u2010-\u2015\u2212]/;
/** Letters and quotes that count as one another and that Unicode's own decomposition keeps apart. */
const same: Record<string, string> = {
  '\u0671': '\u0627', '\u0649': '\u064a', '\u06cc': '\u064a', '\u0629': '\u0647', '\u06a9': '\u0643',
  'ß': 'ss', 'ς': 'σ', 'ı': 'i', 'ø': 'o', 'đ': 'd', 'ł': 'l', 'æ': 'ae', 'œ': 'oe',
  '\u2018': "'", '\u2019': "'", '\u02bc': "'", '\u201c': '"', '\u201d': '"', '\u201e': '"',
};

/** One character in its folded form: nothing for a mark, sometimes two characters (the ligature fi, or ß). */
function fold(character: string) {
  let result = '';
  for (const part of character.toLowerCase().normalize('NFKD')) {
    if (marks.test(part) || invisible.test(part)) continue;
    const code = part.codePointAt(0)!;
    if (code >= 0x660 && code <= 0x669) result += String(code - 0x660);
    else if (code >= 0x6f0 && code <= 0x6f9) result += String(code - 0x6f0);
    else result += dash.test(part) ? '-' : same[part] ?? part;
  }
  return result;
}

const cache = new Map<string, string>();
/** Text repeats a few hundred characters, so each is worked out once. */
function foldOnce(character: string) {
  let folded = cache.get(character);
  if (folded === undefined) {
    if (cache.size > 5000) cache.clear();
    cache.set(character, folded = fold(character));
  }
  return folded;
}

export function foldText(text: string): FoldedText {
  let folded = '';
  const map: number[] = [];
  let index = 0;
  // Remembered, not read from the end of `folded`: that would copy the whole text again for every space.
  let afterSpace = false;
  for (const character of text) {
    if (space.test(character)) {
      if (!afterSpace) { folded += ' '; map.push(index); }
      afterSpace = true;
    } else {
      const part = foldOnce(character);
      folded += part;
      for (let count = 0; count < part.length; count++) map.push(index);
      // A mark or a direction sign between two spaces leaves them one.
      if (part) afterSpace = false;
    }
    index += character.length;
  }
  map.push(text.length);
  return { folded, map };
}

/** Every place `query` stands in `text`, in order and without overlaps. Nothing for a query that is only spaces or marks. */
export function findMatches(text: string | FoldedText, query: string): TextMatch[] {
  const wanted = foldText(query).folded.trim();
  if (!wanted) return [];
  const { folded, map } = typeof text === 'string' ? foldText(text) : text;
  const matches: TextMatch[] = [];
  for (let at = folded.indexOf(wanted); at !== -1; at = folded.indexOf(wanted, at + wanted.length)) {
    const last = at + wanted.length - 1;
    // The marks after the last letter belong to it. A character that folds to two (a ligature) is taken whole.
    let next = last + 1;
    while (map[next] === map[last]) next++;
    matches.push({ start: map[at], end: map[next] });
  }
  return matches;
}

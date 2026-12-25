/** The opening words of a text, to name it by. */
export function textExcerpt(text: string, limit = 60) {
  const value = text.replace(/\s+/g, ' ').trim();
  if (value.length <= limit) return value;
  const cut = value.slice(0, limit);
  const space = cut.lastIndexOf(' ');
  return `${(space > limit * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:\u2013\u2014-]+$/u, '')}…`;
}

const rightToLeft = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;

/** A text of the document, named in a sentence of the app. Arabic is kept apart from the marks around it, or two in a row would stand in the wrong order. */
export function quotedText(text: string) {
  const part = textExcerpt(text, 40);
  return `“${rightToLeft.test(part) ? `\u2068${part}\u2069` : part}”`;
}

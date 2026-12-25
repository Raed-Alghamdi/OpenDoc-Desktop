import type { TextTarget } from './selection';
import type { RenderArtifact } from './types';

/** One run of a document's words: a text field, or a block that has none. */
export interface DocumentText {
  /** Names the same words in a later render: the text target, or the block. */
  key: string;
  blockId: string;
  text: string;
  target?: TextTarget;
  /** Where the text starts. */
  page: number;
}

/**
 * A page number as a text written into a design holds it, before the layout puts the number there. Nobody sees these on a page,
 * so they are not words of the document. Blanked, not cut: the positions of the words around them stay.
 */
const pageTokens = /\{\{(?:pageNumber|totalPages)\}\}|[\u0002\u0003]/g;
/** The text without them; empty where nothing but them and punctuation was there. */
function words(text: string) {
  const blanked = text.replace(pageTokens, token => ' '.repeat(token.length));
  return blanked === text || /[\p{L}\p{N}]/u.test(blanked) ? blanked : '';
}

/**
 * The words of a rendered document, for Find in a document and for the search inside all documents: they read the same runs, so
 * the bar finds what the search counted. They come from the render's own data, not from what has been drawn. The text of a block
 * is the text of its fields (the authored words, without the line breaks and hyphens the layout added); a block that has none
 * gives its own text. A block's children carry their own text, so nothing is counted twice.
 */
export function documentTexts(artifact: RenderArtifact): DocumentText[] {
  const texts: DocumentText[] = [];
  const written = new Set<string>();
  const pageOf = new Map<string, number>();
  artifact.pages.forEach((page, index) => { for (const { id } of page.fragments) if (!pageOf.has(id)) pageOf.set(id, index + 1); });
  for (const target of artifact.textTargets ?? []) {
    written.add(target.blockId);
    // The layout cannot name the lines of some text, such as words a style sets in capitals: its block places it then.
    // Text whose block is on no page cannot be shown, so it is not there to be found.
    const page = target.lines[0]?.page ?? pageOf.get(target.blockId);
    const text = words(target.text);
    if (page && text) texts.push({ key: `text:${target.id}`, blockId: target.blockId, text, target, page });
  }
  for (const [id, block] of Object.entries(artifact.blocks)) {
    const page = pageOf.get(id);
    const text = block.text && words(block.text);
    if (text && page && !written.has(id)) texts.push({ key: `block:${id}`, blockId: id, text, page });
  }
  return texts;
}

/** The layout's lines that hold part of a range of a text target. A repeated table header has a copy on each of its pages. */
export function linesFor(target: TextTarget, start: number, end: number) {
  return target.lines.filter(line => line.start < end && line.end > start);
}

/** The first page a range of a text is seen on, as far as the layout says. */
export function pageOfRange({ target, page }: DocumentText, start: number, end: number) {
  return (target && (linesFor(target, start, end)[0] ?? target.lines.at(-1))?.page) || page;
}

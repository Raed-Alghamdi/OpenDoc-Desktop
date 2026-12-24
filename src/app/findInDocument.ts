/** Find in a document: where a query stands in the whole render. What there is to look through is in shared/documentText.ts. */
import { documentTexts, linesFor, pageOfRange, type DocumentText } from '../shared/documentText';
import { findMatches, foldText, type FoldedText } from '../shared/textMatch';
import type { RenderArtifact } from '../shared/types';

export interface FindUnit extends DocumentText { folded: FoldedText }
/** A match: `unit.text.slice(start, end)`, first seen on `page`. */
export interface FindMatch { unit: FindUnit; start: number; end: number; page: number }
/** In the page's own points, from its top left corner. */
export interface FindBox { x: number; y: number; width: number; height: number }

export function findUnits(artifact: RenderArtifact): FindUnit[] {
  return documentTexts(artifact).map(unit => ({ ...unit, folded: foldText(unit.text) }));
}

/** Every match, by page, and within a page in the order the document was written, which follows its columns. */
export function findInUnits(units: FindUnit[], query: string): FindMatch[] {
  const matches: FindMatch[] = [];
  for (const unit of units) for (const { start, end } of findMatches(unit.folded, query)) matches.push({ unit, start, end, page: pageOfRange(unit, start, end) });
  return matches.sort((a, b) => a.page - b.page);
}

/** Where the reader is in the matches: a match of an earlier list, or only the page to look from. */
export interface FindPosition { key?: string; start?: number; page: number }

/**
 * The current match: the same words as before, else the nearest one left in the same text (the document changed under it, or
 * the query grew), else the first on or after the page, wrapping to the first. -1 without matches.
 */
export function currentMatch(matches: FindMatch[], position: FindPosition) {
  if (!matches.length) return -1;
  let nearest = -1;
  if (position.key !== undefined) matches.forEach((match, index) => {
    if (match.unit.key !== position.key) return;
    if (nearest < 0 || Math.abs(match.start - position.start!) < Math.abs(matches[nearest].start - position.start!)) nearest = index;
  });
  if (nearest >= 0) return nearest;
  return Math.max(0, matches.findIndex(match => match.page >= position.page));
}

/** Where a match stands on a page, as far as the layout says: its lines there, or its block. */
export function layoutBoxes(artifact: RenderArtifact, match: FindMatch, page: number): FindBox[] {
  const lines = match.unit.target ? linesFor(match.unit.target, match.start, match.end) : [];
  if (lines.length) return lines.filter(line => line.page === page && line.width > 0 && line.height > 0).map(({ x, y, width, height }) => ({ x, y, width, height }));
  return (artifact.pages[page - 1]?.fragments ?? []).filter(fragment => fragment.id === match.unit.blockId)
    .map(({ x, y, width, height }) => ({ x, y, width, height }));
}

/**
 * Where a match stands in the drawn text of its own line, when the drawn text cannot be proved against the layout: the PDF
 * can hand a right-to-left line over with its full stop at the other end. The words are still in order, so the second
 * place in the line is the second place in the drawn text. Nothing when the two do not have the same number of them.
 */
export function sameOccurrence(line: string, start: number, end: number, drawn: string) {
  const query = line.slice(start, end);
  const inLine = findMatches(line, query), inDrawn = findMatches(drawn, query);
  const index = inLine.findIndex(match => match.start === start);
  return index >= 0 && inLine.length === inDrawn.length ? inDrawn[index] : undefined;
}

/** The pages a match is painted on. */
export function matchPages(match: FindMatch) {
  const pages = match.unit.target ? [...new Set(linesFor(match.unit.target, match.start, match.end).map(line => line.page))] : [];
  return pages.length ? pages : [match.page];
}

/** Whether what the text layer proved covers every visible character of the match's lines on a page. */
export function coversMatch(match: FindMatch, page: number, proven: { start: number; end: number }[]) {
  const target = match.unit.target;
  if (!target) return false;
  return linesFor(target, match.start, match.end).filter(line => line.page === page).every(line => {
    for (let at = Math.max(match.start, line.start); at < Math.min(match.end, line.end); at++) {
      if (!/\s/.test(match.unit.text[at]) && !proven.some(range => range.start <= at && at < range.end)) return false;
    }
    return true;
  });
}

export function matchLabel(query: string, current: number, total: number) {
  if (!foldText(query).folded.trim()) return '';
  return total ? `${current + 1} of ${total}` : 'No matches';
}

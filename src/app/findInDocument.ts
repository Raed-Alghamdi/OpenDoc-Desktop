/**
 * Find in a document: where a query stands in the whole render, from the render's own data rather than from what has been drawn.
 * The text of a block is the text of its text targets (the authored words, without the line breaks and hyphens the layout added);
 * a block that has none gives its own text. A block's children carry their own text, so nothing is counted twice.
 */
import { findMatches, foldText, type FoldedText } from '../shared/textMatch';
import type { RenderArtifact } from '../shared/types';
import type { TextTarget } from '../shared/selection';

export interface FindUnit {
  /** Names the same words in a later render: the text target, or the block. */
  key: string;
  blockId: string;
  text: string;
  folded: FoldedText;
  target?: TextTarget;
  /** The page of a block without text targets. */
  page: number;
}
/** A match: `unit.text.slice(start, end)`, first seen on `page`. */
export interface FindMatch { unit: FindUnit; start: number; end: number; page: number }
/** In the page's own points, from its top left corner. */
export interface FindBox { x: number; y: number; width: number; height: number }

export function findUnits(artifact: RenderArtifact): FindUnit[] {
  const units: FindUnit[] = [];
  const written = new Set<string>();
  const pageOf = new Map<string, number>();
  artifact.pages.forEach((page, index) => { for (const fragment of page.fragments) if (!pageOf.has(fragment.id)) pageOf.set(fragment.id, index + 1); });
  for (const target of artifact.textTargets ?? []) {
    written.add(target.blockId);
    // The layout cannot name the lines of some text, such as words a style sets in capitals: its block places it then.
    // Text whose block is on no page cannot be shown, so it is not a match.
    const page = target.lines[0]?.page ?? pageOf.get(target.blockId);
    if (page) units.push({ key: `text:${target.id}`, blockId: target.blockId, text: target.text, folded: foldText(target.text), target, page });
  }
  for (const block of Object.values(artifact.blocks)) {
    const page = pageOf.get(block.id);
    if (!block.text || written.has(block.id) || !page) continue;
    units.push({ key: `block:${block.id}`, blockId: block.id, text: block.text, folded: foldText(block.text), page });
  }
  return units;
}

/** The layout's lines that hold part of a range of a text target. A repeated table header has a copy on each of its pages. */
export function linesFor(target: TextTarget, start: number, end: number) {
  return target.lines.filter(line => line.start < end && line.end > start);
}

/** Every match, by page, and within a page in the order the document was written, which follows its columns. */
export function findInUnits(units: FindUnit[], query: string): FindMatch[] {
  const matches: FindMatch[] = [];
  for (const unit of units) for (const { start, end } of findMatches(unit.folded, query)) {
    const page = (unit.target && (linesFor(unit.target, start, end)[0] ?? unit.target.lines.at(-1))?.page) || unit.page;
    matches.push({ unit, start, end, page });
  }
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

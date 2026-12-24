import { useLayoutEffect, useRef, type RefObject } from 'react';

// The reading place while the pages change size (zoom, the window, the side panel): without this the scroll position
// stays a number of pixels, which is another page once the pages are larger or smaller.

/** How far below the top of the view the page box reads which page it is on. */
const line = 20;

interface Place {
  /** The top of the document stays the top. */
  top: boolean;
  sheet: number;
  /** From the top of the page down to the line: a part of the page, or pixels above it, where nothing grows with the page. */
  part: number;
  above: number;
  /** The part of the page's width in the middle of the view. Pages that fit the view are always in its middle. */
  across: number;
}

/** Where a view stood when it scrolled last, and how tall it was then. */
const stood = new WeakMap<HTMLElement, { top: number; height: number }>();

/** Where the view stands. Near the end the browser moves a view that grows taller up, before the pages get their new size: then it is where it stood. */
function stands(view: HTMLElement) {
  const last = stood.get(view), now = { top: view.scrollTop, height: view.clientHeight };
  return last && now.height > last.height && now.top < last.top && now.top + now.height >= view.scrollHeight - 2 ? last : now;
}

function read(view: HTMLElement, fits: boolean): Place | null {
  const sheets = view.querySelectorAll<HTMLElement>('[data-sheet]');
  if (!sheets.length) return null;
  const { top, height } = stands(view);
  const box = view.getBoundingClientRect(), at = box.top + line + top - view.scrollTop;
  const end = top > 0 && top + height >= view.scrollHeight - 2;
  // The sheet the page box names: the last one at the end, else the first that reaches below the line.
  let low = end ? sheets.length - 1 : 0, high = sheets.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (sheets[middle].getBoundingClientRect().bottom < at) low = middle + 1;
    else high = middle;
  }
  const paper = sheets[low].querySelector('.pdf-page')!.getBoundingClientRect();
  // No higher than the sheet's own label: between two sheets, and at the end, the line can be far above the page named.
  const down = Math.max(at - paper.top, sheets[low].getBoundingClientRect().top - paper.top);
  return { top: top === 0, sheet: low, part: down > 0 ? Math.min(down, paper.height - 1) / paper.height : 0, above: Math.min(down, 0),
    across: fits ? .5 : (box.left + view.clientWidth / 2 - paper.left) / paper.width };
}

/** A place that a view could not be put to, because smaller pages end sooner, and where the view stands instead. */
const beyond = new WeakMap<HTMLElement, { place: Place; top: number; left: number }>();

function putBack(view: HTMLElement, place: Place) {
  const sheets = view.querySelectorAll('[data-sheet] .pdf-page');
  const paper = sheets[Math.min(place.sheet, sheets.length - 1)]?.getBoundingClientRect();
  if (!paper) return;
  const box = view.getBoundingClientRect();
  const left = view.scrollLeft + paper.left + place.across * paper.width - (box.left + view.clientWidth / 2);
  const top = place.top ? 0 : view.scrollTop + paper.top + place.part * paper.height + place.above - (box.top + line);
  view.scrollLeft = left;
  view.scrollTop = top;
  if (Math.abs(view.scrollTop - top) > 1 || Math.abs(view.scrollLeft - left) > 1) beyond.set(view, { place, top: view.scrollTop, left: view.scrollLeft });
  else beyond.delete(view);
  stood.set(view, { top: view.scrollTop, height: view.clientHeight });
}

/** The place the view could not reach, while it still stands where that left it. The browser moves it only when an end comes nearer. */
function unreached(view: HTMLElement) {
  const last = beyond.get(view);
  const still = (now: number, then: number, end: number) => Math.abs(now - then) < 1 || (now < then && now > end - 1);
  return last && still(view.scrollTop, last.top, view.scrollHeight - view.clientHeight)
    && still(view.scrollLeft, last.left, view.scrollWidth - view.clientWidth) ? last.place : null;
}

/** Call it when the view has scrolled: a place it could not reach is over once someone reads elsewhere, also if they come back to that end. */
export const readerScrolled = (view: HTMLElement) => { if (!unreached(view)) beyond.delete(view); stood.set(view, stands(view)); };

/** Call it for a move made on purpose, which counts also where the view cannot go any further. */
export const readerSent = (view: HTMLElement) => { beyond.delete(view); stood.delete(view); };

/**
 * Keeps the point of the page at the page box's line there when `size`, what the pages' width follows, changes: a chosen
 * zoom, or the width the pages get when they fit the view. Call it before anything else that scrolls in a layout effect,
 * so that a move made on purpose comes after and wins.
 */
export function useReaderPlace(view: RefObject<HTMLElement | null>, size: string | number) {
  const drawn = useRef(size);
  const held = useRef<Place | null>(null);
  // Read while rendering: the screen still has the old sizes, and every move made until now is in it. While scrolling only
  // the position is read, and nothing while typing.
  if (size !== drawn.current && view.current) held.current = unreached(view.current) ?? read(view.current, typeof drawn.current === 'number');
  useLayoutEffect(() => {
    drawn.current = size;
    if (held.current && view.current) putBack(view.current, held.current);
    held.current = null;
  }, [size]);
}

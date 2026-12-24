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
  /** The part of the page's width in the middle of the view. */
  across: number;
}

function read(view: HTMLElement): Place | null {
  const sheets = view.querySelectorAll<HTMLElement>('[data-sheet]');
  if (!sheets.length) return null;
  const box = view.getBoundingClientRect(), at = box.top + line;
  const end = view.scrollTop > 0 && view.scrollTop + view.clientHeight >= view.scrollHeight - 2;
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
  return { top: view.scrollTop === 0, sheet: low, part: down > 0 ? Math.min(down, paper.height - 1) / paper.height : 0, above: Math.min(down, 0),
    across: (box.left + view.clientWidth / 2 - paper.left) / paper.width };
}

function putBack(view: HTMLElement, place: Place) {
  const sheets = view.querySelectorAll('[data-sheet] .pdf-page');
  const paper = sheets[Math.min(place.sheet, sheets.length - 1)]?.getBoundingClientRect();
  if (!paper) return;
  const box = view.getBoundingClientRect();
  view.scrollLeft += paper.left + place.across * paper.width - (box.left + view.clientWidth / 2);
  view.scrollTop = place.top ? 0 : view.scrollTop + paper.top + place.part * paper.height + place.above - (box.top + line);
}

/**
 * Keeps the point of the page at the page box's line there when `size`, what the pages' width follows, changes. Call it
 * before anything else that scrolls in a layout effect, so that a move made on purpose comes after and wins.
 */
export function useReaderPlace(view: RefObject<HTMLElement | null>, size: string | number) {
  const drawn = useRef(size);
  const held = useRef<Place | null>(null);
  // Read while rendering: the screen still has the old sizes, and every move made until now is in it. Nothing is read
  // while scrolling or typing.
  if (size !== drawn.current && view.current) held.current = read(view.current);
  useLayoutEffect(() => {
    drawn.current = size;
    if (held.current && view.current) putBack(view.current, held.current);
    held.current = null;
  }, [size]);
}

/** Find in a document: the bar, the highlights on the drawn pages, and the reader's scroll to the current match. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { IconButton } from './ui';
import { Icon } from './ui/Icon';
import { coversMatch, currentMatch, findInUnits, findUnits, layoutBoxes, matchLabel, matchPages, sameOccurrence, type FindMatch, type FindPosition } from './findInDocument';
import { rangeWithinSpan } from './Pdf';
import { linesFor } from '../shared/documentText';
import { mapPdfTextSpans, pdfSpanRangeForSelection, type PdfSpanMapping } from './pdfSelection';
import { dialogOpen, usePageCommand } from './pageCommands';
import { desktopBridge } from './desktopBridge';
import { hashWith, splitHash } from './libraryFilters';
import { textLang, type Language } from '../shared/language';
import type { RenderArtifact } from '../shared/types';
import './find.css';

/** The last search, offered again in any document until the page is closed. */
let lastQuery = '';

/** A selection worth searching for: a few words, not a passage. */
function searchable(text: string | undefined) {
  const words = text?.trim() ?? '';
  return words.length <= 200 && !words.includes('\n') ? words : '';
}
function selectedWords() {
  const field = document.activeElement;
  if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
    return field.closest('.find-bar') ? '' : searchable(field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0));
  }
  return searchable(window.getSelection()?.toString());
}

const sheetPage = (scroll: HTMLElement, page: number) => scroll.querySelector<HTMLElement>(`[data-sheet="${page}"] .pdf-page`);

/** The layout's lines of a match on the screen, on every page it is painted on. */
function matchRects(scroll: HTMLElement, artifact: RenderArtifact, match: FindMatch) {
  return matchPages(match).flatMap(page => {
    const element = sheetPage(scroll, page);
    if (!element || !artifact.pages[page - 1]) return [];
    const at = element.getBoundingClientRect(), scale = at.width / artifact.pages[page - 1].width;
    return layoutBoxes(artifact, match, page).map(box => new DOMRect(at.left + box.x * scale, at.top + box.y * scale, box.width * scale, box.height * scale));
  });
}
function visibleArea(scroll: HTMLElement) {
  const area = scroll.getBoundingClientRect();
  const bar = scroll.parentElement?.querySelector('.find-bar')?.getBoundingClientRect();
  const bars = scroll.closest('.reader')?.querySelector('.reader-bars')?.getBoundingClientRect();
  return { left: area.left, right: area.left + scroll.clientWidth, top: (bar ? bar.bottom : area.top) + 4,
    bottom: Math.min(area.top + scroll.clientHeight, bars ? bars.top : Infinity) - 4 };
}
const seen = (rect: DOMRect, area: ReturnType<typeof visibleArea>) => rect.top >= area.top && rect.bottom <= area.bottom && rect.left >= area.left && rect.right <= area.right;

/** Scrolls only when the match is out of view, then puts it a third of the way down. */
function reveal(scroll: HTMLElement, artifact: RenderArtifact, match: FindMatch) {
  const area = visibleArea(scroll);
  const rects = matchRects(scroll, artifact, match);
  if (rects.some(rect => seen(rect, area))) return;
  const rect = rects[0] ?? sheetPage(scroll, match.page)?.getBoundingClientRect();
  if (!rect) return;
  scroll.scrollTop += rect.top - (area.top + (area.bottom - area.top) / 3);
  if (rect.left < area.left || rect.right > area.right) scroll.scrollLeft += rect.left - (area.left + 40);
}

let ruler: CanvasRenderingContext2D | null | undefined;
/**
 * Where some characters of a span stand. The text layer lays its spans out in a stand-in font and stretches each to its
 * true width, so a place inside one can be letters off. The page's own font, which PDF.js has loaded, gives the proportions.
 * Right-to-left text keeps the browser's answer: its letters change shape with their neighbours.
 */
function characterRects(span: HTMLElement, start: number, end: number): DOMRect[] {
  const range = rangeWithinSpan(span, start, end);
  if (!range) return [];
  const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
  const text = span.textContent ?? '', font = span.dataset.pdfFont;
  ruler ??= document.createElement('canvas').getContext('2d');
  if (rects.length !== 1 || !font || !ruler || /[\u0590-\u08ff\ufb1d-\ufeff]/.test(text)) return rects;
  ruler.font = `100px "${font}", sans-serif`;
  const whole = ruler.measureText(text).width;
  if (!whole) return rects;
  const box = span.getBoundingClientRect();
  const from = box.width * ruler.measureText(text.slice(0, start)).width / whole, to = box.width * ruler.measureText(text.slice(0, end)).width / whole;
  return [new DOMRect(box.left + from, rects[0].top, to - from, rects[0].height)];
}

/** The match's own characters on a line the proof failed for, found by their order in what draws it. */
function lineRects(spans: HTMLElement[], at: DOMRect, scale: number, match: FindMatch, page: number): DOMRect[] {
  const target = match.unit.target;
  const [line, ...others] = target ? linesFor(target, match.start, match.end).filter(line => line.page === page) : [];
  if (!target || !line || others.length || match.start < line.start || match.end > line.end) return [];
  const drawing = spans.map(span => ({ span, box: span.getBoundingClientRect() })).filter(({ box }) => {
    const middle = (box.top + box.height / 2 - at.top) / scale;
    return box.width > 0 && middle > line.y && middle < line.y + line.height;
  }).sort((a, b) => a.box.left - b.box.left).map(item => item.span);
  const text = target.text.slice(line.start, line.end);
  // A line of several pieces reads from the left only when it starts in Latin letters, as a line with an Arabic word does.
  if (drawing.length > 1 && !/^[^\p{L}]*\p{Script=Latin}/u.test(text)) return [];
  const found = sameOccurrence(text, match.start - line.start, match.end - line.start, drawing.map(span => span.textContent ?? '').join(''));
  if (!found) return [];
  let offset = 0;
  return drawing.flatMap(span => {
    const from = offset, length = (span.textContent ?? '').length;
    offset += length;
    return found.start < offset && found.end > from ? characterRects(span, Math.max(0, found.start - from), Math.min(length, found.end - from)) : [];
  });
}

const layers = new WeakMap<Element, { hash: string; width: number; mappings: (PdfSpanMapping | undefined)[] }>();

/**
 * Draws the matches on the pages whose text is drawn. Where the text layer proves which of its characters are the match, the
 * highlight follows them; where it cannot, the words are found by their order in their line; elsewhere (some justified lines)
 * it covers the layout's own lines, which never miss.
 */
function paint(layer: HTMLElement, artifact: RenderArtifact, byPage: Map<number, FindMatch[]>, current: FindMatch | undefined) {
  const origin = layer.getBoundingClientRect();
  // By place: two matches that could only be marked as their whole line must not paint it twice over its words.
  const marks = new Map<string, HTMLElement>();
  const sheets = layer.parentElement!;
  for (const sheet of sheets.querySelectorAll<HTMLElement>('[data-sheet]')) {
    const number = Number(sheet.dataset.sheet);
    const matches = byPage.get(number);
    const element = sheet.querySelector<HTMLElement>('.pdf-page');
    const spans = matches && element ? Array.from(element.querySelectorAll<HTMLElement>('.textLayer [data-pdf-text]')) : [];
    if (!matches || !element || !spans.length) continue;
    const at = element.getBoundingClientRect(), scale = at.width / artifact.pages[number - 1].width;
    let cached = layers.get(spans[0]);
    if (!cached || cached.hash !== artifact.hash || cached.width !== at.width) {
      cached = { hash: artifact.hash, width: at.width, mappings: mapPdfTextSpans(spans.map(span => {
        const rect = span.getBoundingClientRect();
        return { text: span.textContent ?? '', page: number, x: (rect.left - at.left) / scale, y: (rect.top - at.top) / scale, width: rect.width / scale, height: rect.height / scale };
      }), artifact.textTargets ?? []) };
      layers.set(spans[0], cached);
    }
    for (const match of matches) {
      const target = match.unit.target;
      const proven: { start: number; end: number }[] = [];
      const exact: DOMRect[] = [];
      if (target) spans.forEach((span, index) => {
        const mapping = cached!.mappings[index];
        const offsets = pdfSpanRangeForSelection(mapping, { blockId: target.blockId, targetId: target.id, start: match.start, end: match.end, page: number });
        const found = offsets ? characterRects(span, offsets.start, offsets.end) : [];
        if (!offsets || !found.length) return;
        for (let offset = offsets.start; offset < offsets.end; offset++) proven.push({ start: mapping!.starts[offset], end: mapping!.ends[offset] });
        exact.push(...found);
      });
      const whole = exact.length > 0 && coversMatch(match, number, proven);
      const near = whole ? [] : lineRects(spans, at, scale, match, number);
      const rects = whole ? exact : near.length ? near : layoutBoxes(artifact, match, number).map(box => new DOMRect(at.left + box.x * scale, at.top + box.y * scale, box.width * scale, box.height * scale));
      for (const rect of rects) {
        const place = [rect.left, rect.top, rect.width, rect.height].map(Math.round).join();
        const painted = marks.get(place);
        if (painted) { if (match === current) painted.classList.add('current'); continue; }
        const mark = document.createElement('div');
        mark.className = match === current ? 'find-mark current' : 'find-mark';
        mark.dataset.exact = String(whole || near.length > 0);
        Object.assign(mark.style, { left: `${rect.left - origin.left}px`, top: `${rect.top - origin.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
        marks.set(place, mark);
      }
    }
  }
  layer.replaceChildren(...marks.values());
}

interface FindOptions {
  id: string;
  artifact: RenderArtifact | undefined;
  /** True once the pages are on screen, so a match can be scrolled to. */
  ready: boolean;
  scroll: RefObject<HTMLDivElement | null>;
  /** The page being read. */
  page: number;
  goPage: (page: number) => void;
  /** The words selected on the page. */
  phrase: string | undefined;
  /** Escape belongs to the selection, editor or composer while there is one. */
  selectionActive: boolean;
  format: 'document' | 'presentation';
  language?: Language;
}

/** `marks` goes inside `.sheets`, and `bar` right after the pages' scroll area. */
export function useFind({ id, artifact, ready, scroll, page, goPage, phrase, selectionActive, format, language }: FindOptions) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [position, setPosition] = useState<FindPosition>({ page: 1 });
  const [request, setRequest] = useState(0);
  const [announcement, setAnnouncement] = useState('');
  const wanted = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const composing = useRef(false);
  /** A document just opened still finds its width; until then a change of size brings the match back into view. */
  const settling = useRef(0);

  const units = useMemo(() => open && artifact ? findUnits(artifact) : [], [open, artifact]);
  const matches = useMemo(() => findInUnits(units, query), [units, query]);
  const current = currentMatch(matches, position);
  const byPage = useMemo(() => {
    const pages = new Map<number, FindMatch[]>();
    for (const match of matches) for (const number of matchPages(match)) {
      const held = pages.get(number);
      if (held) held.push(match); else pages.set(number, [match]);
    }
    return pages;
  }, [matches]);

  const scrollToCurrent = () => { wanted.current = true; settling.current = performance.now() + 1500; setRequest(value => value + 1); };
  useEffect(() => {
    if (!wanted.current || !ready || !artifact || !scroll.current) return;
    wanted.current = false;
    if (matches[current]) reveal(scroll.current, artifact, matches[current]);
  }, [request, ready, matches]);

  // The pages draw and drop their text as they scroll, zoom and change; the highlights are drawn again after each, at most
  // once a frame, and after the typed letter has been shown.
  const latest = useRef({ byPage, match: matches[current] });
  latest.current = { byPage, match: matches[current] };
  const redraw = useRef(() => {});
  useLayoutEffect(() => {
    const container = scroll.current;
    if (!open || !container || !artifact) return;
    let frame = 0;
    const draw = () => { frame = 0; if (layer.current) paint(layer.current, artifact, latest.current.byPage, latest.current.match); };
    redraw.current = () => { frame ||= requestAnimationFrame(draw); };
    const changes = new MutationObserver(records => { if (records.some(record => !layer.current?.contains(record.target))) redraw.current(); });
    changes.observe(container, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-pdf-text', 'data-rendered', 'style'] });
    const sizes = new ResizeObserver(() => {
      // Never wider than the pages: beside an open side panel in a small window the field gives up its width.
      const bar = container.parentElement?.querySelector<HTMLElement>('.find-bar');
      if (bar) bar.style.maxWidth = `${container.clientWidth - 16}px`;
      if (performance.now() < settling.current && latest.current.match) reveal(container, artifact, latest.current.match);
      redraw.current();
    });
    sizes.observe(container);
    if (layer.current) sizes.observe(layer.current);
    return () => { changes.disconnect(); sizes.disconnect(); cancelAnimationFrame(frame); redraw.current = () => {}; };
  }, [open, artifact, ready]);
  useLayoutEffect(() => { redraw.current(); }, [byPage, current, open, artifact, ready]);

  const label = !artifact ? 'Loading…' : matchLabel(query, current, matches.length);
  // Announced once the typing or the stepping pauses, not at every key.
  useEffect(() => {
    if (!open) { setAnnouncement(''); return; }
    const match = matches[current];
    const timer = setTimeout(() => setAnnouncement(match ? `${label}, ${format === 'presentation' ? 'slide' : 'page'} ${match.page}` : label), 500);
    return () => clearTimeout(timer);
  }, [open, label, matches[current]?.page]);

  // After the commit that shows the bar: a menu command arrives outside React, so a frame could come before it.
  const [focusRequest, setFocusRequest] = useState(0);
  const focusField = () => setFocusRequest(value => value + 1);
  useLayoutEffect(() => {
    if (!focusRequest) return;
    field.current?.focus({ preventScroll: true });
    field.current?.select();
  }, [focusRequest]);
  function show(text: string, from = page) {
    const active = document.activeElement;
    if (!open && active instanceof HTMLElement && active !== document.body) returnTo.current = active;
    setOpen(true);
    if (text) { setQuery(text); lastQuery = text; }
    setPosition({ page: from });
    scrollToCurrent();
    focusField();
  }
  function find() {
    const selected = selectedWords() || searchable(phrase);
    if (!open) show(selected || lastQuery);
    else if (selected) show(selected);
    else focusField();
  }
  function step(direction: 1 | -1) {
    if (!open) { show(lastQuery); return; }
    if (!matches.length) return;
    const next = matches[(current + direction + matches.length) % matches.length];
    setPosition({ key: next.unit.key, start: next.start, page: next.page });
    scrollToCurrent();
  }
  function type(value: string) {
    setQuery(value);
    lastQuery = value;
    // A longer word keeps the match on screen; after scrolling away, the search starts from the page being read.
    const match = matches[current];
    const onScreen = !!match && !!artifact && !!scroll.current && matchRects(scroll.current, artifact, match).some(rect => seen(rect, visibleArea(scroll.current!)));
    setPosition(onScreen ? { key: match.unit.key, start: match.start, page: match.page } : { page });
    scrollToCurrent();
  }
  function close() {
    setOpen(false);
    const back = returnTo.current;
    returnTo.current = null;
    (back?.isConnected && back.getClientRects().length ? back : scroll.current)?.focus({ preventScroll: true });
  }

  const offered = !!artifact;
  usePageCommand('find', find, offered);
  usePageCommand('find-next', () => step(1), offered && (open || !!lastQuery));
  usePageCommand('find-previous', () => step(-1), offered && (open || !!lastQuery));

  // In the app the menu's keys deliver the commands; the browser has no such menu, and its own find sees only drawn pages.
  const keys = useRef((_event: KeyboardEvent) => {});
  keys.current = event => {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape') {
      const inside = (event.target as HTMLElement)?.closest?.('input,textarea,select,[role=dialog],[role=menu],[role=listbox]');
      if (open && !selectionActive && !inside) { event.preventDefault(); close(); }
      return;
    }
    if (desktopBridge()?.onCommand || !offered || dialogOpen() || event.altKey) return;
    const mod = event.ctrlKey || event.metaKey;
    const letter = (name: string) => mod && (event.code === `Key${name}` || event.key.toUpperCase() === name);
    if (letter('F') && !event.shiftKey) { event.preventDefault(); find(); }
    else if (letter('G') || event.key === 'F3') { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keys.current(event);
    // Before the reader's own Escape, which would otherwise clear the selection this one has to leave alone.
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, []);

  // A link from a search result: #document/<id>?find=<text>&page=<n>. Used once, so Back and reload stay plain.
  const link = useRef((_text: string, _page: number) => {});
  // The page first: a search elsewhere may match words this one does not, such as a running header.
  link.current = (text, from) => { goPage(from); if (text) show(text, from); };
  useEffect(() => {
    if (!ready) return;
    const follow = () => {
      const { path, params } = splitHash(location.hash);
      if (path !== `document/${id}` || (!params.has('find') && !params.has('page'))) return;
      history.replaceState(history.state, '', hashWith(location.hash, { find: null, page: null }));
      link.current(params.get('find') ?? '', Math.max(1, Math.floor(Number(params.get('page'))) || 1));
    };
    follow();
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, [id, ready]);

  const marks = open ? <div ref={layer} className="find-marks" aria-hidden="true" /> : null;
  const bar = <>
    {open && <div className="find-anchor">
      <div className="find-bar" role="search" aria-label={`Find in this ${format}`} onKeyDown={event => {
        if (event.key === 'Escape' && !composing.current) { event.preventDefault(); event.stopPropagation(); close(); }
      }}>
        <input ref={field} type="text" dir="auto" lang={textLang(query, language)} aria-label={`Find in ${format}`} placeholder="Find" value={query}
          spellCheck={false} autoComplete="off" onChange={event => type(event.target.value)}
          onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            step(event.shiftKey ? -1 : 1);
          }} />
        <span className="find-count" aria-hidden="true">{label}</span>
        <IconButton label="Previous match" focusableWhenDisabled disabled={!matches.length} onClick={() => step(-1)}><Icon name="up" size={16} /></IconButton>
        <IconButton label="Next match" focusableWhenDisabled disabled={!matches.length} onClick={() => step(1)}><Icon name="down" size={16} /></IconButton>
        <IconButton label="Close find" onClick={close}><Icon name="close" size={15} /></IconButton>
      </div>
    </div>}
    <p className="sr-only" role="status">{announcement}</p>
  </>;
  return { bar, marks };
}

/**
 * Present a presentation full screen: one saved slide on black, stepped through with the keys a presentation program or a
 * clicker sends. It shows nothing of the reader: no comments, selection, markers or drafts.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button, Dialog, HintButton } from './ui';
import { Icon } from './ui/Icon';
import { PdfPage } from './Pdf';
import { useReaderPreview } from './useReaderPreview';
import { dialogOpen, usePageCommand } from './pageCommands';
import { desktopBridge } from './desktopBridge';
import { findUnits } from './findInDocument';
import { blankKey, fitSlide, presentKey, sameSlide, stepSlide, type SlideStep } from './presentSlides';
import { textLang, type Language } from '../shared/language';
import type { RenderArtifact } from '../shared/types';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import './present.css';

/** How long the pointer and the slide number stay after the pointer last moved. */
const idleAfter = 2000;

interface Layer { key: string; pdf: PDFDocumentProxy; artifact: RenderArtifact; page: number; width: number; height: number }

/**
 * The current slide and its neighbours are each drawn in their own layer before they are needed. The one shown is the
 * current one once it is drawn, and until then the one shown before, so a step never passes through a blank page.
 */
function Slides({ pdf, artifact, page, size }: { pdf: PDFDocumentProxy; artifact: RenderArtifact; page: number; size: { width: number; height: number } }) {
  const [drawn, setDrawn] = useState<ReadonlySet<string>>(() => new Set());
  const shown = useRef<Layer | null>(null);
  const ratio = window.devicePixelRatio || 1;
  const layers: Layer[] = [page, page + 1, page - 1].filter(number => artifact.pages[number - 1]).map(number => {
    const fit = fitSlide(artifact.pages[number - 1], size, ratio);
    return { key: `${artifact.hash}:${number}:${fit.width}`, pdf, artifact, page: number, ...fit };
  });
  if (drawn.has(layers[0].key)) shown.current = layers[0];
  const visible = shown.current;
  // The shown layer keeps its place in the list, so its canvas is not made again when it stops being a neighbour.
  const all = visible && !layers.some(layer => layer.key === visible.key) ? [...layers, visible] : layers;
  // A layer that goes takes its mark along: made again, it has a blank canvas until it is drawn again.
  const mark = useCallback((key: string, ready: boolean) => setDrawn(current => {
    if (current.has(key) === ready) return current;
    const next = new Set(current);
    if (ready) next.add(key); else next.delete(key);
    return next;
  }), []);
  return <>
    {!visible && <p className="present-message" role="status">Preparing the slide…</p>}
    {all.map(layer => {
      // A window that changed size shows the slide already drawn at its new size until the sharp one is ready.
      const fit = fitSlide(layer.artifact.pages[layer.page - 1], size, ratio);
      return <SlideLayer key={layer.key} layer={layer} visible={layer.key === visible?.key} scale={fit.width / layer.width}
        left={fit.left} top={fit.top} onDrawn={mark} />;
    })}
  </>;
}
function SlideLayer({ layer, visible, scale, left, top, onDrawn }: { layer: Layer; visible: boolean; scale: number; left: number; top: number; onDrawn: (key: string, ready: boolean) => void }) {
  const settled = useCallback(() => onDrawn(layer.key, true), [layer.key, onDrawn]);
  useEffect(() => () => onDrawn(layer.key, false), [layer.key, onDrawn]);
  return <div className="present-slide" data-slide={layer.page} data-shown={visible} aria-hidden="true"
    style={{ left, top, transform: scale === 1 ? undefined : `scale(${scale})`, visibility: visible ? 'visible' : 'hidden' }}>
    <PdfPage pdf={layer.pdf} number={layer.page} width={layer.width} artifact={layer.artifact} thumbnail onSettled={settled} />
  </div>;
}

/** The screen must not sleep. The desktop app sees to this itself while a page fills the screen; a browser is asked here. */
function useAwake() {
  useEffect(() => {
    if (desktopBridge()) return;
    let lock: { release: () => Promise<void> } | undefined, ended = false;
    const hold = () => {
      if (document.visibilityState !== 'visible') return;
      void navigator.wakeLock?.request('screen').then(next => { if (ended) void next.release(); else lock = next; }).catch(() => {});
    };
    hold();
    document.addEventListener('visibilitychange', hold);
    return () => { ended = true; document.removeEventListener('visibilitychange', hold); void lock?.release().catch(() => {}); };
  }, []);
}

function Presenter({ id, saved, start, language, onPage, onClose }: {
  id: string; saved: RenderArtifact; start: number; language?: Language;
  /** The slide on screen, so the reader can be left at it. */
  onPage: (page: number) => void;
  onClose: () => void;
}) {
  const next = useMemo(() => ({ artifact: saved }), [saved]);
  const { pdf, artifact, error, retry } = useReaderPreview(id, next);
  const count = artifact?.pages.length ?? 0;
  const [position, setPosition] = useState({ page: start, ended: false, hash: artifact?.hash });
  const before = useRef(artifact);
  // A changed presentation stays on the same slide, wherever it moved to.
  if (artifact && artifact.hash !== position.hash) setPosition({ ...position, hash: artifact.hash, page: sameSlide(before.current, artifact, position.page) });
  useEffect(() => { before.current = artifact; }, [artifact]);
  const page = Math.max(1, Math.min(position.page, count || 1));
  useEffect(() => { onPage(page); }, [page]);
  useAwake();

  const [size, setSize] = useState({ width: 0, height: 0 });
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!stage) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(stage);
    return () => observer.disconnect();
  }, [stage]);

  const [awake, setAwake] = useState(true);
  const pointer = useRef({ x: -1, y: -1 });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stir = useCallback(() => {
    setAwake(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setAwake(false), idleAfter);
  }, []);
  useEffect(() => { stir(); return () => clearTimeout(timer.current); }, [stir]);

  // Black on purpose, so that the room looks at the speaker.
  const [blank, setBlank] = useState(false);
  function step(move: SlideStep) {
    // Back on the slide, so Space and Enter go on again after the close button has had the focus.
    stage?.focus({ preventScroll: true });
    // The first step after a black screen only brings the slide back.
    if (blank) { setBlank(false); return; }
    if (!count) return;
    const to = stepSlide({ page, ended: position.ended }, move, count);
    if (to) setPosition({ ...position, ...to });
    else onClose();
  }
  function onKeyDown(event: KeyboardEvent) {
    // Nothing typed here is for the reader behind: not its page keys, its undo or its find.
    if (event.key === 'Escape') return;
    event.stopPropagation();
    if (event.ctrlKey || event.metaKey || event.altKey) {
      if (/^Key[FGPS]$/.test(event.code) || event.key === 'Enter') event.preventDefault();
      return;
    }
    if (event.key === 'F5') { event.preventDefault(); return; }
    if ((event.key === 'Enter' || event.key === ' ') && (event.target as HTMLElement).closest('button')) return;
    if (blankKey(event.nativeEvent)) {
      event.preventDefault();
      stage?.focus({ preventScroll: true });
      if (!event.repeat) setBlank(value => !value);
      return;
    }
    const move = presentKey(event.key);
    if (!move) return;
    event.preventDefault();
    step(move);
  }

  // Placed as Find places it, which also covers words the layout names no lines for, such as capitals set by a style.
  const units = useMemo(() => artifact ? findUnits(artifact) : [], [artifact]);
  const slideText = useMemo(() => units.filter(unit => unit.page === page), [units, page]);
  const announcement = !count ? '' : blank ? 'The screen is black' : position.ended ? 'The presentation has ended' : `Slide ${page} of ${count}`;
  let content: ReactNode;
  if (position.ended) content = <p className="present-message">The presentation has ended. Press Escape or click to leave.</p>;
  else if (pdf && artifact && size.width > 0) content = <Slides pdf={pdf} artifact={artifact} page={page} size={size} />;
  else if (error) content = <div className="present-message" role="alert"><p>{error}</p><Button onClick={event => { event.stopPropagation(); retry(); }}>Try again</Button></div>;
  else content = <p className="present-message">Preparing the slide…</p>;
  return <div ref={setStage} className={awake ? 'present-stage' : 'present-stage idle'} tabIndex={0} role="group" aria-label="Slide" data-slide={position.ended ? 'end' : page}
    onKeyDown={onKeyDown} onClick={() => step('next')} onContextMenu={event => event.preventDefault()}
    onPointerMove={event => {
      // A slide appearing under a resting pointer also reports a move.
      if (event.clientX === pointer.current.x && event.clientY === pointer.current.y) return;
      pointer.current = { x: event.clientX, y: event.clientY };
      stir();
    }}>
    {content}
    {!position.ended && count > 0 && <div className="present-counter" aria-hidden="true">{page} / {count}</div>}
    <Button className="present-close" aria-label="End presentation" onClick={event => { event.stopPropagation(); onClose(); }}><Icon name="close" size={18} /></Button>
    {blank && <div className="present-blank" />}
    <p className="sr-only" role="status">{announcement}</p>
    {!position.ended && <div className="sr-only">{slideText.map(unit => <p key={unit.key} dir="auto" lang={textLang(unit.text, language)}>{unit.text}</p>)}</div>}
  </div>;
}

interface PresentOptions {
  id: string;
  name: string;
  /** Only a presentation can be presented. */
  presentation: boolean;
  /** The last render failed, so without a saved one there is nothing to wait for. */
  failed: boolean;
  /** The saved render: never the preview of unsaved edits. */
  saved: RenderArtifact | undefined;
  /** Unsaved text edits, which the presentation does not show. */
  unsaved: boolean;
  /** The slide in view in the reader. */
  page: number;
  goPage: (page: number) => void;
  language?: Language;
}

/** `button` goes in the reader's toolbar; `dialog` anywhere in the reader. Both are nothing for a document. */
export function usePresent({ id, name, presentation, failed, saved, unsaved, page, goPage, language }: PresentOptions) {
  const [state, setState] = useState<{ step: 'off' | 'confirm' | 'on'; start: number }>({ step: 'off', start: 1 });
  const offered = presentation && !!saved?.pages.length;
  const last = useRef(page);
  const filled = useRef(false);
  const presenting = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);

  function begin() {
    presenting.current = true;
    last.current = page;
    setState({ step: 'on', start: page });
    // Asked while the key or click still counts, and never waited on: without full screen the window itself presents.
    void document.documentElement.requestFullscreen?.().then(() => { if (!presenting.current) void document.exitFullscreen(); }, () => {});
  }
  function present() {
    if (!offered || state.step !== 'off') return;
    returnTo.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    if (unsaved) setState({ step: 'confirm', start: page });
    else begin();
  }
  function end() {
    if (!presenting.current) { setState({ step: 'off', start: 1 }); return; }
    presenting.current = false;
    filled.current = false;
    setState({ step: 'off', start: 1 });
    leaveAt(last.current);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  }
  /**
   * Leaving full screen changes the size of the pages after this, by either way out, which would move the reader off the
   * slide. So it is put back at each change of size for a moment, unless the reader is scrolled or used meanwhile.
   */
  function leaveAt(slide: number) {
    goPage(slide);
    const reader = trigger.current?.closest('.reader');
    const sheets = reader?.querySelector('.sheets');
    if (!reader || !sheets) return;
    const sizes = new ResizeObserver(() => goPage(slide));
    const stop = () => { sizes.disconnect(); reader.removeEventListener('wheel', stop); reader.removeEventListener('pointerdown', stop); reader.removeEventListener('keydown', stop); };
    sizes.observe(sheets);
    // The reader's own height changes too, and the last slide, which cannot reach the top, would be left part way.
    const scroller = sheets.parentElement;
    if (scroller) sizes.observe(scroller);
    reader.addEventListener('wheel', stop, { passive: true });
    reader.addEventListener('pointerdown', stop);
    reader.addEventListener('keydown', stop);
    setTimeout(stop, 1500);
  }
  const ending = useRef(end);
  ending.current = end;
  useEffect(() => {
    // The system's own way out of full screen ends the presentation too.
    const change = () => {
      if (document.fullscreenElement) filled.current = presenting.current;
      else if (filled.current) ending.current();
    };
    document.addEventListener('fullscreenchange', change);
    return () => {
      document.removeEventListener('fullscreenchange', change);
      // The document left while it was being presented, as when it was deleted.
      if (presenting.current && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      presenting.current = false;
    };
  }, []);

  usePageCommand('present', present, offered);
  // The desktop app's menu has these keys; a browser would reload the page.
  const keys = useRef((_event: globalThis.KeyboardEvent) => {});
  keys.current = event => {
    if (event.defaultPrevented || !offered || desktopBridge()?.onCommand || dialogOpen()) return;
    const mac = navigator.platform.includes('Mac');
    if ((event.key === 'F5' && !event.ctrlKey && !event.metaKey && !event.shiftKey) || (mac && event.metaKey && event.shiftKey && event.key === 'Enter')) {
      event.preventDefault();
      present();
    }
  };
  useEffect(() => {
    if (!presentation) return;
    const listener = (event: globalThis.KeyboardEvent) => keys.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [presentation]);

  const button = presentation ? <HintButton ref={trigger} className="present-button" aria-label="Present" focusableWhenDisabled disabled={!offered}
    hint={offered ? 'Present from this slide' : failed ? 'This presentation has an error. Present it once that is fixed.' : 'The slides are still being prepared.'} onClick={present}><Icon name="present" size={17} /><span>Present</span></HintButton> : null;
  const stage = useRef<HTMLDivElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const back = () => returnTo.current?.isConnected ? returnTo.current : trigger.current ?? true;
  const dialog = presentation ? <>
    <Dialog.Root open={state.step === 'confirm'} onOpenChange={open => { if (!open && !presenting.current) end(); }}>
      <Dialog.Portal><Dialog.Backdrop className="ui-dialog-backdrop" /><Dialog.Popup className="help-dialog create-dialog present-confirm" initialFocus={confirm} finalFocus={() => presenting.current ? false : back()}>
        <Dialog.Title>Present the saved slides?</Dialog.Title>
        <Dialog.Description>Your unsaved text changes are not in them. To show the changes, cancel and save them first.</Dialog.Description>
        <div className="dialog-actions"><Dialog.Close render={<Button />}>Cancel</Dialog.Close><Button ref={confirm} className="primary" onClick={begin}>Present saved slides</Button></div>
      </Dialog.Popup></Dialog.Portal>
    </Dialog.Root>
    <Dialog.Root open={state.step === 'on'} onOpenChange={open => { if (!open) end(); }}>
      <Dialog.Portal><Dialog.Popup ref={stage} className="present" initialFocus={() => stage.current?.querySelector<HTMLElement>('.present-stage') ?? true} finalFocus={back}>
        <Dialog.Title className="sr-only">Presenting {name}</Dialog.Title>
        {state.step === 'on' && saved && <Presenter id={id} saved={saved} start={state.start} language={language} onPage={slide => { last.current = slide; }} onClose={end} />}
      </Dialog.Popup></Dialog.Portal>
    </Dialog.Root>
  </> : null;
  return { button, dialog };
}

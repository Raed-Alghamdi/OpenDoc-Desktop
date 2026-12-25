import { useEffect, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { documentName, documentFormat, type DocumentState } from '../shared/types';
import { suggestedExportName, exportInfo, type ExportFormat, type SavedExport } from '../shared/export';
import { api, ApiError } from './api';
import { Button, Input, SelectControl } from './ui';
import { Icon } from './ui/Icon';
import { desktopBridge } from './desktopBridge';
import { documentKey } from './documentKey';
import { showExportInFolder } from './showExport';
import { usePageCommand } from './pageCommands';
import { exportForPrinting, printSaved } from './print';
import './export.css';

type Attempt = { id: string; hash: string; filename: string; format?: ExportFormat };
function remembered(id: string): Attempt | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(`opendoc:export:${id}`) ?? 'null');
    return value && typeof value.id === 'string' && typeof value.hash === 'string' && typeof value.filename === 'string' && (value.format === undefined || value.format === 'pdf' || value.format === 'pptx') ? value : null;
  } catch { return null; }
}

export function ExportMenu({ state, connected, ready, unsaved, saving, correctionError, canSave, onSave, onShowExports }: {
  state: DocumentState; connected: boolean; ready: boolean; unsaved: number; saving: boolean; correctionError: string;
  canSave: boolean; onSave: () => Promise<boolean | undefined>; onShowExports: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<ExportFormat>(() => remembered(documentKey(state))?.format ?? 'pdf');
  // Follow the title, which can arrive after the reader opens, until the name is edited.
  const [customName, setCustomName] = useState<string | null>(null);
  const filename = customName ?? suggestedExportName(documentName(state), format);
  const [attempt, setAttempt] = useState<Attempt | null>(() => remembered(documentKey(state)));
  const [result, setResult] = useState<SavedExport | null>(null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [canCopy, setCanCopy] = useState(false);
  const [copying, setCopying] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const showFile = useRef<HTMLButtonElement>(null);
  const printButton = useRef<HTMLButtonElement>(null);
  /** The result on screen came from Print…, so the keyboard stays on Print…. */
  const fromPrint = useRef(false);
  const showHistory = useRef(false);
  const formatField = useRef<HTMLDivElement>(null);
  /** The menu's Export… puts the keyboard on the first item; a click keeps to the filename. */
  const fromCommand = useRef(false);
  const [printing, setPrinting] = useState(false);
  const inApp = !!desktopBridge()?.printFile;
  // Printing saves an export, so it waits for the same things.
  const printable = connected && ready && !unsaved && !saving && !correctionError;
  const activeFormat = result?.format ?? attempt?.format ?? format;
  const formatLabel = exportInfo(activeFormat).label;
  useEffect(() => {
    if (!open || !result) return;
    const target = fromPrint.current ? printButton : showFile;
    fromPrint.current = false;
    // A frame later: the button that was pressed has just been removed, and the popup takes the focus for itself first.
    const frame = requestAnimationFrame(() => target.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open, result]);
  useEffect(() => {
    if (!open || !connected) return;
    let current = true;
    api<{ copyFile: boolean }>('/api/exports/capabilities', { signal: AbortSignal.timeout(5_000) })
      .then(value => { if (current) setCanCopy(value.copyFile); })
      .catch(() => { if (current) setCanCopy(false); });
    return () => { current = false; };
  }, [open, connected]);
  function remember(value: Attempt | null) {
    setAttempt(value);
    try { if (value) sessionStorage.setItem(`opendoc:export:${documentKey(state)}`, JSON.stringify(value)); else sessionStorage.removeItem(`opendoc:export:${documentKey(state)}`); } catch { /* The open reader retains its request. */ }
  }
  async function perform() {
    if (working.current || !connected || (!attempt && (!ready || unsaved || saving || correctionError))) return;
    working.current = true; setBusy(true); setError(''); setNotice('');
    const request = attempt ?? { id: crypto.randomUUID(), hash: state.artifact!.hash, filename, format };
    remember(request);
    try {
      // Retrying the same receipt never creates a second output, including after a restart.
      const saved = await api<SavedExport>(`/api/documents/${state.id}/exports`, { method: 'POST', body: JSON.stringify(request), signal: AbortSignal.timeout(20_000) });
      setResult(saved); remember(null);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status >= 400 && failure.status < 500) { remember(null); setError(failure.message); }
      else setError('OpenDoc could not confirm whether the file was saved. Check the export to recover it without creating another copy.');
    } finally { working.current = false; setBusy(false); }
  }
  async function reveal() {
    if (!result || working.current) return;
    working.current = true; setBusy(true); setError('');
    try { await showExportInFolder(result); }
    catch (failure) { setError((failure as Error).message); }
    finally { working.current = false; setBusy(false); }
  }
  async function print() {
    setOpen(true);
    if (working.current || !printable) return;
    const desktop = desktopBridge();
    // A browser only allows a new tab right after the click, so it is opened before the export is saved.
    const tab = desktop?.printFile ? null : window.open('', '_blank');
    working.current = true; setBusy(true); setPrinting(true); setError(''); setNotice('');
    let saved: SavedExport;
    try { saved = await exportForPrinting(state); fromPrint.current = true; setResult(saved); }
    catch (failure) { tab?.close(); setError((failure as Error).message); return; }
    finally { working.current = false; setBusy(false); setPrinting(false); }
    // The print dialog can stay open for long; the menu stays usable meanwhile.
    setNotice(await printSaved(saved, desktop, tab));
  }
  const firstItem = () => formatField.current?.querySelector('button') ?? (result || attempt ? showFile.current ?? true : input.current);
  usePageCommand('export', () => {
    fromCommand.current = true;
    if (open) { const item = firstItem(); if (item && item !== true) item.focus(); } else setOpen(true);
  });
  usePageCommand('print', () => { void print(); });
  async function saveChanges() {
    if (await onSave()) setOpen(false);
  }
  async function copy() {
    if (!result || working.current || !connected || !canCopy) return;
    working.current = true; setBusy(true); setCopying(true); setError(''); setNotice('');
    try {
      await api(`/api/exports/${result.id}/copy`, { method: 'POST', signal: AbortSignal.timeout(12_000) });
      setNotice(`${formatLabel} file copied. Paste it into ${navigator.platform.includes('Mac') ? 'Finder' : 'your file manager'} or an app that accepts file attachments.`);
    } catch (failure) { setError(failure instanceof ApiError ? failure.message : 'OpenDoc could not confirm the copy. Check your connection and try again.'); }
    finally { working.current = false; setBusy(false); setCopying(false); }
  }
  const printItem = <Button ref={printButton} className="ui-menu-item" disabled={!printable || busy} focusableWhenDisabled={printing} onClick={() => void print()}><Icon name="print" size={16} />Print…</Button>;
  return <Popover.Root open={open} onOpenChange={next => {
    setOpen(next);
    if (!next) fromCommand.current = false;
    if (!next && result && !working.current) { setResult(null); setError(''); setNotice(''); setCustomName(null); }
  }} onOpenChangeComplete={next => {
    // Let the dropdown restore focus to Export before the history dialog opens.
    if (!next && showHistory.current) { showHistory.current = false; onShowExports(); }
  }}>
    <Popover.Trigger render={<Button className="primary export-button" aria-label={`Export ${documentFormat(state)}`} />}><Icon name="download" size={16} /><span>Export</span><Icon name="down" size={12} /></Popover.Trigger>
    <Popover.Portal><Popover.Positioner className="ui-positioner" align="end" sideOffset={8} collisionPadding={8}>
    <Popover.Popup className="ui-popover-popup export-dropdown" initialFocus={interaction => fromCommand.current ? firstItem() : interaction === 'touch' ? true : result || attempt ? true : input.current}>
      <form onSubmit={event => { event.preventDefault(); if (!result) void perform(); }}>
      <div className="export-dropdown-body">
      <div className="export-dropdown-heading">
        <Popover.Title>{result ? `${formatLabel} saved` : `Export ${formatLabel}`}</Popover.Title>
        <Popover.Close render={<Button className="icon-button" aria-label="Close export menu" />}><Icon name="close" size={16} /></Popover.Close>
      </div>
      <Popover.Description>{result ? 'Saved in your workspace’s output folder.' : activeFormat === 'pptx' ? 'Editable text and shapes · Embedded fonts' : `Original quality · All ${documentFormat(state) === 'presentation' ? 'slides' : 'pages'}`}</Popover.Description>
      {result ? <>
        <div className="export-file" role="status"><Icon name="document" size={24} /><div><strong>{result.filename}</strong><span>{new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(result.bytes / 1024)} KB · {activeFormat.toUpperCase()}</span></div><Icon name="check" size={18} /></div>
      </> : <>
        {documentFormat(state) === 'presentation' && !attempt && <div ref={formatField} className="create-field export-format"><span>Format</span><SelectControl label="Export format" value={format} disabled={busy} items={[{ value: 'pdf', label: 'PDF' }, { value: 'pptx', label: 'PowerPoint (.pptx)' }]} onValueChange={value => { const next = value as ExportFormat; setFormat(next); setCustomName(name => name?.trim() ? name.replace(/\.(pdf|pptx)$/i, '') + exportInfo(next).extension : null); setError(''); }} /></div>}
        <label className="create-field export-filename" htmlFor="export-filename"><span>Filename</span><Input ref={input} id="export-filename" value={attempt?.filename ?? filename} onChange={event => { setCustomName(event.target.value); setError(''); }} disabled={busy || !!attempt} maxLength={120} autoComplete="off" /></label>
        {attempt && !busy && <p className="export-status" role="status">An export is awaiting confirmation. Check it to recover the saved file or finish the same request.</p>}
        {!attempt && (unsaved > 0 || correctionError || saving) && <div className="export-status" role="status"><strong>{saving ? 'Saving your changes…' : 'Save your corrections first'}</strong><p>{correctionError || 'Save your changes and review the updated PDF before exporting.'}</p>{unsaved > 0 && <Button disabled={!canSave || saving} onClick={() => void saveChanges()}>Save changes first</Button>}</div>}
        {!attempt && !unsaved && !saving && !correctionError && !ready && <p className="export-status" role="status">{!connected ? 'Reconnect to the local workspace before exporting.' : state.status === 'error' ? 'Fix the document’s render error before exporting.' : 'Waiting for the current PDF preview…'}</p>}
      </>}
      {error && <p className="field-error" role="alert">{error}</p>}
      {notice && <p className="export-notice" role="status">{notice}</p>}
      {busy && <p className="export-notice" role="status">{printing ? 'Preparing to print…' : copying ? 'Copying the file…' : result ? 'Opening the export folder…' : `Saving ${formatLabel}… You can close this menu and return to check it.`}</p>}
      {!result && <Button type="submit" className="primary export-save" disabled={busy || !connected || (!attempt && (!ready || !!unsaved || !!correctionError || saving || !filename.trim()))}>{busy ? 'Saving…' : attempt ? 'Check export' : `Save ${formatLabel}`}</Button>}
      </div>
      </form>
      {result && <div className="ui-menu-group">
        <Button ref={showFile} className="ui-menu-item" onClick={() => void reveal()} disabled={busy || !connected} focusableWhenDisabled={busy}><Icon name="folder" size={16} />Show in folder</Button>
        <a className="ui-menu-item" href={`/api/exports/${result.id}/download`} download={result.filename} onClick={() => setNotice(desktopBridge() ? '' : 'Download requested. Your browser handles where the copy is saved.')}><Icon name="download" size={16} />Download a copy</a>
        {canCopy && <Button className="ui-menu-item" onClick={() => void copy()} disabled={busy || !connected} focusableWhenDisabled={copying}><Icon name="copy" size={16} />Copy to clipboard</Button>}
        {/* After a PowerPoint, Print… stays, as it was before saving: it prints the slides from a PDF. */}
        {activeFormat !== 'pdf' || inApp ? printItem : <a className="ui-menu-item" href={`/api/exports/${result.id}/open`} target="_blank" rel="noreferrer"><Icon name="arrow" size={16} />Open PDF to print</a>}
        <Button className="ui-menu-item" disabled={busy} onClick={() => { setResult(null); setError(''); setNotice(''); setCustomName(null); }}><Icon name="plus" size={16} />Export another copy</Button>
      </div>}
      <div className="ui-menu-separator" />
      {!result && printItem}
      <Button className="ui-menu-item" onClick={() => { showHistory.current = true; setOpen(false); }}><Icon name="archive" size={16} />Previous exports</Button>
    </Popover.Popup></Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Menu } from '@base-ui/react/menu';
import { textLang } from '../shared/language';
import { documentFormat, documentName, formatLabel, type DocumentSummary } from '../shared/types';
import { AgentSendButton, AgentSetupLine, useAgents, useAgentSend } from './AgentSend';
import { placePicturesPrompt, withAppCommand } from './agentPrompts';
import { api, failureMessage } from './api';
import type { AgentApp } from './desktopBridge';
import { isPackFileName, openPackImport } from './packs';
import { pictureAccept, pictureDrag, pictureTitle, recentFirst, refusal, uploadBytes } from './pictures';
import { Button, Dialog, HintButton, IconButton, SelectControl, useNotifications } from './ui';
import { Icon } from './ui/Icon';
import './add-pictures.css';

// "Add pictures…" and dropped files, in the reader and on the Media page. A picture goes into one document's media library;
// putting it on a page is the agent's work, so the dialog ends by offering that.

/** A dropped or chosen file; a folder is remembered as one so that it can be refused by name. */
type Chosen = { file: File; folder?: boolean };
type Request = { files: Chosen[]; documentId?: string; returnFocus?: string };

let request: Request | null = null;
const listeners = new Set<() => void>();
const publish = (next: Request | null) => { request = next; listeners.forEach(listener => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
/** Opens the dialog, or adds the files to the one already open. */
export function openPictures(next: Partial<Request> = {}) {
  publish({ returnFocus: next.returnFocus ?? request?.returnFocus, documentId: request?.documentId ?? next.documentId, files: next.files ?? [] });
}

export function AddPicturesButton({ documents, connected }: { documents: DocumentSummary[]; connected: boolean }) {
  const hint = !connected ? 'Connection lost. Try again when OpenDoc is back.' : !documents.length ? 'A picture belongs to a document. Create one first.' : undefined;
  return <HintButton className="add-pictures-open" data-starts-change hint={hint} disabled={Boolean(hint)} focusableWhenDisabled onClick={() => openPictures()}>
    <Icon name="plus" size={17} />Add pictures…
  </HintButton>;
}

export function AddPicturesMenuItem({ documentId, connected }: { documentId: string; connected: boolean }) {
  return <>
    <Menu.Item className="ui-menu-item add-pictures-open" disabled={!connected}
      onClick={() => openPictures({ documentId, returnFocus: '.reader-actions [aria-label$=" options"]' })}>
      <Icon name="image" size={16} /><span>Add pictures…</span>
    </Menu.Item>
    <Menu.Separator className="ui-menu-separator" />
  </>;
}

/** The files of a drop, read at once: the browser empties the list when the handler returns. */
function droppedFiles(data: DataTransfer): Chosen[] {
  const items = Array.from(data.items ?? []).filter(item => item.kind === 'file');
  if (!items.length) return Array.from(data.files).map(file => ({ file }));
  return items.flatMap(item => {
    const folder = item.webkitGetAsEntry?.()?.isDirectory;
    const file = item.getAsFile();
    return file ? [{ file, folder }] : [];
  });
}

/**
 * Takes pictures dropped anywhere on the window while the reader or the Media page is showing. It listens before anything
 * else does, so the pack drop zone only hears of the drags left to it.
 */
function usePictureDrop(active: boolean, documentId: string | undefined) {
  const [dragging, setDragging] = useState(false);
  const owner = useRef(documentId);
  owner.current = documentId;
  useEffect(() => {
    if (!active) return;
    // An image dragged from this page also announces files; only drags from outside add pictures.
    let internal = false;
    const start = () => { internal = true; };
    const end = () => { internal = false; setDragging(false); };
    // Another dialog keeps its drops to itself.
    const busy = () => Boolean(document.querySelector('.ui-dialog-backdrop') && !document.querySelector('.add-pictures-dialog'));
    const over = (event: DragEvent) => {
      if (internal || busy() || !pictureDrag(event.dataTransfer)) return;
      event.preventDefault(); event.dataTransfer!.dropEffect = 'copy'; setDragging(true);
    };
    const leave = (event: DragEvent) => { if (!event.relatedTarget) setDragging(false); };
    const drop = (event: DragEvent) => {
      setDragging(false);
      if (internal || busy() || !event.dataTransfer || !Array.from(event.dataTransfer.types).includes('Files')) return;
      const files = droppedFiles(event.dataTransfer);
      if (!files.length) return;
      event.preventDefault(); event.stopPropagation();
      // Packs alone go where they always have; beside pictures they are named as refused.
      if (files.every(item => !item.folder && isPackFileName(item.file.name))) { openPackImport(files[0].file); return; }
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-picture-owner]') : null;
      openPictures({ files, documentId: target?.dataset.pictureOwner || owner.current });
    };
    window.addEventListener('dragstart', start, true); window.addEventListener('dragend', end, true);
    window.addEventListener('dragover', over, true); window.addEventListener('dragleave', leave, true); window.addEventListener('drop', drop, true);
    return () => {
      setDragging(false);
      window.removeEventListener('dragstart', start, true); window.removeEventListener('dragend', end, true);
      window.removeEventListener('dragover', over, true); window.removeEventListener('dragleave', leave, true); window.removeEventListener('drop', drop, true);
    };
  }, [active]);
  return dragging;
}

/**
 * Mounted once by the app. `documentId` is the document the view is about, when it is about one; `drops` is whether the
 * view takes dropped pictures at all, and `reading` whether the document is the one open in the reader, which is not asked for again.
 */
export function AddPicturesHost({ documents, documentId, drops, reading, connected }: { documents: DocumentSummary[]; documentId?: string; drops: boolean; reading: boolean; connected: boolean }) {
  const current = useSyncExternalStore(subscribe, () => request, () => null);
  const dragging = usePictureDrop(drops && connected, documentId);
  const owner = documents.find(item => item.id === documentId);
  return <>
    {dragging && <div className="pack-drop" aria-hidden="true"><div><Icon name="image" size={28} /><strong>{owner ? 'Drop pictures to add them to this ' + documentFormat(owner) : 'Drop pictures to add them'}</strong></div></div>}
    {current && <PictureDialog documents={documents} preset={documentId} reading={reading} connected={connected} />}
  </>;
}

type Row = { key: number; file: File; title: string; description: string; alt: string; refused?: string; status: 'waiting' | 'adding' | 'added' | 'failed'; error?: string; id?: string };
let rowKey = 0;
const toRow = ({ file, folder }: Chosen): Row => ({ key: ++rowKey, file, title: pictureTitle(file.name), description: '', alt: '', status: 'waiting', refused: refusal(file, folder) });

function Thumbnail({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  useEffect(() => { const next = URL.createObjectURL(file); setUrl(next); return () => URL.revokeObjectURL(next); }, [file]);
  const [broken, setBroken] = useState(false);
  return <span className="add-pictures-thumb">{url && !broken ? <img src={url} alt="" onError={() => setBroken(true)} /> : <Icon name="image" size={24} />}</span>;
}

function PictureDialog({ documents, preset, reading, connected }: { documents: DocumentSummary[]; preset?: string; reading: boolean; connected: boolean }) {
  const incoming = useSyncExternalStore(subscribe, () => request, () => null)!;
  const [rows, setRows] = useState<Row[]>([]);
  const [documentId, setDocumentId] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [missing, setMissing] = useState('');
  const [where, setWhere] = useState('');
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const prompted = useRef<HTMLTextAreaElement>(null);
  const whereField = useRef<HTMLTextAreaElement>(null);
  const working = useRef(false);
  const latest = useRef(rows);
  latest.current = rows;
  const taken = useRef<Request | null>(null);
  const fresh = useRef(false);
  /** Where the keyboard goes: the document still to choose, the first description still to write, or the file button. */
  const nextStep = () => form.current?.querySelector<HTMLElement>('[data-picture-document="unset"]:has(~ .add-pictures-rows > li) [role="combobox"]')
    ?? Array.from(form.current?.querySelectorAll<HTMLInputElement>('[id^="picture-description-"]') ?? []).find(field => !field.value)
    ?? form.current?.querySelector<HTMLElement>('.add-pictures-choose button') ?? true;
  const notifications = useNotifications();
  const { agents, chosen } = useAgents(true);
  const agentSend = useAgentSend();

  // Each drop or choice while the dialog is open adds rows; a finished batch makes way for the next.
  useEffect(() => {
    if (taken.current === incoming) return;
    taken.current = incoming;
    const added = incoming.files.map(toRow);
    fresh.current = added.length > 0 && !working.current;
    if (added.length && done) { setRows(added); setDone(false); setWhere(''); } else setRows(previous => [...previous, ...added]);
  }, [incoming, done]);
  useEffect(() => {
    setDocumentId(value => value || incoming.documentId || preset || (documents.length === 1 ? documents[0].id : ''));
  }, [incoming, preset, documents]);
  // Files chosen or dropped while the dialog is open; on opening, the dialog's own first focus does the same.
  useEffect(() => {
    if (!fresh.current || !rows.length) return;
    fresh.current = false;
    const target = nextStep();
    if (target !== true) target.focus();
  }, [rows]);
  // A failure is brought into view; with something added, going on with it is the likely next step.
  const wasBusy = useRef(false);
  useEffect(() => {
    const finished = wasBusy.current && !busy;
    wasBusy.current = busy;
    const failure = finished ? form.current?.querySelector('[data-status="failed"]') : null;
    if (!failure) return;
    failure.scrollIntoView({ block: 'nearest' });
    form.current?.querySelector<HTMLElement>('[data-picture-continue]')?.focus({ preventScroll: true });
  }, [busy]);

  const owner = documents.find(item => item.id === documentId);
  const name = owner ? documentName(owner) : '';
  const fixedOwner = Boolean(reading && preset && preset === documentId);
  const usable = rows.filter(row => !row.refused);
  const pending = usable.filter(row => row.status !== 'added');
  const added = usable.filter(row => row.status === 'added');
  const retry = pending.length > 0 && pending.every(row => row.status === 'failed');
  const change = (key: number, next: Partial<Row>) => setRows(previous => previous.map(row => row.key === key ? { ...row, ...next } : row));
  const close = () => { if (!working.current) publish(null); };

  async function add(event: FormEvent) {
    event.preventDefault();
    if (working.current || !connected || !pending.length) return;
    const gap = !owner ? '[data-picture-document] [role="combobox"]' : pending.map(row => !row.title.trim() ? `#picture-title-${row.key}` : !row.description.trim() ? `#picture-description-${row.key}` : '').find(Boolean);
    if (gap) {
      setMissing(!owner ? 'Choose the document these pictures belong to.' : 'Give each picture a title and a short description.');
      form.current?.querySelector<HTMLElement>(gap)?.focus();
      return;
    }
    // The fields are disabled meanwhile, which would drop the keyboard.
    form.current?.querySelector<HTMLElement>('[type="submit"]')?.focus();
    working.current = true; setBusy(true); setMissing('');
    const listed = new Set(rows.map(row => row.key));
    let failed = 0;
    for (const row of pending) {
      change(row.key, { status: 'adding', error: undefined });
      const data = new FormData();
      data.set('metadata', JSON.stringify({ title: row.title.trim(), description: row.description.trim(), kind: 'image', ...(row.alt.trim() ? { alt: row.alt.trim() } : {}) }));
      let bytes: Blob;
      try { bytes = await uploadBytes(row.file); }
      catch {
        failed++;
        change(row.key, { status: 'failed', error: 'The file could not be read. It may have been moved or changed: remove it and choose it again.' });
        continue;
      }
      data.set('file', bytes, row.file.name);
      try {
        const result = await api<{ id: string }>(`/api/materials/${encodeURIComponent(owner!.id)}/import`, { method: 'POST', body: data, signal: AbortSignal.timeout(90_000) });
        change(row.key, { status: 'added', id: result.id });
      } catch (failure) {
        failed++;
        change(row.key, { status: 'failed', error: failureMessage(failure, 'Add it again once OpenDoc reconnects.') });
      }
    }
    working.current = false; setBusy(false);
    // Files dropped while this batch was going have not been added: they stay in the list.
    if (!failed && latest.current.every(row => listed.has(row.key))) setDone(true);
  }
  function choose(files: FileList | null) {
    if (files?.length) openPictures({ files: Array.from(files, file => ({ file })) });
  }

  const prompt = owner ? placePicturesPrompt({ id: owner.id, name, format: documentFormat(owner), pictures: added.map(row => ({ id: row.id!, title: row.title.trim() })), where }) : '';
  const sendable = agents.length > 0;
  const text = sendable ? withAppCommand(prompt) : prompt;
  useEffect(() => { setCopied(false); setManual(false); agentSend.clear(); }, [text]);
  useEffect(() => { if (done) whereField.current?.focus(); }, [done]);
  useEffect(() => { if (manual) { prompted.current?.focus(); prompted.current?.select(); } }, [manual]);
  async function copy() {
    agentSend.clear();
    try { await navigator.clipboard.writeText(text); setCopied(true); setManual(false); }
    catch { setManual(true); }
  }
  async function send(agent: AgentApp) {
    if (!connected || !await agentSend.send(agent, text)) return;
    chosen(agent.id);
    close();
    notifications.success(`Sent to ${agent.name}. Follow along in your terminal.`);
  }

  const count = (number: number) => `${number} ${number === 1 ? 'picture' : 'pictures'}`;
  const adding = usable.findIndex(row => row.status === 'adding');
  const finalFocus = () => (incoming.returnFocus && document.querySelector<HTMLElement>(incoming.returnFocus)) || true;
  return <Dialog.Root open disablePointerDismissal onOpenChange={open => { if (!open) close(); }}>
    <Dialog.Portal>
      <Dialog.Backdrop className="ui-dialog-backdrop" />
      <Dialog.Popup className="help-dialog create-dialog add-pictures-dialog" initialFocus={nextStep} finalFocus={finalFocus}>
        <Dialog.Close render={<Button className="icon-button modal-close" aria-label="Close" disabled={busy} />}><Icon name="close" /></Dialog.Close>
        <Dialog.Title>{done ? `${count(added.length)} added` : 'Add pictures'}</Dialog.Title>
        {done ? <>
          <Dialog.Description>{added.length === 1 ? 'It is' : 'They are'} in the library of <bdi dir="auto" lang={textLang(name)}>{name}</bdi>, not on a page yet.</Dialog.Description>
          <ul className="add-pictures-added">{added.map(row => <li key={row.key}><Thumbnail file={row.file} /><bdi dir="auto" lang={textLang(row.title)}>{row.title}</bdi></li>)}</ul>
          <h3 className="add-pictures-next">Ask your agent to place {added.length === 1 ? 'it' : 'them'}</h3>
          <div className="create-field"><label htmlFor="picture-where">Where should {added.length === 1 ? 'it' : 'they'} go? <span className="muted">(optional)</span></label>
            <textarea ref={whereField} id="picture-where" dir="auto" lang={textLang(where)} rows={3} maxLength={4000} value={where} placeholder="For example, after the introduction." onChange={event => setWhere(event.target.value)} />
          </div>
          {manual && <><p className="field-error" role="alert">Copying isn’t available here. Select the prompt and copy it manually.</p>
            <textarea ref={prompted} className="prompt-example add-pictures-prompt" aria-label="Prompt for your agent" readOnly rows={6} value={text} /></>}
          {agentSend.error && <p className="field-error" role="alert">{agentSend.error}</p>}
          {connected && !agentSend.error && <AgentSetupLine agent={agents[0]} />}
          <div className="dialog-actions">
            <Button onClick={close}>Done</Button>
            <Button className={sendable ? undefined : 'primary'} onClick={() => void copy()}><Icon name={copied ? 'check' : 'copy'} size={16} />{copied ? 'Copied' : sendable ? 'Copy prompt' : 'Copy prompt for your agent'}</Button>
            <AgentSendButton agents={agents} sending={agentSend.sending} hint={connected ? undefined : 'Connection lost. Try again when OpenDoc is back.'} onSend={agent => void send(agent)} />
          </div>
          <span className="sr-only" role="status">{copied ? 'Prompt copied. Paste it into your agent.' : `${count(added.length)} added.`}</span>
        </> : <>
          <Dialog.Description>{fixedOwner ? <>To <bdi dir="auto" lang={textLang(name)}>{name}</bdi>. </> : ''}PNG or JPEG, up to 50 MB each. They go into the document’s library, not yet onto a page.</Dialog.Description>
          <form ref={form} onSubmit={event => void add(event)} aria-busy={busy} noValidate>
            {!fixedOwner && <div className="create-field" data-picture-document={owner ? 'set' : 'unset'}><span aria-hidden="true">Document</span><div className="purpose-select" inert={busy || added.length > 0 || undefined}>
              <SelectControl label="Document" value={owner ? documentId : ''} onValueChange={value => { setDocumentId(value); setMissing(''); }}
                items={[...(owner ? [] : [{ value: '', label: documents.length ? 'Choose a document' : 'No documents yet' }]), ...recentFirst(documents).map(item => ({ value: item.id, label: `${documentName(item)} · ${formatLabel(documentFormat(item))}` }))]} />
            </div></div>}
            <ul className="add-pictures-rows">{rows.map(row => <li key={row.key} data-status={row.refused ? 'refused' : row.status}>
              {row.refused ? <span className="add-pictures-thumb"><Icon name="image" size={24} /></span> : <Thumbnail file={row.file} />}
              <div className="add-pictures-row">
                <div className="add-pictures-name"><bdi dir="auto">{row.file.name}</bdi>
                  {row.status !== 'added' && <IconButton label={`Remove ${row.file.name}`} disabled={busy} onClick={() => { setRows(previous => previous.filter(item => item.key !== row.key)); form.current?.querySelector<HTMLElement>('.add-pictures-choose button')?.focus(); }}><Icon name="close" size={14} /></IconButton>}
                </div>
                {row.status === 'failed' && <p className="add-pictures-problem" role="alert"><span className="sr-only">{row.file.name}: </span>Not added. {row.error}</p>}
                {row.refused ? <p className="add-pictures-problem" role="alert"><span className="sr-only">{row.file.name}: </span>{row.refused}</p>
                  : row.status === 'added' ? <p className="add-pictures-state"><Icon name="check" size={14} />Added</p>
                  : <fieldset disabled={busy}>
                    <legend className="sr-only">{row.file.name}</legend>
                    <label htmlFor={`picture-title-${row.key}`}>Title</label>
                    <input id={`picture-title-${row.key}`} dir="auto" lang={textLang(row.title)} value={row.title} maxLength={200} required onChange={event => { change(row.key, { title: event.target.value }); setMissing(''); }} />
                    <label htmlFor={`picture-description-${row.key}`}>Short description</label>
                    <input id={`picture-description-${row.key}`} dir="auto" lang={textLang(row.description)} value={row.description} maxLength={4000} required placeholder="What does it show?" onChange={event => { change(row.key, { description: event.target.value }); setMissing(''); }} />
                    <label htmlFor={`picture-alt-${row.key}`}>Alternative text <span className="muted">(optional)</span></label>
                    <input id={`picture-alt-${row.key}`} dir="auto" lang={textLang(row.alt)} value={row.alt} placeholder="For someone who cannot see it." onChange={event => change(row.key, { alt: event.target.value })} />
                  </fieldset>}
                {row.status === 'adding' && <p className="add-pictures-state"><progress aria-label={`Adding ${row.file.name}`} />Adding…</p>}
              </div>
            </li>)}</ul>
            <input ref={picker} type="file" hidden accept={pictureAccept} multiple aria-label="Picture files" onChange={event => { choose(event.target.files); event.target.value = ''; }} />
            <div className="add-pictures-choose">
              <Button disabled={busy} onClick={() => picker.current?.click()}><Icon name="plus" size={16} />{rows.length ? 'Choose more files…' : 'Choose files…'}</Button>
              {!rows.length && <span className="muted">Or drop them here.</span>}
            </div>
            <div className="dialog-actions">
              {/* Beside the buttons, so that it is in view wherever the rows are scrolled to. */}
              {missing && <p className="field-error" role="alert">{missing}</p>}
              {!connected && <p className="field-error" role="status">Connection lost. What you entered is kept here.</p>}
              <Button disabled={busy} onClick={close}>{added.length ? 'Close' : 'Cancel'}</Button>
              {added.length > 0 && !busy && <Button data-picture-continue className={retry || !pending.length ? 'primary' : undefined} onClick={() => setDone(true)}>Continue with {count(added.length)}</Button>}
              {(pending.length > 0 || !added.length) && <Button className={retry && added.length ? undefined : 'primary'} type="submit" focusableWhenDisabled disabled={busy || !connected || !pending.length}>{busy ? 'Adding…' : retry ? 'Try again' : 'Add'}</Button>}
            </div>
          </form>
          <span className="sr-only" role="status">{adding >= 0 ? `Adding ${adding + 1} of ${usable.length}` : ''}</span>
        </>}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { textLang } from '../shared/language';
import type { Project } from '../shared/projects';
import { splitTags, typeLabel } from '../shared/tags';
import { formatLabel, type DocumentFormat } from '../shared/types';
import { api, ApiError } from './api';
import { CommentTime } from './CommentTime';
import { isolate } from './Tags';
import { Button, Dialog, SelectControl, useNotifications } from './ui';
import { Icon } from './ui/Icon';
import './trash.css';

/** One row of `GET /api/document-trash`. */
export interface TrashItem {
  restoreId: string; id: string; name?: string; title?: string; format: DocumentFormat;
  projectId: string | null; projectName?: string; projectMissing?: boolean; idTaken?: boolean; freeId?: string;
  tags?: string[]; problem?: string; deletedAt: string;
}

export const trashTitle = (item: TrashItem) => item.name ?? item.title ?? (item.id || 'Unreadable item');
/** A document and a presentation may share a title; their buttons still need distinct names. */
const restoreLabel = (item: TrashItem) => `Restore ${isolate(trashTitle(item))} (${item.format})`;
/** No project is a choice of its own; this value can never be a project ID. */
const noProject = '-';

function RestoreDialog({ item, projects, connected, busy, error, onClose, onRestore }: {
  item: TrashItem | null; projects: Project[]; connected: boolean; busy: boolean; error: string; onClose: () => void;
  onRestore: (item: TrashItem, choice: { projectId?: string | null; newId?: boolean }) => void;
}) {
  const [destination, setDestination] = useState(noProject);
  const restore = useRef<HTMLButtonElement>(null);
  const choice = useRef<HTMLDivElement>(null);
  // Where there is a project to choose, the focus starts on that choice.
  const first = () => item?.projectMissing ? choice.current?.querySelector<HTMLElement>('[role="combobox"]') ?? true : restore.current;
  useEffect(() => { setDestination(noProject); }, [item?.restoreId]);
  // A chosen project can be deleted while the dialog is open.
  const chosen = projects.some(project => project.id === destination) ? destination : noProject;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (item) onRestore(item, { ...(item.projectMissing ? { projectId: chosen === noProject ? null : chosen } : {}), ...(item.idTaken ? { newId: true } : {}) });
  }
  return <Dialog.Root open={Boolean(item)} onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <Dialog.Portal><Dialog.Backdrop className="ui-dialog-backdrop" />
      <Dialog.Popup className="help-dialog create-dialog trash-dialog" initialFocus={first} finalFocus={false}>
        <Dialog.Close render={<Button className="icon-button modal-close" aria-label="Close restore dialog" disabled={busy} />}><Icon name="close" /></Dialog.Close>
        <Dialog.Title>{item?.projectMissing ? 'Choose where to restore it' : 'Restore as a second copy?'}</Dialog.Title>
        <Dialog.Description render={<div />}>
          {item && <p className="trash-dialog-name"><bdi lang={textLang(trashTitle(item))}>{trashTitle(item)}</bdi></p>}
          {item?.projectMissing && <p>The project it was in no longer exists.</p>}
          {item?.idTaken && <p>A newer document uses the same folder name, so this one will be restored as <bdi>{item.freeId}</bdi>. Both are kept.</p>}
        </Dialog.Description>
        <form onSubmit={submit} aria-busy={busy}>
          {item?.projectMissing && <div className="create-field"><span>Project</span><div ref={choice} className="purpose-select" inert={busy || undefined}>
            <SelectControl label="Project" value={chosen} onValueChange={setDestination} items={[{ value: noProject, label: 'No project' }, ...projects.map(project => ({ value: project.id, label: project.name }))]} />
          </div></div>}
          {error && <p className="field-error" role="alert">{error}</p>}
          <div className="dialog-actions"><Dialog.Close render={<Button disabled={busy} />}>Cancel</Dialog.Close><Button ref={restore} className="primary" type="submit" focusableWhenDisabled disabled={busy || !connected}>{busy ? 'Restoring…' : 'Restore'}</Button></div>
        </form>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}

/** Deleted documents and presentations. Nothing here removes anything for good. */
export function TrashBrowser({ projects, generation, connected, readOnly, onRestored }: {
  projects: Project[]; generation: number; connected: boolean; readOnly: boolean;
  /** Loads the restored document into the library before the notice offers to open it. */
  onRestored: (id: string) => Promise<unknown>;
}) {
  const [items, setItems] = useState<TrashItem[]>();
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState('');
  const notifications = useNotifications();
  const working = useRef(false);
  const page = useRef<HTMLElement>(null);
  /** The row whose button takes the focus once the list has redrawn; '' is the page's heading. */
  const focusRow = useRef<string | null>(null);
  const load = useCallback((signal?: AbortSignal) => api<{ entries: TrashItem[] }>('/api/document-trash', { signal }).then(result => {
    if (signal?.aborted) return undefined;
    setItems(result.entries); setFailure('');
    return result.entries;
  }, error => { if (!signal?.aborted) setFailure((error as Error).message); return undefined; }), []);
  // Every change in the workspace bumps the generation, so a delete elsewhere shows up here.
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, generation, connected, attempt]);
  useEffect(() => {
    const target = focusRow.current;
    if (target === null || asking) return;
    focusRow.current = null;
    (page.current?.querySelector<HTMLElement>(`[data-restore="${target}"]`) ?? page.current?.querySelector('h1'))?.focus();
  }, [items, asking]);

  async function restore(item: TrashItem, choice: { projectId?: string | null; newId?: boolean } = {}) {
    if (working.current || !connected) return;
    working.current = true; setBusy(item.restoreId); setDialogError('');
    try {
      const result = await api<{ id: string }>(`/api/document-trash/${item.restoreId}/restore`, { method: 'POST', body: JSON.stringify(choice) });
      const rows = items ?? [], index = rows.findIndex(row => row.restoreId === item.restoreId);
      const neighbor = rows.slice(index + 1).find(row => !row.problem) ?? rows.slice(0, index).reverse().find(row => !row.problem);
      focusRow.current = neighbor?.restoreId ?? '';
      setAsking(null);
      setItems(previous => previous?.filter(row => row.restoreId !== item.restoreId));
      await onRestored(result.id);
      notifications.success(`${isolate(trashTitle(item))} restored`, { label: 'Open', onClick: () => { location.hash = `document/${result.id}`; } });
    } catch (error) {
      // What is in the way may have changed since the list was read: read it again, then ask or say so.
      const blocked = error instanceof ApiError && Boolean(error.details?.projectMissing || error.details?.idTaken);
      const now = (await load())?.find(row => row.restoreId === item.restoreId);
      if (blocked && now) { setAsking(item.restoreId); setDialogError(asking ? (error as Error).message : ''); }
      else if (asking && now) setDialogError((error as Error).message);
      else { setAsking(null); focusRow.current = now?.restoreId ?? ''; notifications.error(`Couldn’t restore ${isolate(trashTitle(item))}. ${(error as Error).message}`); }
    } finally { working.current = false; setBusy(null); }
  }

  const count = items?.length ?? 0;
  return <section ref={page} className="library-content trash-content">
    <div className="library-heading"><h1 tabIndex={-1}>Trash</h1></div>
    {count > 0 && <p className="library-count" role="status">{count} deleted {count === 1 ? 'item' : 'items'}</p>}
    {failure && connected && <div className="trash-failure" role="alert"><p>Couldn’t load Trash. {failure}</p><Button onClick={() => setAttempt(value => value + 1)}>Try again</Button></div>}
    {count > 0 && <ul className="trash-list">{items!.map(item => {
      const title = trashTitle(item);
      const type = splitTags('documents', item.tags).type;
      const asks = item.projectMissing || item.idTaken;
      const project = item.projectId ? projects.find(project => project.id === item.projectId)?.name ?? item.projectName : undefined;
      return <li className="trash-row" key={item.restoreId}>
        <span className="trash-icon"><Icon name={item.format === 'presentation' ? 'monitor' : 'document'} size={18} /></span>
        <div className="trash-about">
          <h2 title={title}><bdi dir="auto" lang={textLang(title)}>{title}</bdi></h2>
          <p className="card-meta">
            {item.id && <><span>{formatLabel(item.format)}</span>{type && <span>{typeLabel(type)}</span>}
              <span className="trash-project" title={project}><Icon name="folder" size={13} />
                {project ? <bdi lang={textLang(project)}>{project}</bdi> : <span>{item.projectId ? 'A project' : 'No project'}</span>}
                {item.projectMissing && <span className="trash-gone">(deleted)</span>}
              </span></>}
            <span>Deleted <CommentTime value={item.deletedAt} /></span>
          </p>
          {item.problem && <p className="trash-problem">{item.problem} It can’t be restored here. Ask your agent to repair it.</p>}
        </div>
        {!readOnly && !item.problem && <Button data-restore={item.restoreId} aria-label={`${restoreLabel(item)}${asks ? '…' : ''}`} focusableWhenDisabled disabled={!connected || busy !== null}
          onClick={() => { if (asks) { setDialogError(''); setAsking(item.restoreId); } else void restore(item); }}>
          {busy === item.restoreId ? 'Restoring…' : asks ? 'Restore…' : 'Restore'}
        </Button>}
      </li>;
    })}</ul>}
    {items === undefined && (!failure || !connected) && <div className="empty-state" role="status"><h2>Loading Trash…</h2></div>}
    {items?.length === 0 && <div className="empty-state"><h2>Trash is empty</h2><p>Documents and presentations you delete stay here until you restore them.</p></div>}
    <RestoreDialog item={items?.find(item => item.restoreId === asking) ?? null} projects={projects} connected={connected} busy={busy !== null} error={dialogError}
      onClose={() => { focusRow.current = asking; setAsking(null); }} onRestore={(item, choice) => void restore(item, choice)} />
  </section>;
}

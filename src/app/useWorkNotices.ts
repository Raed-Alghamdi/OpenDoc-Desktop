import { useCallback, useEffect, useRef, useState } from 'react';
import { itemStatus, type TagsManifest } from '../shared/tags';
import { documentName, type Comment, type DocumentSummary } from '../shared/types';
import { api } from './api';
import { commentRounds, finishRound } from './commentRounds';
import { desktopBridge } from './desktopBridge';
import { belongsHere, markSettled, type PendingHandoff } from './pendingHandoffStore';
import { WorkWatch, type Notice } from './workWatch';

/**
 * Feeds the rules of workWatch.ts with what the page knows. The waiting cards turn when they say so, in both editions, and
 * their notices go to the desktop app, which shows them only while none of its windows has the focus; the browser edition
 * has no such call.
 */
export function useWorkNotices({ documents, tags, handoffs, loaded, generation, onOpen, onSettled }: {
  documents: DocumentSummary[]; tags: TagsManifest; handoffs: readonly PendingHandoff[]; loaded: boolean; generation: number;
  /** A notification was clicked. */
  onOpen: (documentId: string) => void;
  /** The agent is done with the documents these cards asked for. */
  onSettled: (handoffs: PendingHandoff[]) => void;
}) {
  const [bridge] = useState(() => (typeof window === 'undefined' ? undefined : desktopBridge()));
  const notify = bridge?.notify;
  const watch = useRef<WorkWatch>(undefined);
  watch.current ??= new WorkWatch(typeof document === 'undefined' || document.hasFocus());
  const timer = useRef(0);
  const ids = useRef<ReadonlySet<string>>(new Set());
  const page = useRef({ onOpen, onSettled });
  page.current = { onOpen, onSettled };

  const say = useCallback((notices: (Notice | undefined)[]) => { for (const notice of notices) if (notice) void notify?.(notice); }, [notify]);
  // Says what is due and sleeps until the next thing can be.
  const tick = useCallback(() => {
    window.clearTimeout(timer.current);
    say(watch.current!.due(Date.now()));
    const turned = markSettled(watch.current!.takeSettled(), ids.current);
    if (turned.length) page.current.onSettled(turned);
    const next = watch.current!.nextAt();
    if (next !== null) timer.current = window.setTimeout(tick, Math.max(250, next - Date.now()));
  }, [say]);

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!notify) return;
    const focus = () => { watch.current!.focus(true); tick(); };
    const blur = () => { watch.current!.focus(false); tick(); };
    window.addEventListener('focus', focus);
    window.addEventListener('blur', blur);
    watch.current!.focus(document.hasFocus());
    const stop = bridge?.onOpenDocument?.(event => page.current.onOpen(event.documentId));
    return () => { window.removeEventListener('focus', focus); window.removeEventListener('blur', blur); stop?.(); };
  }, [bridge, notify, tick]);

  useEffect(() => {
    if (!loaded) return;
    watch.current!.update(documents.map(document => {
      const status = itemStatus(tags, document.id);
      return { id: document.id, name: documentName(document), status: document.status, hash: document.artifact?.hash, updatedAt: document.updatedAt, final: status === 'final', draft: status === 'draft' };
    }), Date.now());
    // A card from another workspace may name a document this one has too.
    ids.current = new Set(documents.map(document => document.id));
    for (const handoff of handoffs) if (handoff.documentId && !handoff.settledAt && belongsHere(handoff, ids.current)) watch.current!.expect(handoff.documentId);
    tick();
  }, [loaded, documents, tags, handoffs, tick]);

  // Comments are not part of the library's list: each load asks for those of the documents that have a round open.
  useEffect(() => {
    if (!notify || !loaded) return;
    const controller = new AbortController();
    for (const { documentId, commentIds, at } of commentRounds()) {
      watch.current!.round(documentId, commentIds, at);
      void api<Comment[]>(`/api/documents/${encodeURIComponent(documentId)}/comments`, { signal: controller.signal }).then(comments => {
        if (controller.signal.aborted) return;
        const { done, notice } = watch.current!.comments(documentId, comments, Date.now());
        if (done) finishRound(documentId);
        say([notice]);
        tick();
      }, () => {});
    }
    return () => controller.abort();
  }, [notify, loaded, generation, say, tick]);
}

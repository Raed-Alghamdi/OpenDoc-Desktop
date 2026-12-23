import type { Comment } from '../shared/types';
import { api, ApiError, failureMessage } from './api';

type Status = 'open' | 'resolved';
interface Options {
  documentId: string;
  comment: Comment;
  status: Status;
  /** Stops a list read that is under way, so it cannot replace a newer answer. */
  hold: () => void;
  show: (comments: Comment[]) => void;
  notify: { success: (title: string, action?: { label: string; onClick: () => Promise<void> }) => unknown; error: (title: string) => unknown };
}

const card = (id: string) => `[data-comment-id="${CSS.escape(id)}"]`;
/** After the list has redrawn, focus goes to the first of these that can take it. */
function focusFirst(...selectors: string[]) {
  requestAnimationFrame(() => selectors.map(selector => document.querySelector<HTMLElement>(selector)).find(Boolean)?.focus({ preventScroll: true }));
}
/** The open comment that takes over from `id` in the list as it is shown: the one below it, else the one above. */
export function nextOpen(ids: readonly string[], id: string) {
  const at = ids.indexOf(id);
  return at < 0 ? ids[0] : ids[at + 1] ?? ids[at - 1];
}

/** Marks a comment resolved, or opens it again. Resolving offers Undo, as deleting a comment does. */
export async function changeCommentStatus({ documentId, comment, status, hold, show, notify }: Options) {
  const list = `/api/documents/${documentId}/comments`;
  const send = async (value: Status, version: number) => {
    hold();
    try {
      show(await api<Comment[]>(`${list}/${comment.id}`, { method: 'PATCH', body: JSON.stringify({ status: value, version }) }));
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409) throw error;
      // Someone else, such as an agent, changed it first: show what is there now and leave the choice to the reader.
      show(await api<Comment[]>(list));
      throw new Error('This comment changed elsewhere, so nothing was done. The list is up to date now.');
    }
  };
  const openIds = [...document.querySelectorAll<HTMLElement>('.comment-dock-panel .comment-card.open')].map(item => item.dataset.commentId!);
  try { await send(status, comment.version); }
  catch (error) { notify.error(failureMessage(error, `${status === 'resolved' ? 'Resolve' : 'Reopen'} it again once it reconnects.`)); return; }
  if (status === 'open') {
    focusFirst(`${card(comment.id)} .comment-jump:not(:disabled)`, `${card(comment.id)} .comment-status-toggle`, '#comment-dock-heading');
    notify.success('Comment reopened');
    return;
  }
  const next = nextOpen(openIds, comment.id);
  focusFirst(...(next ? [`${card(next)} .comment-status-toggle`] : []), '.resolved-comments-toggle', '#comment-dock-heading');
  notify.success('Comment resolved', { label: 'Undo', onClick: async () => {
    await send('open', comment.version + 1);
    notify.success('Comment reopened');
  } });
}

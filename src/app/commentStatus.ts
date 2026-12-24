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
/** Focus goes to the first of these that is there and can take it. */
function focusFirst(...selectors: string[]) {
  return () => selectors.map(selector => document.querySelector<HTMLElement>(`${selector}:not(:disabled)`)).find(Boolean)?.focus({ preventScroll: true });
}
/** The open comment that takes over from `id` in the list as it is shown: the one below it, else the one above. */
export function nextOpen(ids: readonly string[], id: string) {
  const at = ids.indexOf(id);
  return at < 0 ? ids[0] : ids[at + 1] ?? ids[at - 1];
}

/**
 * Marks a comment resolved, or opens it again. Resolving offers Undo, as deleting a comment does. Returns what moves the
 * keyboard on: call it once the list is drawn with its buttons enabled, or there is nothing yet that can take focus.
 */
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
  // A card whose comment is being edited has no Resolve button to move to.
  const openIds = [...document.querySelectorAll<HTMLElement>('.comment-dock-panel .comment-card.open:has(.comment-status-toggle)')].map(item => item.dataset.commentId!);
  try { await send(status, comment.version); }
  catch (error) {
    notify.error(failureMessage(error, `${status === 'resolved' ? 'Resolve' : 'Reopen'} it again once it reconnects.`));
    // Back to the comment, or to the group when someone else has resolved it.
    return focusFirst(`${card(comment.id)} .comment-status-toggle`, '.resolved-comments-toggle', '#comment-dock-heading');
  }
  if (status === 'open') {
    notify.success('Comment reopened');
    return focusFirst(`${card(comment.id)} .comment-jump`, `${card(comment.id)} .comment-status-toggle`, '#comment-dock-heading');
  }
  const next = nextOpen(openIds, comment.id);
  notify.success('Comment resolved', { label: 'Undo', onClick: async () => {
    await send('open', comment.version + 1);
    notify.success('Comment reopened');
  } });
  return focusFirst(...(next ? [`${card(next)} .comment-status-toggle`] : []), '.resolved-comments-toggle', '#comment-dock-heading');
}

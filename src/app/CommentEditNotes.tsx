import { textLang } from '../shared/language';
import type { CommentEdit } from './commentEdits';
import { Button } from './ui';

/** Under the field: the comment says something else than when its editing began, because an agent or another window changed it. */
export function ChangedComment({ now }: { now: string }) {
  return <p className="correction-note" role="status">This comment was changed while you were editing it. Save replaces what it says now: “<bdi dir="auto" lang={textLang(now)}>{now}</bdi>”</p>;
}

/** The comment itself is gone. Restored from Recently deleted, it has its field again. */
export function LostCommentEdit({ edit, onDiscard }: { edit: CommentEdit; onDiscard: () => void }) {
  const note = `lost-comment-edit-${edit.id}`;
  return <div className="comment-card" data-lost-comment-edit={edit.id}>
    <p className="correction-note" id={note} role="alert">The comment you were editing was deleted. Your text is kept here to copy or discard.</p>
    <textarea dir="auto" lang={textLang(edit.text)} aria-label="Your text" aria-describedby={note} value={edit.text} readOnly />
    <div className="correction-actions"><Button onClick={onDiscard}>Discard</Button></div>
  </div>;
}

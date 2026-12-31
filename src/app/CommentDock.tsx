import { useEffect, useRef, type ReactNode } from 'react';
import type { Comment, CommentTarget } from '../shared/types';
import { textLang } from '../shared/language';
import { blockName } from '../shared/history';
import { Button, IconButton } from './ui';
import { Icon } from './ui/Icon';
import { CommentHandoff } from './CommentHandoff';
import { CommentTime } from './CommentTime';
import { ResolvedComments } from './ResolvedComments';
import { ChangedComment, LostCommentEdit } from './CommentEditNotes';
import type { CommentEdit } from './commentEdits';
import './comment-dock.css';

/** One of the places a comment covers, in page order. */
export interface CommentDockPlace {
  target: CommentTarget;
  page?: number;
  kind: string;
  canJump: boolean;
  /** The place's wording changed and it could not be located again. */
  textChanged?: boolean;
}

export interface CommentDockItem {
  comment: Comment;
  page?: number;
  kind: string;
  /** Present for a comment on two or more places; the row then names them and jumps to each. */
  places?: CommentDockPlace[];
  canJump: boolean;
  /** The phrase a phrase comment is about. */
  quote?: string;
  /** The phrase's wording changed and it could not be located again. */
  textChanged?: boolean;
}

export interface CommentDockProps {
  pageLabel?: string;
  /** True when the list shows one component's comments instead of the whole document's. */
  filtered?: boolean;
  /** Open comments across the document, which the agent prompt asks to apply. */
  openCount?: number;
  /** The prompt was copied or sent: those comments are now with the agent. */
  onHandedOver?: () => void;
  agentPrompt?: string;
  heading: string;
  items: CommentDockItem[];
  error?: string;
  connected: boolean;
  changing: string | null;
  editing: CommentEdit | null;
  /** Kept wordings whose comment is no longer there. */
  lostEdits?: readonly CommentEdit[];
  onDiscardLost?: (id: string) => void;
  onEdit: (comment: Comment) => void;
  onEditText: (text: string) => void;
  onSaveEdit: (comment: Comment) => void | Promise<void>;
  /** Closes the field; what was typed in it is kept. */
  onLeaveEdit: () => void;
  /** Closes the field and gives up what was typed in it. */
  onCancelEdit: () => void;
  onDelete: (comment: Comment) => void | Promise<void>;
  /** Resolve an open comment, or open a resolved one again. */
  onStatus: (comment: Comment, status: 'open' | 'resolved') => void | Promise<void>;
  /** Without a target, jump to the comment's first place. */
  onJump: (comment: Comment, target?: CommentTarget) => void;
  /** Return from one component's comments to the whole document's. */
  onShowAll: () => void;
  onClose: () => void;
  /** Extra content after the list, such as recently deleted comments. */
  footer?: ReactNode;
}

const cardId = (id: string) => `comment-${id.replace(/[^\w-]/g, '_')}`;
/** A comment's opening words name its card; the full text joins the description only when they are cut short. */
function commentName(text: string) {
  const name = blockName(text, 60);
  return { name: name || 'Comment', shortened: name !== text.replace(/\s+/g, ' ').trim() };
}

/** The Comments tab of the side panel. The reader owns selection, drafts, and writes; this list only presents them. */
export function CommentDock({
  pageLabel = 'Page',
  filtered = false, openCount = 0, agentPrompt, onHandedOver,
  heading, items, error, connected, changing, editing, lostEdits = [], onDiscardLost,
  onEdit, onEditText, onSaveEdit, onLeaveEdit, onCancelEdit, onDelete, onStatus, onJump, onShowAll, onClose,
  footer,
}: CommentDockProps) {
  const editField = useRef<HTMLTextAreaElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const busy = changing !== null;
  const open = items.filter(item => item.comment.status === 'open');
  const resolved = items.filter(item => item.comment.status !== 'open');
  const editShown = items.some(item => item.comment.id === editing?.id);

  useEffect(() => { headingRef.current?.focus({ preventScroll: true }); }, [filtered]);
  const edited = useRef('');
  useEffect(() => {
    if (editing) { edited.current = editing.id; editField.current?.focus({ preventScroll: true }); return; }
    // Cancel and Escape take the field away with the keyboard in it: it goes back to that comment's Edit button.
    if (edited.current && document.activeElement === document.body) document.querySelector<HTMLElement>(`[data-comment-id="${CSS.escape(edited.current)}"] [aria-label="Edit comment"]`)?.focus({ preventScroll: true });
  }, [editing?.id]);
  // A comment that is deleted while its text is being typed takes the field away: the keyboard goes to where the words are now.
  const typedIn = useRef('');
  useEffect(() => {
    if (typedIn.current && typedIn.current === editing?.id && document.activeElement === document.body) document.querySelector<HTMLElement>(`[data-lost-comment-edit="${CSS.escape(typedIn.current)}"] textarea`)?.focus({ preventScroll: true });
  }, [lostEdits.length]);

  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      // Escape leaves a comment being edited first, then closes the panel. Only Cancel gives up the words.
      if (editShown) onLeaveEdit(); else onClose();
    };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [editShown, onLeaveEdit, onClose]);

  const card = ({ comment, page, kind, canJump, quote, textChanged, places }: CommentDockItem) => <article className={`comment-card ${comment.status}`} key={comment.id} data-comment-id={comment.id}>
        {editing?.id === comment.id ? <form onSubmit={event => {
          event.preventDefault();
          if (!connected || busy || !editing.text.trim() || editing.text.trim() === comment.text) return;
          void onSaveEdit(comment);
        }}>
          <textarea ref={editField} dir="auto" lang={textLang(editing.text)} aria-label="Edit comment" value={editing.text} maxLength={8000} readOnly={busy} onChange={event => { typedIn.current = editing.id; onEditText(event.target.value); }} />
          {comment.text !== editing.was && comment.text !== editing.text.trim() && <ChangedComment now={comment.text} />}
          <div className="correction-actions">
            <Button disabled={busy} onClick={onCancelEdit}>Cancel</Button>
            <Button className="primary" type="submit" disabled={!connected || busy || !editing.text.trim() || editing.text.trim() === comment.text}>{changing === comment.id ? 'Saving…' : 'Save'}</Button>
          </div>
        </form> : <div className="comment-row">
          {/* The button is named by the comment's opening words; where it is, its status, and its phrase describe it. */}
          <Button static className="comment-jump" disabled={!canJump || busy} onClick={() => onJump(comment)}
            aria-label={commentName(comment.text).name}
            aria-describedby={[`${cardId(comment.id)}-location`, quote && `${cardId(comment.id)}-quote`, commentName(comment.text).shortened && `${cardId(comment.id)}-text`].filter(Boolean).join(' ')}>
            <span className="comment-location" id={`${cardId(comment.id)}-location`}>
              <span className="comment-where">{places ? <><span>{places.length} places</span>{canJump && <Icon name="arrow" size={12} />}</>
                : page !== undefined ? <><span>{pageLabel} {page}</span><span aria-hidden="true">·</span><span className="comment-kind">{kind}</span>{canJump && <Icon name="arrow" size={12} />}</> : 'Component unavailable'}</span>
              {/* Status and age wrap together, so a narrow panel never strands the time on its own line. */}
              <span className="comment-state">
                <span className="comment-status">{comment.status === 'resolved' ? <><Icon name="check" size={11} />Resolved</> : 'Open'}</span>
                <CommentTime value={comment.createdAt} />
              </span>
            </span>
            {quote && <span className="comment-quote" id={`${cardId(comment.id)}-quote`}>on “<bdi dir="auto" lang={textLang(quote)}>{quote}</bdi>”{textChanged && <span className="comment-anchor-changed"><span aria-hidden="true">·</span> Text changed</span>}</span>}
            <span className="comment-text" id={`${cardId(comment.id)}-text`} dir="auto" lang={textLang(comment.text)}>{comment.text}</span>
          </Button>
          <div className="comment-row-actions">
            <IconButton label={comment.status === 'open' ? changing === comment.id ? 'Resolving comment…' : 'Resolve comment' : changing === comment.id ? 'Reopening comment…' : 'Reopen comment'} className="comment-status-toggle" disabled={!connected || busy} onClick={() => { void onStatus(comment, comment.status === 'open' ? 'resolved' : 'open'); }}><Icon name={comment.status === 'open' ? 'check' : 'undo'} size={15} /></IconButton>
            <IconButton label="Edit comment" disabled={!connected || busy} onClick={() => onEdit(comment)}><Icon name="edit" size={15} /></IconButton>
            <IconButton label="Delete comment" className="delete-comment" disabled={!connected || busy} onClick={() => { void onDelete(comment); }}><Icon name="trash" size={15} /></IconButton>
          </div>
        </div>}
        {places && editing?.id !== comment.id && <ul className="comment-places" aria-label={`${places.length} places in this comment`}>
          {places.map((place, index) => <li key={index}>
            <Button static className="comment-place" disabled={!place.canJump || busy} onClick={() => onJump(comment, place.target)}
              aria-label={place.page !== undefined ? `Go to ${pageLabel.toLowerCase()} ${place.page}, ${place.kind}${place.textChanged ? ', text changed' : ''}` : 'Place unavailable'}>
              {place.page !== undefined ? <><span>{pageLabel} {place.page}</span><span aria-hidden="true">·</span><span className="comment-kind">{place.kind}</span>{place.textChanged && <><span aria-hidden="true">·</span><span className="comment-anchor-changed">Text changed</span></>}</> : <span>Unavailable</span>}
            </Button>
          </li>)}
        </ul>}
      </article>;

  return <section className="comment-popover comment-dock-panel" aria-labelledby="comment-dock-heading" onKeyDown={event => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      const form = (event.target as HTMLElement).closest('form');
      if (form) { event.preventDefault(); if (!busy) form.requestSubmit(); }
    }
  }}>
    {/* The Comments tab already names the whole list, so its heading is only read aloud there. */}
    <div className={`reader-panel-heading${filtered ? '' : ' sr-only'}`}>
      {filtered && <IconButton label="All comments" className="reader-panel-back" onClick={onShowAll}><Icon name="left" size={15} /></IconButton>}
      <h2 id="comment-dock-heading" ref={headingRef} tabIndex={-1}>{heading}</h2>
    </div>
    <div className="comment-dock-content">
      {error && <p className="comment-error" role="alert">{error}</p>}
      {lostEdits.map(edit => <LostCommentEdit key={edit.id} edit={edit} onDiscard={() => { onDiscardLost?.(edit.id); headingRef.current?.focus({ preventScroll: true }); }} />)}
      {open.map(card)}
      {!items.length && <div className="no-comments">
        <p><strong>{filtered ? 'No comments here yet' : 'No comments yet'}</strong></p>
        <p>{filtered ? 'Choose Comment in the selection bar to add one.' : `Select a component on the ${pageLabel.toLowerCase()}, or drag across words to choose a phrase, then choose Comment in the selection bar. Shift-click, or Shift-drag a box, to include several components in one comment.`} Your agent applies open comments and marks them resolved.</p>
      </div>}
      {!open.length && resolved.length > 0 && <div className="no-comments"><p><strong>{filtered ? 'No open comments here' : 'No open comments'}</strong></p></div>}
      <ResolvedComments count={resolved.length} hold={resolved.some(item => item.comment.id === editing?.id)}>{resolved.map(card)}</ResolvedComments>
      {footer}
    </div>
    {openCount > 0 && agentPrompt && <CommentHandoff openCount={openCount} prompt={agentPrompt} connected={connected} onHandedOver={onHandedOver} />}
  </section>;
}

import { desktopBridge } from './desktopBridge';
import { keptInMemory } from './documentKey';

/** The new wording of a saved comment (Edit comment). `was` is what the comment said when the editing began. */
export interface CommentEdit { id: string; text: string; was: string }
type EditStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const isEdit = (value: unknown): value is CommentEdit => {
  const edit = value as CommentEdit | null;
  return !!edit && typeof edit === 'object' && typeof edit.id === 'string' && typeof edit.text === 'string' && edit.text.length <= 8000 && typeof edit.was === 'string';
};

/**
 * The wordings that were typed and not saved, for each document the last one typed at the end. Like a comment that was not sent they last as
 * long as the tab, and the desktop app keeps a copy that survives the window (`changed` tells it).
 */
export function createCommentEditStore(storage: () => EditStorage | undefined = () => window.sessionStorage, memory = new Map<string, readonly CommentEdit[]>(), changed = () => {}) {
  const name = (document: string) => `opendoc:comment-edits:${document}`;

  function read(document: string): readonly CommentEdit[] {
    const cached = memory.get(document);
    if (cached) return cached;
    let edits: CommentEdit[] = [];
    try {
      const saved: unknown = JSON.parse(storage()?.getItem(name(document)) ?? '[]');
      if (Array.isArray(saved)) edits = saved.filter(isEdit).map(({ id, text, was }) => ({ id, text, was }));
    } catch { /* Unavailable storage and malformed data must not interrupt writing. */ }
    memory.set(document, edits);
    return edits;
  }

  function write(document: string, edits: readonly CommentEdit[]) {
    memory.set(document, edits);
    try {
      if (edits.length) storage()?.setItem(name(document), JSON.stringify(edits)); else storage()?.removeItem(name(document));
    } catch { /* The page has them for as long as it is open. */ }
    changed();
  }

  /** Saved, or given up. */
  function drop(document: string, id: string) {
    const edits = read(document);
    if (edits.some(edit => edit.id === id)) write(document, edits.filter(edit => edit.id !== id));
  }

  /** An empty field, or text that says what the comment says (`now`), is nothing to keep. */
  function keep(document: string, edit: CommentEdit, now = edit.was) {
    if (!edit.text.trim() || edit.text.trim() === now.trim()) drop(document, edit.id);
    else write(document, [...read(document).filter(({ id }) => id !== edit.id), edit]);
  }

  /** What its comment says by now is saved, also where the answer to the save was lost. Returns the ids of those that went. */
  function settle(document: string, comments: readonly { id: string; text: string }[]): readonly string[] {
    const saved = read(document).filter(edit => comments.some(({ id, text }) => id === edit.id && text === edit.text.trim())).map(({ id }) => id);
    if (saved.length) write(document, read(document).filter(({ id }) => !saved.includes(id)));
    return saved;
  }

  return { read, keep, drop, settle, last: (document: string) => read(document).at(-1) ?? null };
}

export const commentEdits = createCommentEditStore(undefined, keptInMemory('opendoc:comment-edits:'), () => void desktopBridge()?.draftsChanged?.());

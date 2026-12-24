import type { DocumentState } from '../shared/types';

/**
 * What the page keeps for a document (unsaved edits, a typed comment, an open editor, a started export, "fill in") is kept
 * under this, not under the ID alone: a later document may get the same ID and must start with none of it.
 */
export const documentKey = ({ id, made }: Pick<DocumentState, 'id' | 'made'>) => made ? `${id}@${made}` : id;

const prefixes = ['opendoc:text-draft:', 'opendoc:saved-draft:', 'opendoc:comment-drafts:', 'opendoc:open-editor:', 'opendoc:export:'];

/** What an earlier version kept under the ID alone goes to the document that has the ID now, once: unsaved words outlast an update. */
export function adoptPlainKeys(id: string, key: string, storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = () => sessionStorage) {
  if (id === key) return;
  try {
    for (const prefix of prefixes) {
      const kept = storage().getItem(prefix + id);
      if (kept === null) continue;
      // editSession.ts encodes its keys.
      const next = prefix + (prefix === prefixes[0] ? encodeURIComponent(key) : key);
      if (storage().getItem(next) === null) storage().setItem(next, kept);
      storage().removeItem(prefix + id);
    }
  } catch { /* Without storage there is nothing to take over. */ }
}

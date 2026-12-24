import type { DocumentState } from '../shared/types';

type Identity = Pick<DocumentState, 'id' | 'made' | 'trashed'>;

/**
 * What the page keeps for a document (unsaved edits, a typed comment, an open editor, a started export, "fill in") is kept
 * under this, not under the ID alone: a later document may get the same ID and must start with none of it.
 */
export const documentKey = ({ id, made }: Identity) => made ? `${id}@${made}` : id;

/**
 * Which of `keys` the document had before, the last one first: those of its folder before git, a sync program or a copy made that
 * again, and the plain ID of an earlier version. A document in Trash keeps its own.
 */
export function earlierKeys(document: Identity, keys: readonly string[]) {
  const time = (key: string) => key === document.id ? 0 : key.startsWith(`${document.id}@`) ? Number(key.slice(document.id.length + 1)) : NaN;
  return keys.filter(key => time(key) >= 0 && key !== documentKey(document) && !document.trashed?.includes(time(key))).sort((a, b) => time(b) - time(a));
}

/** What the page keeps. The two of a draft go together: a save that was under way says nothing about another draft. */
const kinds = [['opendoc:text-draft:', 'opendoc:saved-draft:'], ['opendoc:comment-drafts:'], ['opendoc:open-editor:'], ['opendoc:export:']];
/** editSession.ts encodes its keys. */
const written = (kind: string, key: string) => kind + (kind === 'opendoc:text-draft:' ? encodeURIComponent(key) : key);

/** What was kept under an earlier key goes to the document's key, so that no unsaved word is ever out of sight. */
export function takeOver(document: Identity, storage: () => Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'> = () => sessionStorage) {
  try {
    const kept = storage();
    const names = Array.from({ length: kept.length }, (_, index) => kept.key(index) ?? '');
    const own = documentKey(document);
    for (const group of kinds) {
      const keys = group.flatMap(kind => names.filter(name => name.startsWith(kind)).map(name => decodeURIComponent(name.slice(kind.length))));
      const [from] = earlierKeys(document, keys);
      if (!from || keys.includes(own)) continue;
      for (const kind of group) {
        const value = kept.getItem(written(kind, from));
        if (value === null) continue;
        kept.setItem(written(kind, own), value);
        kept.removeItem(written(kind, from));
      }
    }
  } catch { /* Without storage there is nothing to take over. */ }
}

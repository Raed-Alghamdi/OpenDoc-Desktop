import { had } from '../shared/origin';
import type { DocumentState } from '../shared/types';
import { desktopBridge } from './desktopBridge';

export type Identity = Pick<DocumentState, 'id' | 'made' | 'trashed' | 'origin'>;

/** The key a document had before git, a sync program or a copy made its folder again, and the one it got then. */
const again = new Map<string, string>();
/** Where the page keeps now what it kept under `key`. */
export function followKey(key: string) {
  while (again.has(key)) key = again.get(key)!;
  return key;
}

/**
 * What the page keeps for a document (unsaved edits, a typed comment, an open editor, a started export, "fill in") is kept
 * under this, not under the ID alone: a later document may get the same ID and must start with none of it. Asked for each time
 * something is kept, because the document may have a new folder by then.
 */
export const documentKey = ({ id, made }: Identity) => followKey(made ? `${id}@${made}` : id);

/**
 * What the page keeps. The two of a draft go together: a save that was under way says nothing about another draft. So do the two of an open
 * editor.
 */
const kinds = [['opendoc:text-draft:', 'opendoc:saved-draft:'], ['opendoc:comment-drafts:'], ['opendoc:comment-edits:'], ['opendoc:open-editor:', 'opendoc:kept-text:'], ['opendoc:export:'], ['opendoc:filling-in:']] as const;
type Kind = typeof kinds[number][number];
/** Those of which the desktop app has a copy (desktop/src/main/drafts.mjs). */
const copied: readonly Kind[] = ['opendoc:text-draft:', 'opendoc:saved-draft:', 'opendoc:comment-drafts:', 'opendoc:comment-edits:', 'opendoc:kept-text:'];
/** editSession.ts encodes its keys. */
const written = (kind: Kind, key: string) => kind + (kind === 'opendoc:text-draft:' ? encodeURIComponent(key) : key);
/** The same for as long as the page is open, where the browser's storage is full or switched off. */
const memory = new Map<Kind, Map<string, unknown>>(kinds.flat().map(kind => [kind, new Map()]));
export const keptInMemory = <T>(kind: Kind) => memory.get(kind) as Map<string, T>;

/**
 * Which of `keys` the document had before, the last one first: those of its folder before that was made again or was in Trash,
 * and the plain ID of an earlier version or of a note made before it was listed. A document in Trash keeps its own.
 */
function earlierKeys(document: Identity, keys: readonly string[]) {
  const { id, made: now = Infinity, trashed, origin } = document, own = documentKey(document);
  return keys.map(key => { const [id, made = 0] = key.split('@'); return { key, id, made: Number(made) }; })
    .filter(folder => folder.key !== own && (folder.made
      ? folder.made < now && had(document, folder) && !(folder.id === id && trashed?.includes(folder.made))
      : folder.key === id && (origin?.from?.id ?? id) === id))
    .sort((a, b) => b.made - a.made).map(({ key }) => key);
}

type Kept = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>;

/** What was kept under an earlier key (`before`, when that is known) goes to the document's key, so that no unsaved word is ever out of sight. */
export function takeOver(document: Identity, storage: () => Kept = () => sessionStorage, before?: string) {
  const own = documentKey(document);
  let kept: Kept | undefined, names: string[] = [];
  try { const found = kept = storage(); names = Array.from({ length: found.length }, (_, index) => found.key(index) ?? ''); } catch { /* What this page load keeps is moved all the same. */ }
  for (const group of kinds) {
    const keys = group.flatMap(kind => [...memory.get(kind)!.keys(), ...names.filter(name => name.startsWith(kind)).map(name => decodeURIComponent(name.slice(kind.length)))]);
    const from = before ?? earlierKeys(document, keys)[0];
    if (!from || keys.includes(own)) continue;
    for (const kind of group) {
      const here = memory.get(kind)!;
      if (here.has(from)) { here.set(own, here.get(from)); here.delete(from); }
      try {
        const value = kept?.getItem(written(kind, from));
        if (!kept || value === null || value === undefined) continue;
        kept.setItem(written(kind, own), value);
        kept.removeItem(written(kind, from));
        if (copied.includes(kind)) void desktopBridge()?.draftsChanged?.();
      } catch { /* A full storage keeps it under the earlier key, where the next page load finds it. */ }
    }
  }
}

/** Each document as it was listed last. */
const last = new Map<string, Identity>();
/** Is `one` not `other` in a new folder, but another document? */
const isAnother = (one: Identity, { id, made = 0 }: Identity) => !!one.trashed?.includes(made) || !had(one, { id, made });

/** For every document of a new list, before it is shown. */
export function noteDocument(document: Identity, storage?: () => Kept) {
  const before = last.get(document.id);
  if (before && (!document.made || before.made === document.made)) return;
  last.set(document.id, document);
  if (!before?.made || isAnother(document, before) || isAnother(before, document)) { takeOver(document, storage); return; }
  const from = documentKey(before), to = `${document.id}@${document.made}`;
  // A folder that was there before may have the key already: a key that led to itself would never be left again.
  if (from !== to) { again.delete(to); again.set(from, to); }
  takeOver(document, storage, from);
}

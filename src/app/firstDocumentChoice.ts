import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { belongsHere, type PendingHandoff } from './pendingHandoffStore';

// The last step of a first start: a card that leads to the first document. It is a view preference of one person, kept
// like the waiting cards in this browser's storage and never in the workspace.

/** The documents a new workspace starts with (scripts/pack.mjs). Anything else is one the user made. */
export const starterDocuments = ['welcome', 'welcome-presentation'];
const storageKey = 'opendoc:first-document';

/** 'closed' by the user, or over because one was 'made'. */
export type FirstDocumentChoice = 'closed' | 'made';

/** What the card says about the documents a new workspace came with. Nothing when they are gone. */
export function examplesNote(documentIds: readonly string[]) {
  // They have one title and each page shows only one of them, so they are told apart by what they are.
  const [document, presentation] = starterDocuments.map(id => documentIds.includes(id));
  if (document && presentation) return 'The welcome document and presentation are examples.';
  return document ? 'The welcome document is an example.' : presentation ? 'The welcome presentation is an example.' : '';
}

export function firstDocumentShown({ documentIds, waiting, choice, asked, loaded, readOnly }: {
  documentIds: readonly string[];
  /** The agent is at work on something: its waiting card has the place, unless the card was asked for. */
  waiting: boolean;
  choice: FirstDocumentChoice | null;
  /** Asked for again from the menu: the documents there were then. It stays until another is made. */
  asked: readonly string[] | null;
  loaded: boolean; readOnly: boolean;
}) {
  if (!loaded || readOnly) return false;
  if (asked) return documentIds.every(id => asked.includes(id) || starterDocuments.includes(id));
  if (waiting || choice) return false;
  return documentIds.every(id => starterDocuments.includes(id));
}

let fallback: FirstDocumentChoice | null = null; // without storage the choice lasts for this page
let asked: readonly string[] | null = null; // only for this page: the next load is not asked
let askedAt = 0; // until the card has taken the keyboard for it
const listeners = new Set<() => void>();

export function firstDocumentChoice(): FirstDocumentChoice | null {
  try {
    const value = localStorage.getItem(storageKey);
    return value === 'closed' || value === 'made' ? value : null;
  } catch { return fallback; }
}

export function chooseFirstDocument(choice: FirstDocumentChoice) {
  fallback = choice;
  asked = null;
  try { localStorage.setItem(storageKey, choice); } catch { /* For this page only. */ }
  for (const listener of listeners) listener();
}

/** Help, Getting Started: the card again, whatever was said before. */
export function askForFirstDocument(documents: readonly { id: string }[]) {
  asked = documents.map(document => document.id);
  askedAt = Date.now();
  for (const listener of listeners) listener();
}

/** Whether the card that shows now was just asked for, once: the keyboard then goes to it, or nothing says it came. */
export function takeFocusRequest() {
  const just = Date.now() - askedAt < 5000; // not for a card that could not show then and turns up later
  askedAt = 0;
  return just;
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/**
 * Whether the card shows, and whether it was asked for (it then shows over a narrowed list too, or the menu would seem
 * to do nothing). `remember`: once a document was made, the card stays away, even when that document is deleted.
 * The desktop app asks for that; a browser's storage is shared by every workspace served from one address.
 */
export function useFirstDocument({ documents, handoffs, loaded, readOnly, remember }: {
  documents: readonly { id: string }[]; handoffs: readonly PendingHandoff[]; loaded: boolean; readOnly: boolean; remember: boolean;
}) {
  const choice = useSyncExternalStore(subscribe, firstDocumentChoice, () => null);
  const again = useSyncExternalStore(subscribe, () => asked, () => null);
  const ids = useMemo(() => documents.map(document => document.id), [documents]);
  const made = loaded && ids.some(id => !starterDocuments.includes(id));
  useEffect(() => { if (remember && made && !firstDocumentChoice()) chooseFirstDocument('made'); }, [remember, made]);
  const known = new Set(ids);
  return { examples: examplesNote(ids), shown: firstDocumentShown({ documentIds: ids, waiting: handoffs.some(handoff => !handoff.documentId && belongsHere(handoff, known)), choice, asked: again, loaded, readOnly }), asked: again !== null };
}

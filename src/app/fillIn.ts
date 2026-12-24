import { useState } from 'react';
import { DOCUMENT_ID_MAX_LENGTH } from '../shared/starters';
import type { TextTarget } from '../shared/selection';
import type { DocumentState } from '../shared/types';
import { documentKey, earlierKeys } from './documentKey';

// A document made from a template by hand. Until the tab closes, one click on its text opens the text editor, and a line says
// so until it is dismissed for good.

const openKey = 'opendoc:fill-in';
const dismissedKey = 'opendoc:fill-in-line';

/** The documents being filled in, for this tab; kept here too where storage is unavailable. */
const filling = new Set<string>();
function stored(): string[] {
  try { const value: unknown = JSON.parse(sessionStorage.getItem(openKey) ?? '[]'); return Array.isArray(value) ? value : []; } catch { return []; }
}
function keep(ids: string[]) {
  try { sessionStorage.setItem(openKey, JSON.stringify([...new Set(ids)])); } catch { /* This page load still knows. */ }
}
export function startFillingIn(id: string) {
  filling.add(id);
  keep([...stored(), id]);
}
export const isFillingIn = (id: string) => filling.has(id) || stored().includes(id);

/** A new document is noted by its ID, which is all there is then; the reader that opens it moves that to its key. */
export function claimFillingIn(document: Pick<DocumentState, 'id' | 'made' | 'trashed'>) {
  const key = documentKey(document);
  const before = earlierKeys(document, [...new Set([...filling, ...stored()])]);
  if (before.length) {
    for (const item of before) filling.delete(item);
    filling.add(key);
    keep([...stored().filter(item => !before.includes(item)), key]);
  }
  return isFillingIn(key);
}

export function useFillIn(document: DocumentState) {
  const [active] = useState(() => claimFillingIn(document));
  const [dismissed, setDismissed] = useState(() => { try { return localStorage.getItem(dismissedKey) === 'dismissed'; } catch { return false; } });
  function dismiss() {
    setDismissed(true);
    try { localStorage.setItem(dismissedKey, 'dismissed'); } catch { /* Gone for this visit. */ }
  }
  return { active, line: active && !dismissed, dismiss };
}

/**
 * The part of a component's text that can be replaced as a whole: its one value from the source. A text with fixed words
 * around it ("No. 12") gives the value alone, so typing over the selection is a change the editor accepts.
 */
export function replaceableRange(target: TextTarget | undefined) {
  const own = target?.runs.filter(run => run.source && !run.protected && run.source.value === target.text.slice(run.start, run.end));
  return own?.length === 1 ? { start: own[0].start, end: own[0].end } : undefined;
}

/** The ID the service would make from a name: what its Latin letters and digits leave. */
const derivedId = (name: string) => name.trim().normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[’']/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, DOCUMENT_ID_MAX_LENGTH).replace(/-$/, '');
/** A name whose ID says little or nothing of it: letters of another script (Arabic, say) are left out of an ID. */
const otherLetters = /(?=\p{L})(?!\p{Script=Latin})./u;

/**
 * The ID to ask for. A Latin name leaves it to the service, which refuses a name that is already in use. A name the ID cannot
 * carry would collide with every other such name, so it gets the first free number instead.
 */
export function handDocumentId(name: string, taken: ReadonlySet<string>): string | undefined {
  const derived = derivedId(name);
  if (derived && !otherLetters.test(name)) return undefined;
  const base = derived || 'document';
  for (let number = 1; ; number++) {
    const suffix = number === 1 ? '' : `-${number}`;
    const id = `${base.slice(0, DOCUMENT_ID_MAX_LENGTH - suffix.length).replace(/-$/, '')}${suffix}`;
    if (!taken.has(id)) return id;
  }
}

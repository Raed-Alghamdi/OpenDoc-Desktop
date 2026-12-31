import { desktopBridge } from './desktopBridge';
import type { OpenEditorRecord } from './editorRecovery';

const name = (document: string) => `opendoc:kept-text:${document}`;

/**
 * What stands in the open text editor and in neither the draft nor the document: the page could not take it in, and said "Your text is
 * kept here". `opendoc:open-editor:` is there as soon as an editor opens, for a reload. This is there only while words would be lost, and
 * the desktop app keeps a copy of it that survives the window.
 */
export function readKeptText(document: string): unknown {
  try { return JSON.parse(sessionStorage.getItem(name(document)) ?? 'null'); } catch { return null; }
}

/** Without a record there is nothing to keep (any more). */
export function keepText(document: string, record?: OpenEditorRecord) {
  const value = record ? JSON.stringify(record) : null;
  try {
    if (sessionStorage.getItem(name(document)) === value) return;
    if (value === null) sessionStorage.removeItem(name(document)); else sessionStorage.setItem(name(document), value);
  } catch { return; /* The editor has it for as long as the page is open. */ }
  void desktopBridge()?.draftsChanged?.();
}

import { desktopBridge } from './desktopBridge';

const key = 'opendoc:create-brief';

/**
 * The brief in New Document that was neither copied nor sent yet. Like a comment's draft it lasts as long as the tab, and the desktop app
 * keeps a copy that survives the window.
 */
export function readBrief() {
  try { return sessionStorage.getItem(key) ?? ''; } catch { return ''; }
}

export function keepBrief(text: string) {
  try { if (text) sessionStorage.setItem(key, text); else sessionStorage.removeItem(key); } catch { /* The dialog has it for as long as the page is open. */ }
  void desktopBridge()?.draftsChanged?.();
}

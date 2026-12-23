import { api } from './api';
import type { DesktopBridge } from './desktopBridge';
import { suggestedExportName, type ExportHistoryEntry, type SavedExport } from '../shared/export';
import { documentName, type DocumentState } from '../shared/types';

/** The newest saved PDF of exactly the render with this hash. The hash is that of the PDF's own bytes, so nothing has changed since. */
export function exportOfRender(entries: readonly ExportHistoryEntry[], hash: string) {
  return entries.find(entry => (entry.format ?? 'pdf') === 'pdf' && entry.available && entry.hash === hash);
}

/** The PDF to print: a saved export of what the reader shows, or a new one. */
export async function exportForPrinting(state: DocumentState): Promise<SavedExport> {
  const hash = state.artifact!.hash, path = `/api/documents/${state.id}/exports`;
  // A list that cannot be read only costs another copy; saving reports its own failure.
  const found = exportOfRender(await api<ExportHistoryEntry[]>(path, { signal: AbortSignal.timeout(12_000) }).catch(() => []), hash);
  return found ?? api<SavedExport>(path, { method: 'POST', body: JSON.stringify({ id: crypto.randomUUID(), hash, filename: suggestedExportName(documentName(state)), format: 'pdf' }), signal: AbortSignal.timeout(20_000) });
}

/**
 * The app prints the saved file itself. A browser shows it in `tab`, a tab opened at the click, whose viewer prints it.
 * Returns what the reader still needs to be told, if anything.
 */
export async function printSaved(saved: SavedExport, bridge: DesktopBridge | undefined, tab: Window | null): Promise<string> {
  if (!bridge?.printFile) {
    if (!tab) return 'Your browser blocked the new tab. Choose Open PDF to print.';
    tab.opener = null;
    tab.location.replace(`/api/exports/${saved.id}/open`);
    return 'The PDF is open in a new tab. Print it from there.';
  }
  const result = await bridge.printFile(saved.path);
  if (result === 'manual') return 'The PDF is open in its own window. Choose its print button.';
  if (result === 'refused') return 'OpenDoc couldn’t open the PDF to print it. Choose Show in folder and print it from there.';
  return '';
}

import { api } from './api';
import { desktopBridge } from './desktopBridge';
import type { ExportHistoryEntry, SavedExport } from '../shared/export';

/**
 * "Show in folder" for a saved export. The app selects the file itself; it answers nothing, so a file that is gone is
 * found here first. A browser asks the service, which can only open the folder on Linux.
 */
export async function showExportInFolder(saved: Pick<SavedExport, 'id' | 'documentId' | 'path'>, bridge = desktopBridge()) {
  if (!bridge?.showInFolder) { await api(`/api/exports/${saved.id}/reveal`, { method: 'POST', signal: AbortSignal.timeout(12_000) }); return; }
  const entries = await api<ExportHistoryEntry[]>(`/api/documents/${saved.documentId}/exports`, { signal: AbortSignal.timeout(12_000) });
  if (!entries.some(entry => entry.id === saved.id && entry.available)) throw new Error('This exported file is no longer available. Export a new copy.');
  await bridge.showInFolder(saved.path);
}

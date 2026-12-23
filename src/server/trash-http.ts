import type { IncomingMessage, ServerResponse } from 'node:http';
import { freeId, idTaken, listTrash, restoreDocument, RestoreBlocked, type TrashEntry } from './documents';
import { ProjectError, readProjects } from './projects';

type Send = (res: ServerResponse, value: unknown, status?: number) => void;
type Body = (req: IncomingMessage, limit?: number) => Promise<any>;

/** An entry with what is in the way of restoring it now, so the page can ask before it tries. */
export interface TrashListing extends TrashEntry { projectMissing?: true; idTaken?: true; freeId?: string }

export async function trashListing(root: string): Promise<TrashListing[]> {
  const entries = await listTrash(root);
  const manifest = await readProjects(root);
  return Promise.all(entries.map(async entry => {
    const project = manifest.projects.find(project => project.id === entry.projectId);
    const taken = Boolean(entry.id) && await idTaken(root, manifest, entry.id);
    return {
      ...entry, ...(project ? { projectName: project.name } : {}),
      ...(entry.projectId && !project ? { projectMissing: true as const } : {}),
      ...(taken ? { idTaken: true as const, freeId: await freeId(root, manifest, entry.id) } : {}),
    };
  }));
}

/**
 * Trash, called after the server's local-session write guard.
 * - `GET /api/document-trash` lists deleted documents, most recent first.
 * - `POST /api/document-trash/<restore-id>/restore` restores one. An optional JSON body `{ projectId, newId }` chooses another
 *   project (null for none) or allows a new ID; a refusal for either says which in `projectMissing` and `idTaken`.
 */
export async function handleTrashRequest(root: string, req: IncomingMessage, res: ServerResponse, url: URL, json: Send, body: Body, restored: (id: string) => Promise<void>): Promise<boolean> {
  if (url.pathname === '/api/document-trash' && req.method === 'GET') { json(res, { entries: await trashListing(root) }); return true; }
  const route = url.pathname.match(/^\/api\/document-trash\/([a-f0-9-]+)\/restore$/);
  if (route && req.method === 'POST') {
    const input = req.headers['content-type']?.startsWith('application/json') ? await body(req) : {};
    if (Object.keys(input).some(key => !['projectId', 'newId'].includes(key)) || (input.newId !== undefined && typeof input.newId !== 'boolean')) throw new ProjectError('Invalid restore request. Reload and try again.');
    let result;
    try { result = await restoreDocument(root, route[1], input); }
    catch (error) {
      if (!(error instanceof RestoreBlocked)) throw error;
      json(res, { error: error.message, projectMissing: error.projectMissing, idTaken: error.idTaken }, error.status); return true;
    }
    await restored(result.id); json(res, result); return true;
  }
  return false;
}

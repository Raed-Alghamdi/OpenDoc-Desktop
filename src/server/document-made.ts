import { lstat, readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { had, type DocumentOrigin } from '../shared/origin';
import { listTrash } from './documents';
import { atomicWrite } from './files';

/**
 * When a document's folder was made. An ID is used again after a delete (every Arabic name gets `document`), and this tells the
 * two apart. It goes with the folder to Trash and back, and through a restart or a remount. Not the inode: FAT makes those up at
 * each mount and ext4 gives a freed one to the next folder. A file system that does not know the time says 0: then nothing.
 *
 * Another time alone does not make it another document: git, a sync program and a copy put the same one into a new folder. The
 * earlier one is another document when it is in Trash, or by what OpenDoc has noted (`noteOrigin`).
 */
export const madeTime = (birthtimeMs: number) => birthtimeMs > 0 ? Math.round(birthtimeMs) : undefined;
export const madeOf = (folder: string) => stat(folder).then(info => madeTime(info.birthtimeMs), () => undefined);
export const folderMade = (root: string, id: string) => madeOf(resolve(root, 'documents', id));

/** When the folders of the documents in Trash were made, by the ID each had. */
export async function trashMade(root: string) {
  const times = new Map<string, number[]>();
  for (const { id, restoreId } of await listTrash(root).catch(() => [])) {
    const time = await madeOf(resolve(root, '.opendoc/trash', restoreId, 'document'));
    if (time) times.set(id, [...times.get(id) ?? [], time]);
  }
  return times;
}

/** What is noted, by ID. Without a note, a folder is taken for one that git, a sync program or a copy made again. */
type Origins = Record<string, unknown>;
const originsFile = (root: string) => resolve(root, '.opendoc/origins.json');
export async function readOrigins(root: string): Promise<Origins> {
  try {
    const info = await lstat(originsFile(root));
    const value = info.isFile() && info.size < 4_000_000 ? JSON.parse(await readFile(originsFile(root), 'utf8')) : null;
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

/** The tenth time in Trash and what was before it are not told apart any more. */
function valid(value: unknown, depth = 0): DocumentOrigin | undefined {
  const { since, from } = value as Partial<DocumentOrigin> ?? {};
  if (typeof since !== 'number' || depth > 9) return undefined;
  return { since, ...(typeof from?.id === 'string' && typeof from.until === 'number' && { from: { id: from.id, until: from.until, origin: valid(from.origin, depth + 1) } }) };
}

/** What is noted of the document whose folder was made then. A later note is about another one. */
export function originOf(origins: Origins, id: string, made?: number): DocumentOrigin | undefined {
  const origin = Object.hasOwn(origins, id) ? valid(origins[id]) : undefined;
  return made && had({ id, origin }, { id, made }) ? origin : undefined;
}

/**
 * From when `folder` was made, the ID is another document's than before: of a new one, of one that comes back from Trash
 * (`from`: its receipt, and the folder that was made when it was deleted), or of whoever gets it after a delete. Called under
 * the lock of the projects, before the document can be listed; never in the way.
 */
export async function noteOrigin(root: string, id: string, folder = resolve(root, 'documents', id), from?: { id: string; origin?: unknown; folder: string }) {
  const since = await madeOf(folder), until = from && await madeOf(from.folder);
  if (!since) return;
  const origin = valid({ since, from: until && { id: from.id, until, origin: from.origin } });
  await atomicWrite(originsFile(root), JSON.stringify({ ...await readOrigins(root), [id]: origin })).catch(() => {});
}

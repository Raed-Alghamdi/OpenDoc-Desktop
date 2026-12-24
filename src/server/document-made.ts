import { lstat, readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { DocumentState } from '../shared/types';
import { listTrash } from './documents';
import { atomicWrite } from './files';

/**
 * When a document's folder was made. An ID is used again after a delete (every Arabic name gets `document`), and this tells the
 * two apart. It goes with the folder to Trash and back, and through a restart or a remount. Not the inode: FAT makes those up at
 * each mount and ext4 gives a freed one to the next folder. A file system that does not know the time says 0: then nothing.
 *
 * Another time alone does not make it another document: git, a sync program and a copy put the same one into a new folder. The
 * earlier one is another document when it is in Trash, or when OpenDoc has made a folder for a new one since (`noteOrigin`).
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

/** By ID, the last folder that OpenDoc made itself. Without this record a folder is taken for one that git or a copy made. */
type Origins = Record<string, { made?: unknown; from?: { id?: unknown; made?: unknown } } | undefined>;
const originsFile = (root: string) => resolve(root, '.opendoc/origins.json');
export async function readOrigins(root: string): Promise<Origins> {
  try {
    const info = await lstat(originsFile(root));
    const value = info.isFile() && info.size < 4_000_000 ? JSON.parse(await readFile(originsFile(root), 'utf8')) : null;
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

/**
 * OpenDoc made this folder for a document that is new, whoever had the ID before, or for one that comes back from Trash under
 * another ID (`from`: what it was). Called under the lock of the projects, before the document can be listed; never in the way.
 */
export async function noteOrigin(root: string, id: string, folder = resolve(root, 'documents', id), from?: { id: string; made?: number }) {
  const made = await madeOf(folder);
  if (!made) return;
  await atomicWrite(originsFile(root), JSON.stringify({ ...await readOrigins(root), [id]: { made, ...(from?.made ? { from } : {}) } })).catch(() => {});
}

/** For the document whose folder was made then. Git or a copy may have made it again, but a folder noted later was another one. */
export function originOf(origins: Origins, id: string, made?: number): DocumentState['origin'] {
  const noted = Object.hasOwn(origins, id) ? origins[id] : undefined;
  if (!made || typeof noted?.made !== 'number' || noted.made > made) return undefined;
  const { from } = noted;
  return { made: noted.made, ...(typeof from?.id === 'string' && typeof from.made === 'number' ? { from: { id: from.id, made: from.made } } : {}) };
}

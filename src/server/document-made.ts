import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { listTrash } from './documents';

/**
 * When a document's folder was made. An ID is used again after a delete (every Arabic name gets `document`), and this tells the
 * two apart. It goes with the folder to Trash and back, and through a restart or a remount. Not the inode: FAT makes those up at
 * each mount and ext4 gives a freed one to the next folder. A file system that does not know the time says 0: then nothing.
 *
 * Another time alone does not make it another document: git, a sync program and a copy put the same one into a new folder. The
 * earlier one is another document when it is in Trash.
 */
export const madeTime = (birthtimeMs: number) => birthtimeMs > 0 ? Math.round(birthtimeMs) : undefined;
const made = (folder: string) => stat(folder).then(info => madeTime(info.birthtimeMs), () => undefined);
export const folderMade = (root: string, id: string) => made(resolve(root, 'documents', id));

/** When the folders of the documents in Trash were made, by the ID each had. */
export async function trashMade(root: string) {
  const times = new Map<string, number[]>();
  for (const { id, restoreId } of await listTrash(root).catch(() => [])) {
    const time = await made(resolve(root, '.opendoc/trash', restoreId, 'document'));
    if (time) times.set(id, [...times.get(id) ?? [], time]);
  }
  return times;
}

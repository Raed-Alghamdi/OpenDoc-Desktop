import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';

/**
 * When a document's folder was made. An ID is used again after a delete (every Arabic name gets `document`), and this tells the
 * two apart. It goes with the folder to Trash and back, and through a restart or a remount. Not the inode: FAT makes those up at
 * each mount and ext4 gives a freed one to the next folder. A file system that does not know the time says 0: then nothing.
 */
export const madeTime = (birthtimeMs: number) => birthtimeMs > 0 ? Math.round(birthtimeMs) : undefined;
export const folderMade = (root: string, id: string) => stat(resolve(root, 'documents', id)).then(info => madeTime(info.birthtimeMs), () => undefined);

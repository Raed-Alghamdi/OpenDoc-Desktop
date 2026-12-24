// Is the folder of the open workspace still where it was? A drive that is taken out, or a folder that a file manager or a sync
// client moves or deletes, says nothing by itself. No Electron import.
import { stat } from 'node:fs/promises';
import { join } from 'node:path';

// Anything else (no permission for a moment, a busy disk) says nothing about where the folder is.
const goneCodes = new Set(['ENOENT', 'ENOTDIR', 'ENOTCONN', 'ENXIO', 'ENODEV', 'ESTALE', 'EIO']);

/** The file that makes `root` a workspace: its marker, or package.json where it has none (opened read-only, never adopted). */
export async function workspaceFile(root) {
  const marker = join(root, '.opendoc', 'workspace.json');
  try { await stat(marker); return marker; } catch { return join(root, 'package.json'); }
}

/** What a folder that went while it was open is told with. */
export const folderGoneMessage = root => `The workspace folder is no longer there: \u2068${root}\u2069. If it is on a drive or a network share, connect that again, or put the folder back, and it opens by itself. If you moved it, choose Open existing workspace and pick it where it is now. Unsaved text edits are kept.`;

/**
 * Call `then` once, when `file` has been `'gone'` or `'there'` (`state`) for `times` looks in a row, so that a file that is being
 * replaced is not taken for a lost one. One look at a time: a disk that does not answer is waited for. Returns the function that stops.
 */
export function whenWorkspaceFile(file, state, then, { interval = 1500, times = 2, check = stat } = {}) {
  let seen = 0;
  let stopped = false;
  let timer;
  const later = () => { if (!stopped) { timer = setTimeout(look, interval); timer.unref?.(); } };
  async function look() {
    let now = 'there';
    try { await check(file); } catch (error) { now = goneCodes.has(error.code) ? 'gone' : 'unknown'; }
    if (stopped) return;
    seen = now === state ? seen + 1 : 0;
    if (seen < times) return later();
    stopped = true;
    then();
  }
  later();
  return () => { stopped = true; clearTimeout(timer); };
}

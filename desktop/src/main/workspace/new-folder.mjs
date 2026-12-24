// The folder a new workspace goes to. It is built inside that folder (first-run.mjs), and what `opendoc init` says when that
// cannot work is written for a terminal: these are the words for a person. No Electron import.
import { constants } from 'node:fs';
import { access, lstat, readdir, rm } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { isLeftover } from '../first-run.mjs';

const cannotWrite = 'OpenDoc cannot write to that folder. Choose another folder.';
const writable = path => access(path, constants.W_OK | constants.X_OK).then(() => true, () => false);

/** Why no workspace can be created at `target`, or null. Asked before anything is written. */
export async function newFolderProblem(target) {
  let info = null;
  try { info = await lstat(target); }
  catch (error) { if (error.code !== 'ENOENT') return cannotWrite; }
  if (info) {
    if (info.isSymbolicLink()) return 'That is a link to another place. Choose the folder itself, or a new one.';
    if (!info.isDirectory()) return 'That is a file. Choose a new or empty folder.';
    const entries = await readdir(target).catch(() => null);
    if (!entries) return cannotWrite;
    if (!entries.every(isLeftover)) return 'That folder already has files. Choose a new or empty folder.';
    return await writable(target) ? null : cannotWrite;
  }
  // It still has to be made, perhaps with some of the folders above it.
  let above = dirname(target);
  while (dirname(above) !== above && !await lstat(above).then(() => true, error => error.code !== 'ENOENT')) above = dirname(above);
  return await writable(above) ? null : 'OpenDoc cannot write to the folder that holds that one, so it cannot create a workspace there. Choose another folder.';
}

/**
 * What to say after `opendoc init` failed with `output` on its error stream. The copy it had prepared is removed: a new
 * workspace holds nothing of the user's.
 */
export async function initFailure(target, output) {
  const text = String(output ?? '');
  const stage = text.match(/Prepared files remain at (.+)\.$/m)?.[1];
  if (stage && dirname(stage) === dirname(target) && basename(stage).startsWith('.opendoc-init-')) await rm(stage, { recursive: true, force: true }).catch(() => {});
  const cause = text.split('\nThe destination was not overwritten.')[0].split('\n').map(line => line.trim()).filter(Boolean).at(-1);
  if (/\b(EACCES|EPERM|EROFS)\b/.test(cause ?? '')) return cannotWrite;
  if (/\bENOSPC\b/.test(cause ?? '')) return 'There is not enough free space to create the workspace there. Free some space, or choose another folder.';
  return `Creating the workspace failed${cause ? `: ${cause.replace(/[.]?$/, '.')}` : '.'} Try again in another new or empty folder.`;
}

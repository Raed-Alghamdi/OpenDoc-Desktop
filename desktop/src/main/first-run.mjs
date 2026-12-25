// The first workspace: the folder offered before the user has any, and creating a workspace so that giving up leaves
// nothing behind. No Electron, so the unit tests run all of it.
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { readPin } from './workspace/versions.mjs';

/** What OpenDoc's own setup calls a workspace in Documents (src/cli/init.ts). */
export const defaultName = 'My OpenDoc';
const holdingPrefix = '.opendoc-new-'; // where a workspace is built, inside the folder it is for

/** Whether `name`, in a folder for a new workspace, is what an interrupted creation left: it does not count, and the next one removes it. */
export const isLeftover = name => name.startsWith(holdingPrefix);

/** A workspace of this computer, or one that came from another (synced, copied) and has no marker here yet. */
async function holdsWorkspace(path) {
  try { if ((await stat(join(path, '.opendoc', 'workspace.json'))).isFile()) return true; } catch { /* no marker */ }
  try { return readPin(JSON.parse(await readFile(join(path, 'package.json'), 'utf8'))).ok; } catch { return false; }
}

/** A folder `opendoc init` would take: not there yet, or empty. What an interrupted creation left does not count. */
async function isFree(path) {
  try {
    if (!(await lstat(path)).isDirectory()) return false; // a file, or a link: init refuses both
    return (await readdir(path)).every(isLeftover);
  } catch (error) { return error.code === 'ENOENT'; }
}

/**
 * The folder to create a workspace in, inside `parent`: "My OpenDoc", or the next free "My OpenDoc 2", "My OpenDoc 3"…
 * `existing` is the workspace that has the plain name already, so it can be opened instead. `alsoIn` is one more folder to
 * look in for it: OpenDoc's own setup says "Documents" whatever the system calls that folder.
 */
export async function freeFolder(parent, { alsoIn } = {}) {
  const first = join(parent, defaultName);
  let existing;
  for (const path of [first, ...(alsoIn ? [join(alsoIn, defaultName)] : [])]) if (!existing && await holdsWorkspace(path)) existing = path;
  for (let number = 1; number < 1000; number++) {
    const path = number === 1 ? first : join(parent, `${defaultName} ${number}`);
    if (await isFree(path)) return { path, ...(existing ? { existing } : {}) };
  }
  return { path: first, ...(existing ? { existing } : {}) };
}

/** `freeFolder` for the welcome, which must not wait for a disk that does not answer (a synced or network Documents). */
export async function suggestFolder(parent, { alsoIn, wait = 2000 } = {}) {
  let timer;
  const late = new Promise(accept => { timer = setTimeout(accept, wait, { path: join(parent, defaultName) }); });
  try { return await Promise.race([freeFolder(parent, { alsoIn }), late]); } finally { clearTimeout(timer); }
}

/** What a folder the user picked means: itself when it is empty, a new folder inside it when it is not. */
export async function proposeFolder(chosen) {
  if (await holdsWorkspace(chosen)) return { existing: chosen };
  return await isFree(chosen) ? { path: chosen } : freeFolder(chosen);
}

/**
 * Create a workspace at `target` with `run(folder)` (`opendoc init`, resolving { code, stdout, stderr }). It is built in a
 * private folder inside the target and moved into place when it is complete, so that a creation that fails or is given up
 * (`signal`) leaves the computer as it was. Where that private folder cannot be made (no permission, not an empty folder),
 * `run` gets the target itself and says why in its own words. Resolves what `run` did (with `problem` when it is this that
 * failed, in words for a person), or { canceled: true }.
 */
export async function createFolderWorkspace({ target, run, signal }) {
  if (!(await isFree(target))) return run(target);
  let made; // the first folder that was not there before
  let holding;
  try {
    made = await mkdir(target, { recursive: true });
    await removeLeftovers(target);
    holding = await mkdtemp(join(target, holdingPrefix));
  } catch {
    await removeMade(target, made);
    return run(target);
  }
  let done = false;
  try {
    if (signal?.aborted) return { canceled: true };
    const into = join(holding, basename(target));
    const result = await run(into);
    if (signal?.aborted) return { canceled: true };
    const named = text => text.replaceAll(into, target);
    if (result.code !== 0) return { ...result, stdout: named(result.stdout), stderr: named(result.stderr) };
    const entries = await readdir(into);
    // `rename` replaces a file without a word, and the folder can be seen while it is made: a sync, or the user, may have used it.
    const there = new Set(await readdir(target));
    const clash = entries.find(entry => there.has(entry));
    if (clash) return { ...result, code: 1, problem: `“\u2068${clash}\u2069” was put into \u2068${target}\u2069 while the workspace was being made, so it was left as it is and no workspace was made there. Try again.` };
    for (const entry of entries) await rename(join(into, entry), join(target, entry));
    done = true;
    // Again: the `init` of an app that was killed runs on for a while, and can write after the first time.
    await removeLeftovers(target).catch(() => {});
    return result;
  } finally {
    await rm(holding, { recursive: true, force: true, maxRetries: 5 });
    if (!done) await removeMade(target, made);
  }
}

/** Remove what interrupted creations left in `target`: never anything but our own. */
async function removeLeftovers(target) {
  const left = (await readdir(target)).filter(isLeftover);
  for (const name of left) await rm(join(target, name), { recursive: true, force: true, maxRetries: 5 });
}

/** Remove the folders `mkdir` made (from `target` up to `made`), as long as they are empty. */
async function removeMade(target, made) {
  if (!made) return;
  for (let folder = target; ; folder = dirname(folder)) {
    try { await rmdir(folder); } catch { return; }
    if (folder === made) return;
  }
}

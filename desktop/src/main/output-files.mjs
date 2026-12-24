// Which files the workspace page may hand back to the app, to show in the file manager or to print: what OpenDoc saved in the workspace's output folder.
// Nothing here needs Electron, so the unit tests read it directly.
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';

/**
 * A path that is absolute and, once every link in it is resolved, is a regular file inside the open workspace's output/.
 * Resolves the real path, or null. A link in the path or in the folders above it that leads anywhere else is refused,
 * because the real path then falls outside `<workspace>/output`.
 */
export async function outputFile(workspaceRoot, path) {
  if (typeof path !== 'string' || path.length === 0 || path.includes('\0') || !isAbsolute(path)) return null;
  try {
    const output = join(await realpath(workspaceRoot), 'output');
    const real = await realpath(path);
    if (!real.startsWith(output + sep)) return null;
    if (!(await stat(real)).isFile()) return null;
    return real;
  } catch { return null; }
}

export async function printablePdf(workspaceRoot, path) {
  const real = await outputFile(workspaceRoot, path);
  return real && /\.pdf$/i.test(real) ? real : null;
}

// What the user's own shell runs as `opendoc`, against this install's command. An old copy that comes first on the PATH
// is what agents run, and nothing else would say so. Files are read, never run, and the shell's own files are never
// opened: the shell is asked for its PATH (cli-shim.mjs, shellPath). No Electron import.
import { constants } from 'node:fs';
import { access, open, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { commandName, readMacShimTarget, readShimTarget, shellPath, shimMarker, userBinDirectory } from './cli-shim.mjs';
import { isMiseShim } from './integrations/detect.mjs';

/** The words that mark the launcher of the Linux packages (resources/cli/opendoc). */
const packageMarker = 'the agent command of the Linux packages';

const realOf = path => realpath(path).catch(() => resolve(path));
const exists = path => stat(path).then(() => true, () => false);

/** The first runnable `opendoc` along a PATH, as a shell finds it, or null. */
async function firstOnPath(pathValue) {
  for (const entry of String(pathValue ?? '').split(':')) {
    if (!isAbsolute(entry)) continue;
    const file = join(entry, commandName);
    try {
      if (!(await stat(file)).isFile()) continue;
      await access(file, constants.X_OK);
      return file;
    } catch { /* not here */ }
  }
  return null;
}

/** The start of a file as text; launchers are small, and nothing more is needed to name a program. */
async function head(file) {
  let handle;
  try {
    handle = await open(file, 'r');
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(8192), 0, 8192, 0);
    return buffer.toString('utf8', 0, bytesRead);
  } catch { return ''; }
  finally { await handle?.close(); }
}

/** OpenDoc's npm packages: the published name of each edition, and `opendoc`, the name a workspace gives them. */
const npmName = /^(?:@ryanyahya\/opendoc(?:-headless)?|opendoc)$/;
const inNodeModules = /\/node_modules\/(@ryanyahya\/opendoc(?:-headless)?|opendoc)\//;

/** The npm package a command belongs to: a link into it, or a package manager's script that names it. */
async function npmPackage(real, text) {
  const named = text.startsWith('#!') ? text.match(/["' ]((?:\/|\$basedir\/)[^"'\n]*node_modules\/(?:@ryanyahya\/opendoc(?:-headless)?|opendoc))\//)?.[1] : undefined;
  const starts = [dirname(real), ...(named ? [named.replace('$basedir', dirname(real))] : [])];
  for (let folder of starts) {
    for (let depth = 0; depth < 3; depth++, folder = dirname(folder)) {
      try {
        const found = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'));
        if (!npmName.test(found.name)) continue;
        return { name: found.name, version: /^[0-9A-Za-z.+-]{1,40}$/.test(found.version) ? found.version : null };
      } catch { /* no package here */ }
    }
  }
  const name = `${named ?? real}/`.match(inNodeModules)?.[1];
  return name ? { name, version: null } : null;
}

/** Is the file at `path` this install's command, and if not, what is it? */
async function examine(path, install) {
  const real = await realOf(path);
  const text = await head(real);
  const other = details => ({ state: 'other', path, ...details });
  if (text.includes(shimMarker)) {
    const mac = readMacShimTarget(text);
    const target = mac ?? readShimTarget(text);
    const own = install.kind === 'appimage' ? install.appImage : install.kind === 'mac' ? install.executable : null;
    if (target && own && await realOf(target) === await realOf(own)) return { state: 'ours', path };
    return other({ kind: 'app-launcher', target, targetMissing: Boolean(target) && !(await exists(target)) });
  }
  if (text.includes(packageMarker)) {
    // A copy of the packages' launcher runs the installed package. One inside another app folder runs that copy.
    const elsewhere = real.endsWith('/resources/cli/opendoc') && real !== await realOf(install.launcher ?? '');
    if (install.kind === 'package' && !elsewhere) return { state: 'ours', path };
    return other({ kind: 'package-launcher' });
  }
  if (await isMiseShim(path)) return other({ kind: 'mise' });
  const npm = await npmPackage(real, text);
  if (npm) return other({ kind: 'npm', ...npm });
  return other({ kind: 'unknown' });
}

/**
 * What `opendoc` means to the user's shell. Never throws, and runs nothing but the shell itself.
 *
 * @param options.install { kind: 'package' | 'appimage' | 'mac' | 'none', launcher, appImage, executable }: this install.
 *   `launcher` is the packages' launcher inside the app; `none` (a development run) is not checked.
 * @param options.env, shell the app's environment and the user's shell. `home`, `timeout`: for tests and messages.
 * @returns plain data:
 *   { state: 'ours', path }        the shell runs this install's command
 *   { state: 'other', path, kind, target?, targetMissing?, name?, version? }  another one comes first. kind: 'app-launcher' (a
 *       launcher of this app for another file), 'package-launcher', 'npm', 'mise' or 'unknown'
 *   { state: 'none' }              the shell finds no opendoc
 *   { state: 'unchecked' }         no shell answered, or there is no command to compare with
 */
export async function commandStatus({ install, env = process.env, shell = env.SHELL || '/bin/sh', timeout }) {
  try {
    if (!install || install.kind === 'none') return { state: 'unchecked' };
    // What the app's own start added to its environment is not in the user's terminal: Electron's switches, and an
    // AppImage's mount on the PATH.
    const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('ELECTRON_')));
    if (env.APPDIR) clean.PATH = String(env.PATH ?? '').split(':').filter(entry => entry !== env.APPDIR && !entry.startsWith(`${env.APPDIR}/`)).join(':');
    // Terminals start a login shell or an interactive one, and the two can differ: the interactive one is asked first.
    const answers = (await Promise.all(['-i', '-l'].map(mode => shellPath({ shell, mode, env: clean, timeout })))).filter(value => value !== null);
    if (!answers.length) return { state: 'unchecked' };
    let ours = null;
    for (const value of answers) {
      const path = await firstOnPath(value);
      if (!path) continue;
      const result = await examine(path, install);
      if (result.state === 'other') return result;
      ours ??= result;
    }
    return ours ?? { state: 'none' };
  } catch { return { state: 'unchecked' }; }
}

/** What to tell the user about a command that hides this app's. */
export function hiddenNotice(status, { install, home }) {
  const short = path => path?.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
  const what = {
    'app-launcher': status.target
      ? `It is an older OpenDoc Desktop launcher for ${short(status.target)}${status.targetMissing ? ', which is no longer there' : ''}.`
      : 'It is an older OpenDoc Desktop launcher.',
    'package-launcher': 'It is the command of another OpenDoc Desktop, installed as a system package.',
    npm: `It is the npm package ${status.name}${status.version ? ` ${status.version}` : ''}.`,
    mise: 'It was made by mise, a tool that manages program versions.',
    unknown: 'It is not from this app.',
  }[status.kind];
  const remedy = status.kind === 'package-launcher'
    ? 'Uninstall that package if you no longer use it, then open a new terminal.'
    : install.kind === 'mac'
      ? 'Remove or rename that file, choose Install Command-Line Tool, then open a new terminal.'
      : 'Remove or rename that file, then open a new terminal.';
  return {
    path: short(status.path),
    what,
    remedy,
    message: 'Agents on this computer run another opendoc.',
    detail: `Agents and terminals that run "opendoc" get this file, not this app's command:\n\n${short(status.path)}\n\n${what}\n\n${remedy} The app does not change or delete it.`,
  };
}

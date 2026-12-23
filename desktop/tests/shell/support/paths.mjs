import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const repo = resolve(here, '../../../..');
export const desktopDir = join(repo, 'desktop');
export const mainEntry = join(desktopDir, 'src/main/index.mjs');
// Everything the tests build (tarball, runtime, template workspace, copies) lives here; the repository ignores tmp/.
export const cache = process.env.OPENDOC_SHELL_TEST_CACHE ?? join(repo, 'tmp', 'shell-tests');
// A run that is split (run.mjs --parts) gives each part a number. A part has its own copy of Electron, unpacked app, work folder and
// results, because the tests find and end their processes by executable path and empty the work folder first. The rest is shared, and only read.
export const part = process.env.OPENDOC_TEST_PART ?? '';
const partDir = part ? join(cache, 'parts', part) : cache;
// The package's main export is the path of the real binary (not the .bin wrapper); process checks match on it.
export const installedElectron = realpathSync(createRequire(join(desktopDir, 'package.json'))('electron'));
export const electronExecutable = part ? join(partDir, 'electron', basename(installedElectron)) : installedElectron;
export const resultsDir = join(partDir, 'results');
export const runtimeDir = join(cache, 'runtime');
// The template workspace as the app makes one (`opendoc init --no-start` from the runtime: a link, no npm, no lock) and the one npm makes.
export const goldenWorkspace = join(cache, 'golden');
export const npmGoldenWorkspace = join(cache, 'golden-npm');
export const workDir = join(partDir, 'work');
// npm's cache for every `npm install` the tests run (the scratch HOME has none), so a run never touches the real ~/.npm.
export const npmCache = join(cache, 'npm-cache');
// A linux-unpacked layout (the app's executable, resources/runtime, resources/cli) the agent command is tested against:
// the Electron of this worktree with the test runtime, or a copy of a real build named by OPENDOC_SHELL_TEST_UNPACKED.
export const unpackedDir = join(partDir, 'unpacked');
export const unpackedExecutable = join(unpackedDir, 'opendoc-desktop');
export const cliResources = join(desktopDir, 'resources', 'cli');

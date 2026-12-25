#!/usr/bin/env node
// Run the shell tests the only way they may run: niced, on a virtual display, with a hard time limit, and with
// every leftover process of this worktree's Electron killed afterwards (matched by executable path).
//
//   node desktop/tests/shell/run.mjs              the Playwright tests (Electron under Xvfb)
//   node desktop/tests/shell/run.mjs --grep NAME  any Playwright argument goes through
//   node desktop/tests/shell/run.mjs --parts 4    the same tests in four parts at the same time (spec files after it narrow the run)
//   node desktop/tests/shell/run.mjs --unit       the unit tests (no Electron, no display)
//
// Several runs at the same time need a display number each: OPENDOC_TEST_DISPLAY=120 node desktop/tests/shell/run.mjs
// A split run takes that number for its first part and the ones after it for the others (300 and up when it is not set).
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopDir } from './support/paths.mjs';
import { readParts, specFiles, splitSpecs } from './support/parts.mjs';
import { killElectronProcesses } from './support/processes.mjs';
import { displayArguments, strippedVariables, virtualDisplayMarker } from './support/environment.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const limitSeconds = process.env.OPENDOC_SHELL_TEST_LIMIT ?? '1500';
// Lowest CPU and disk priority. macOS has no ionice, so it is left out where it is missing.
const hasIonice = spawnSync('sh', ['-c', 'command -v ionice'], { stdio: 'ignore' }).status === 0;
const gentle = ['nice', '-n', '19', ...(hasIonice ? ['ionice', '-c', '3'] : [])];

if (args[0] === '--unit') {
  // A temporary folder of its own, removed afterwards: a run leaves more than five hundred folders, which adds up where /tmp is small.
  const scratch = mkdtempSync(join(tmpdir(), 'opendoc-unit-'));
  // A glob, not the folder: Node 24 (the version CI pins) reads a folder argument as a module path.
  const result = spawnSync(gentle[0], [...gentle.slice(1), process.execPath, '--test', ...args.slice(1), join(here, 'unit', '*.test.mjs')], { stdio: 'inherit', env: { ...process.env, TMPDIR: scratch } });
  try { rmSync(scratch, { recursive: true, force: true }); } catch (error) { console.error(`Could not remove ${scratch}: ${error.message}`); }
  process.exit(result.status ?? 1);
}

const split = readParts(args);
if (split.parts) process.exit(await runParts(split));

const playwright = join(desktopDir, 'node_modules', '.bin', 'playwright');
const unset = strippedVariables.flatMap(name => ['-u', name]);
const command = [
  ...gentle,
  'timeout', '-s', 'KILL', limitSeconds,
  'xvfb-run', ...displayArguments(), '-s', '-screen 0 1600x1000x24 -nolisten tcp',
  'env', ...unset, `${virtualDisplayMarker}=1`,
  playwright, 'test', '-c', join(here, 'playwright.config.mjs'), ...args,
];
const result = spawnSync(command[0], command.slice(1), { stdio: 'inherit', cwd: desktopDir });
const left = killElectronProcesses();
if (left.length) console.error(`Killed ${left.length} Electron process(es) left behind: ${left.map(item => item.pid).join(', ')}`);
process.exit(result.status ?? 1);

/** Each part is a run of this script with its own number and display. Its output is printed when it ends, so the parts do not mix. */
async function runParts({ parts, files, rest }) {
  const { prepareShared } = await import('./support/global-setup.mjs');
  await prepareShared();
  const wanted = specFiles(here).filter(file => !files.length || files.some(name => file.name.endsWith(name)));
  if (!wanted.length) { console.error(`No spec file is named ${files.join(' or ')}.`); return 1; }
  const first = Number(process.env.OPENDOC_TEST_DISPLAY || 300);
  const started = Date.now();
  const results = await Promise.all(splitSpecs(wanted, parts).map((names, index) => new Promise(accept => {
    const env = { ...process.env, OPENDOC_TEST_PART: String(index + 1), OPENDOC_TEST_DISPLAY: String(first + index) };
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...names, ...rest], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const output = [];
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => output.push(chunk));
    child.once('close', code => {
      console.log(`\n--- part ${index + 1}: ${names.join(', ')}\n${Buffer.concat(output)}`);
      accept({ part: index + 1, code: code ?? 1, seconds: Math.round((Date.now() - started) / 1000) });
    });
  })));
  const failed = results.filter(result => result.code !== 0);
  console.log(`${results.map(result => `part ${result.part}: ${result.code === 0 ? 'passed' : 'FAILED'} in ${result.seconds} s`).join('\n')}`);
  return failed.length ? 1 : 0;
}

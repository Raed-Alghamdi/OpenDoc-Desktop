import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { inAppWords } from '../src/cli/app-help';
import { main, usageFor } from '../src/cli/main';
import { projectRoot } from './helpers';

/** A folder with a workspace in it whose installed application is this checkout, and an empty one beside it. */
async function folders(t: TestContext) {
  const base = await mkdtemp(resolve(tmpdir(), 'opendoc-app-help-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const workspace = resolve(base, 'workspace'), empty = resolve(base, 'empty');
  for (const folder of [empty, resolve(workspace, '.opendoc'), resolve(workspace, 'node_modules')]) await mkdir(folder, { recursive: true });
  const { version } = JSON.parse(await readFile(resolve(projectRoot, 'package.json'), 'utf8'));
  await writeFile(resolve(workspace, 'package.json'), JSON.stringify({ name: 'scratch', private: true, dependencies: { opendoc: `npm:@ryanyahya/opendoc@${version}` } }));
  await writeFile(resolve(workspace, '.opendoc/workspace.json'), '{"formatVersion":1}\n');
  await symlink(projectRoot, resolve(workspace, 'node_modules/opendoc'), 'dir');
  return { workspace, empty };
}

/** What the command prints. As the app runs it, it is on the app's own executable, which is Electron: only that is pretended here. */
function printed(asApp: boolean, args: string[], cwd: string) {
  const electron = 'data:text/javascript,Object.defineProperty(process,"versions",{value:{...process.versions,electron:"45.0.0"}})';
  const { stdout, stderr } = spawnSync(process.execPath, [...(asApp ? ['--import', electron] : []), resolve(projectRoot, 'bin/opendoc.mjs'), ...args], { cwd, encoding: 'utf8', timeout: 60_000 });
  return stdout + stderr;
}

test('the command itself says opendoc when the app runs it: in its help, in one command\'s help and in an error', async t => {
  const { workspace, empty } = await folders(t);
  for (const [args, cwd] of [[['--help'], empty], [['stop', '--help'], workspace], [['documents', 'list'], empty]] as const) {
    const app = printed(true, [...args], cwd), npm = printed(false, [...args], cwd);
    assert.match(npm, /npx /, `${args.join(' ')} from npm`);
    assert.match(app, /\bopendoc \w/, args.join(' '));
    assert.doesNotMatch(app, /npx/, args.join(' '));
  }
});

test('run by the desktop app, help names a command that exists there and keeps its columns', () => {
  const help = inAppWords(usageFor('normal'), 'opendoc');
  assert.doesNotMatch(help, /npx/);
  assert.match(help, /^ {2}opendoc init \[folder\]$/m);
  // Every description stays where the original has it.
  const columns = (text: string) => [...text.matchAll(/^ {2}(?:npx )?(opendoc .*?\S {2,})(?=\S)/gm)].map(match => match[0].length);
  assert.deepEqual(columns(help), columns(usageFor('normal')));
  assert.ok(columns(help).length > 15);
});

test('run from npm, nothing is changed', () => {
  assert.equal(inAppWords(usageFor('normal'), 'npx opendoc'), usageFor('normal'));
});

test('a workspace folder that is not there and a mistyped command are said in words, also outside a workspace', async t => {
  const folder = await mkdtemp(resolve(tmpdir(), 'opendoc-words-'));
  const before = process.cwd(), exit = process.exitCode, errors: string[] = [];
  t.mock.method(console, 'error', (line: string) => { errors.push(line); });
  t.after(async () => { process.chdir(before); process.exitCode = exit; await rm(folder, { recursive: true, force: true }); });
  process.chdir(folder);
  const missing = resolve(folder, 'nope');
  await main(['--workspace', missing, 'documents', 'list']);
  await main(['frobnicate']);
  assert.equal(errors[0], `The folder ${missing} was not found.`);
  assert.match(errors[1], /^Unknown command: frobnicate\./);
});

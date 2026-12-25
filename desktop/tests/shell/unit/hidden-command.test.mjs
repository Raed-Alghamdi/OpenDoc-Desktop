// What the user's shell runs as `opendoc` (hidden-command.mjs), with made-up installs under a scratch folder and a
// stand-in shell whose PATH the test chooses. Nothing that is found is ever run.
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CommandLineTool } from '../../../src/main/command-line-tool.mjs';
import { renderAppImageShim, renderMacShim } from '../../../src/main/cli-shim.mjs';
import { createConfig } from '../../../src/main/config.mjs';
import { commandStatus, hiddenNotice } from '../../../src/main/hidden-command.mjs';

const resources = join(dirname(fileURLToPath(import.meta.url)), '../../../resources/cli');
const template = await readFile(join(resources, 'opendoc-appimage.sh'), 'utf8');
const launcherText = await readFile(join(resources, 'opendoc'), 'utf8');

async function program(file, content) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content, { mode: 0o755 });
  return file;
}

/**
 * A computer with a package install: the app's launcher and its copy in "usr/bin". `interactive` and `login` are the
 * PATHs of the two kinds of shell, as folder names under the scratch folder.
 */
async function computer({ interactive = ['usr/bin'], login = interactive } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'opendoc-hidden-'));
  const launcher = await program(join(base, 'opt', 'app', 'resources', 'cli', 'opendoc'), launcherText);
  const installed = await program(join(base, 'usr', 'bin', 'opendoc'), launcherText);
  const paths = list => list.map(folder => join(base, folder)).join(':');
  const shell = await program(join(base, 'shell'), `#!/bin/sh\nif [ "$1" = -i ]; then PATH='${paths(interactive)}'; else PATH='${paths(login)}'; fi\nshift 2\neval "$1"\n`);
  const home = join(base, 'home');
  const env = { PATH: '/usr/bin:/bin', SHELL: shell };
  const install = { kind: 'package', launcher };
  return { base, home, env, install, installed, check: (over = {}) => commandStatus({ install, env, ...over }) };
}

test('this app\'s command first, however it is reached, is ours', async () => {
  const pc = await computer({ interactive: ['home/bin', 'usr/bin'] });
  assert.deepEqual(await pc.check(), { state: 'ours', path: pc.installed });
  await mkdir(join(pc.home, 'bin'), { recursive: true });
  await symlink(pc.installed, join(pc.home, 'bin', 'opendoc'));
  assert.deepEqual(await pc.check(), { state: 'ours', path: join(pc.home, 'bin', 'opendoc') });
});

test('an old AppImage launcher of this app before the package\'s command is what agents run', async () => {
  const pc = await computer({ interactive: ['home/.local/bin', 'usr/bin'] });
  const gone = join(pc.home, 'Applications', 'opendoc-desktop-0.5.0.AppImage');
  const old = await program(join(pc.home, '.local', 'bin', 'opendoc'), renderAppImageShim(template, gone));
  const status = await pc.check();
  assert.deepEqual(status, { state: 'other', path: old, kind: 'app-launcher', target: gone, targetMissing: true });
  const notice = hiddenNotice(status, { install: pc.install, home: pc.home });
  assert.match(notice.detail, /~\/\.local\/bin\/opendoc\n/);
  assert.match(notice.detail, /another OpenDoc Desktop launcher for ~\/Applications\/opendoc-desktop-0\.5\.0\.AppImage, which is no longer there/);
  assert.match(notice.detail, /Remove or rename that file.*does not change or delete it/);
  await program(gone, 'x');
  assert.equal((await pc.check()).targetMissing, false);
});

test('an AppImage\'s own launcher is ours; one for another file is not; a Mac\'s is compared with its app', async () => {
  const pc = await computer({ interactive: ['home/.local/bin'] });
  const appImage = await program(join(pc.home, 'now.AppImage'), 'x');
  const file = join(pc.home, '.local', 'bin', 'opendoc');
  await program(file, renderAppImageShim(template, appImage));
  assert.equal((await pc.check({ install: { kind: 'appimage', appImage } })).state, 'ours');
  assert.equal((await pc.check({ install: { kind: 'appimage', appImage: join(pc.home, 'newer.AppImage') } })).kind, 'app-launcher');
  await program(file, renderMacShim({ executable: appImage, runtime: '/r' }));
  assert.equal((await pc.check({ install: { kind: 'mac', executable: appImage } })).state, 'ours');
  assert.equal((await pc.check({ install: { kind: 'mac', executable: '/elsewhere' } })).state, 'other');
});

test('a package\'s launcher hides an AppImage\'s command, and another app folder\'s hides a package\'s', async () => {
  const pc = await computer();
  const status = await pc.check({ install: { kind: 'appimage', appImage: '/x.AppImage' } });
  assert.deepEqual([status.state, status.kind], ['other', 'package-launcher']);
  assert.match(hiddenNotice(status, { install: { kind: 'appimage' }, home: pc.home }).detail, /Uninstall that package/);
  assert.equal((await pc.check({ install: { kind: 'package', launcher: '/somewhere/else' } })).state, 'ours', 'a copy runs the installed package');
  const other = await computer({ interactive: ['opt/app/resources/cli'] });
  assert.equal((await other.check({ install: { kind: 'package', launcher: pc.install.launcher } })).state, 'other');
});

test('an npm package is named with its version, as a link or a package manager\'s script, and is not run', async () => {
  // As `npm install --global` leaves them: under the published name of either edition, or under a workspace's alias for it.
  for (const [folder, name] of [['@ryanyahya/opendoc', '@ryanyahya/opendoc'], ['@ryanyahya/opendoc-headless', '@ryanyahya/opendoc-headless'], ['opendoc', '@ryanyahya/opendoc']]) {
    const pc = await computer({ interactive: ['npm/bin', 'usr/bin'] });
    const cli = await program(join(pc.base, 'npm', 'lib', 'node_modules', folder, 'bin', 'opendoc.mjs'), `#!/bin/sh\ntouch '${join(pc.base, 'RAN')}'\n`);
    await writeFile(join(cli, '..', '..', 'package.json'), JSON.stringify({ name, version: '0.5.2' }));
    await mkdir(join(pc.base, 'npm', 'bin'), { recursive: true });
    await symlink(cli, join(pc.base, 'npm', 'bin', 'opendoc'));
    const status = await pc.check();
    assert.deepEqual(status, { state: 'other', path: join(pc.base, 'npm', 'bin', 'opendoc'), kind: 'npm', name, version: '0.5.2' });
    assert.ok(hiddenNotice(status, { install: pc.install, home: pc.home }).detail.includes(`It is the npm package ${name} 0.5.2.`));
    assert.ok(!(await readdir(pc.base)).includes('RAN'));
  }
  const script = await computer({ interactive: ['pnpm'] });
  for (const folder of ['@ryanyahya/opendoc', 'opendoc']) {
    await program(join(script.base, 'pnpm', 'opendoc'), `#!/bin/sh\nexec node "$basedir/global/node_modules/${folder}/bin/opendoc.mjs" "$@"\n`);
    const status = await script.check();
    assert.deepEqual([status.kind, status.name, status.version], ['npm', folder, null]);
    assert.ok(hiddenNotice(status, { install: script.install, home: script.home }).detail.includes(`It is the npm package ${folder}.`));
  }
});

test('anything else is unknown; a mise shim is named', async () => {
  const pc = await computer({ interactive: ['a'] });
  await program(join(pc.base, 'a', 'opendoc'), '\u007fELF\u0000\u0001');
  assert.equal((await pc.check()).kind, 'unknown');
  await program(join(pc.base, 'a', 'opendoc'), '#!/bin/sh\nexec mise exec -- opendoc "$@"\n');
  assert.equal((await pc.check()).kind, 'mise');
});

test('either kind of shell counts, what cannot run is passed over, and no opendoc or no shell is not a warning', async () => {
  const pc = await computer({ interactive: ['usr/bin'], login: ['old', 'usr/bin'] });
  await program(join(pc.base, 'old', 'opendoc'), 'something');
  assert.equal((await pc.check()).state, 'other', 'the login shell runs another one');
  await chmod(join(pc.base, 'old', 'opendoc'), 0o644);
  assert.equal((await pc.check()).state, 'ours');
  await mkdir(join(pc.base, 'folder', 'opendoc'), { recursive: true });
  assert.deepEqual(await (await computer({ interactive: ['folder', 'nothing'] })).check(), { state: 'none' });
  assert.deepEqual(await pc.check({ env: { ...pc.env, SHELL: '/nonexistent/shell' } }), { state: 'unchecked' });
  assert.deepEqual(await pc.check({ install: { kind: 'none' } }), { state: 'unchecked' });
});

test('a shell that hangs is given up on', async () => {
  const pc = await computer();
  const shell = await program(join(pc.base, 'slow'), '#!/bin/sh\nsleep 30\n');
  const before = Date.now();
  assert.deepEqual(await pc.check({ env: { ...pc.env, SHELL: shell }, timeout: 300 }), { state: 'unchecked' });
  assert.ok(Date.now() - before < 5000);
});

test('the user is told once for each file, and not twice about one the app has just reported', async () => {
  const pc = await computer({ interactive: ['first', 'usr/bin'] });
  const file = await program(join(pc.base, 'first', 'opendoc'), 'something');
  const config = createConfig(join(pc.base, 'profile', 'config.json'));
  const shown = [];
  const tool = () => new CommandLineTool({ config, runtime: '/r', templatePath: join(pc.base, 'opt', 'app', 'resources', 'cli', 'opendoc-appimage.sh'), packaged: true, home: pc.home, env: pc.env, platform: 'linux', show: async options => { shown.push(options); return { response: 0 }; }, log: () => {} });
  assert.equal((await tool().warnIfHidden({ action: 'none' })).state, 'other');
  await tool().warnIfHidden({ action: 'none' });
  assert.equal(shown.length, 1);
  assert.equal(shown[0].title, 'The opendoc command');
  assert.deepEqual((await config.read()).commandLineNotices, { [file]: true });
  // Another file that hides the command is news.
  await chmod(file, 0o644);
  const second = await program(join(pc.base, 'second', 'opendoc'), 'something');
  const moved = await computer({ interactive: ['usr/bin'] });
  pc.env.SHELL = await program(join(moved.base, 'shell2'), `#!/bin/sh\nPATH='${dirname(second)}'\nshift 2\neval "$1"\n`);
  await tool().warnIfHidden({ action: 'foreign', path: second });
  assert.equal(shown.length, 1, 'the launch has just said this file is in the way');
  await tool().warnIfHidden({ action: 'none' });
  assert.equal(shown.length, 2);
});

test('a development run checks nothing', async () => {
  const pc = await computer({ interactive: ['first'] });
  await program(join(pc.base, 'first', 'opendoc'), 'something');
  const tool = new CommandLineTool({ config: createConfig(join(pc.base, 'config.json')), runtime: '/r', templatePath: join(resources, 'opendoc-appimage.sh'), home: pc.home, env: pc.env, platform: 'linux', show: async () => assert.fail('nothing to say') });
  assert.deepEqual(await tool.warnIfHidden({ action: 'none' }), { state: 'unchecked' });
});

test('a shell that answered and left something running in its files is still heard, without waiting for it', async () => {
  const pc = await computer({ interactive: ['first', 'usr/bin'] });
  await program(join(pc.base, 'first', 'opendoc'), 'something');
  // What an rc file that starts a helper does: the helper keeps the shell's output open after the shell has ended.
  const shell = await program(join(pc.base, 'leaves'), `#!/bin/sh\nsleep 20 &\nPATH='${join(pc.base, 'first')}'\nshift 2\neval "$1"\n`);
  const before = Date.now();
  assert.equal((await pc.check({ env: { ...pc.env, SHELL: shell }, timeout: 8000 })).state, 'other');
  assert.ok(Date.now() - before < 6000, `${Date.now() - before}`);
});

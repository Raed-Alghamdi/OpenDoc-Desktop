// What the Settings window reads and changes (settings.mjs), with the real config file and no Electron: the pinned
// workspace, values that are refused, and a file that cannot be written.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAppearance } from '../../../src/main/appearance.mjs';
import { createConfig, forgetWorkspace, rememberWorkspace, startingWorkspace } from '../../../src/main/config.mjs';
import { createSettings, saveProblem } from '../../../src/main/settings.mjs';

async function fixture(t, written, { updates, commandLine, aiApps, backups = [] } = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'opendoc-settings-'));
  const file = join(folder, 'config.json');
  if (written) await writeFile(file, JSON.stringify(written));
  const config = createConfig(file);
  t.after(async () => { await config.read(); await rm(folder, { recursive: true, force: true }); });
  const theme = { themeSource: 'system' };
  const appearance = createAppearance({ config, theme, log: () => {} });
  await appearance.load();
  const gone = new Set();
  const switched = [];
  const settings = createSettings({
    config, appearance,
    setAppearance: value => appearance.choose(value),
    updates: updates ?? { settingsState: { active: true, type: 'deb' }, setAutomatic: async value => { switched.push(value); await config.update({ checkForUpdates: value }); } },
    commandLine, aiApps: () => aiApps,
    listBackups: async () => backups,
    folderState: async path => gone.has(path) ? 'missing' : path.endsWith('plain') ? 'not-workspace' : 'ok',
    version: () => '0.6.1', build: () => 3,
  });
  const saved = async () => JSON.parse(await readFile(file, 'utf8').catch(() => '{}'));
  return { settings, config, file, saved, gone, theme, switched, appearance };
}

/** Writing fails as it does on a disk that refuses: the temporary file's name is taken by a folder. */
const blockWrites = file => mkdir(`${file}.${process.pid}.tmp`);

test('a new config shows the defaults', async t => {
  const { settings } = await fixture(t);
  const state = await settings.read();
  assert.equal(state.appearance, 'system');
  assert.deepEqual(state.workspace, { mode: 'last', current: null, choices: [] });
  assert.equal(state.upgradeWithoutAsking, false);
  assert.deepEqual(state.backups, { count: 0, size: null });
  assert.deepEqual(state.notifications, { on: true, supported: true });
  assert.deepEqual([state.updates.automatic, state.updates.version, state.updates.build, state.updates.lastCheck], [true, '0.6.1', 3, null]);
});

test('each switch is written through config.mjs, keeps unknown keys, and can be turned off again', async t => {
  const { settings, saved, switched, theme } = await fixture(t, { somethingNewer: { a: 1 } });
  for (const [name, value] of [['upgrade-without-asking', true], ['upgrade-without-asking', false], ['notifications', false], ['check-for-updates', false], ['appearance', 'dark']]) {
    assert.deepEqual(await settings.change(name, value), { ok: true }, `${name} ${value}`);
  }
  assert.deepEqual(await saved(), { somethingNewer: { a: 1 }, upgradeWithoutAsking: false, notifications: false, checkForUpdates: false, appearance: 'dark' });
  assert.deepEqual(switched, [false]);
  assert.equal(theme.themeSource, 'dark');
  assert.equal((await settings.read()).appearance, 'dark');
});

test('a value or a name the window has no business sending changes nothing', async t => {
  const { settings, saved } = await fixture(t, { recentWorkspaces: ['/a'] });
  for (const [name, value] of [['appearance', 'blue'], ['upgrade-without-asking', 'yes'], ['notifications', 1], ['check-for-updates', null], ['updateFeed', 'https://x'], ['__proto__', 1], ['toString', 1],
    ['agent-workspace', { mode: 'never' }], ['agent-workspace', { mode: 'pinned', path: '/etc' }], ['agent-workspace', { mode: 'pinned' }], ['agent-workspace', 'pinned']]) {
    assert.equal((await settings.change(name, value)).ok, false, `${name} ${JSON.stringify(value)}`);
  }
  assert.equal((await settings.pinFolder('relative/folder')).ok, false);
  assert.deepEqual(await saved(), { recentWorkspaces: ['/a'] });
});

test('a pinned workspace stays the agents\' one while others are opened, until "opened last" is chosen again', async t => {
  const { settings, config, saved } = await fixture(t);
  await rememberWorkspace(config, '/work/one');
  await rememberWorkspace(config, '/work/two');
  assert.deepEqual(await settings.change('agent-workspace', { mode: 'pinned', path: '/work/one' }), { ok: true });
  assert.equal((await settings.read()).workspace.mode, 'pinned');
  await rememberWorkspace(config, '/work/three');
  let value = await saved();
  assert.deepEqual([value.defaultWorkspace, value.lastWorkspace, value.recentWorkspaces[0]], ['/work/one', '/work/three', '/work/three']);
  assert.equal(startingWorkspace(value), '/work/three', 'the pin does not change what the next start opens');
  await settings.change('agent-workspace', { mode: 'last' });
  value = await saved();
  assert.deepEqual([value.defaultWorkspace, value.agentWorkspacePinned], ['/work/three', undefined]);
  await rememberWorkspace(config, '/work/two');
  assert.equal((await saved()).defaultWorkspace, '/work/two');
});

test('"one that stays" without a path holds on to the one in use, and forgetting it ends the pin', async t => {
  const { settings, config, saved } = await fixture(t, { defaultWorkspace: '/work/one' });
  assert.deepEqual(await settings.change('agent-workspace', { mode: 'pinned' }), { ok: true });
  // A config from before lastWorkspace: what a start opens is written down, so the pin does not decide it.
  assert.deepEqual(await saved(), { defaultWorkspace: '/work/one', lastWorkspace: '/work/one', agentWorkspacePinned: true });
  await forgetWorkspace(config, '/work/one');
  const value = await saved();
  assert.deepEqual([value.defaultWorkspace, value.agentWorkspacePinned], [undefined, undefined]);
});

test('a folder that is not a workspace is refused, and a pinned one that is gone is shown as missing', async t => {
  const { settings, saved, gone } = await fixture(t);
  assert.match((await settings.pinFolder('/work/plain')).message, /not a workspace yet/);
  assert.deepEqual(await saved(), {});
  assert.deepEqual(await settings.pinFolder('/work/one'), { ok: true });
  gone.add('/work/one');
  const { workspace } = await settings.read();
  assert.deepEqual([workspace.mode, workspace.current.state, workspace.choices.map(item => item.path)], ['pinned', 'missing', ['/work/one']]);
  assert.match((await settings.pinFolder('/work/one')).message, /no longer there/);
});

test('a file that cannot be written says why, and nothing changes, the appearance included', async t => {
  const { settings, file, saved, theme, appearance } = await fixture(t, { notifications: true, defaultWorkspace: '/w', recentWorkspaces: ['/w'] });
  const before = await saved();
  await blockWrites(file);
  for (const [name, value] of [['notifications', false], ['appearance', 'dark'], ['upgrade-without-asking', true], ['check-for-updates', false], ['agent-workspace', { mode: 'pinned' }]]) {
    const result = await settings.change(name, value);
    assert.equal(result.ok, false, name);
    assert.match(result.message, /^Not saved: /, name);
  }
  assert.deepEqual(await saved(), before);
  assert.deepEqual([theme.themeSource, appearance.value, (await settings.read()).appearance], ['system', 'system', 'system']);
  assert.equal(saveProblem({ code: 'EACCES' }), 'Not saved: the settings file cannot be written (permission denied).');
});

test('the backups are counted and measured', async t => {
  const { settings } = await fixture(t, undefined, { backups: [{ manifest: { bytes: 3 * 1024 * 1024 } }, { manifest: { bytes: 1024 * 1024 } }] });
  assert.deepEqual((await settings.read()).backups, { count: 2, size: '4.0 MB' });
});

test('the AI apps come from the app\'s records, by name', async t => {
  const app = (name, ...states) => ({ name, targets: states.map(state => ({ state })) });
  const { settings } = await fixture(t, undefined, { aiApps: { overview: async () => ({ apps: [app('Claude Code', 'available', 'connected'), app('Codex', 'broken'), app('Cursor', 'available')] }) } });
  assert.deepEqual(await settings.apps(), { connected: ['Claude Code'], attention: ['Codex'], problem: null });
});

test('the command row offers Install or Repair only where the app writes the command', async t => {
  let status = { state: 'none' };
  const commandLine = { installable: true, packaged: true, status: async () => status, notice: () => ({ path: '~/bin/opendoc', what: 'W.', remedy: 'R.' }) };
  const { settings } = await fixture(t, undefined, { commandLine });
  assert.equal((await settings.command()).action, 'install');
  status = { state: 'other', path: '/home/u/bin/opendoc' };
  assert.deepEqual(await settings.command(), { state: 'other', path: '~/bin/opendoc', version: '0.6.1', development: false, what: 'W.', remedy: 'R.', action: 'repair' });
  status = { state: 'ours', path: '/usr/bin/opendoc' };
  assert.equal((await settings.command()).action, null);
  commandLine.installable = false;
  status = { state: 'none' };
  assert.equal((await settings.command()).action, null);
});

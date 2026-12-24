import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createConfig, forgetLastWorkspace, forgetWorkspace, maxRecentWorkspaces, rememberWorkspace, setUpgradeWithoutAsking, startingWorkspace, upgradesWithoutAsking, withRecentWorkspace } from '../../../src/main/config.mjs';

const folder = () => mkdtemp(join(tmpdir(), 'opendoc-config-'));

test('reading a missing config gives an empty object', async () => {
  assert.deepEqual(await createConfig(join(await folder(), 'config.json')).read(), {});
});

test('the file is written with mode 0600 and atomically (no temporary file is left)', async () => {
  const dir = await folder();
  const config = createConfig(join(dir, 'nested', 'config.json'));
  await config.update({ checkForUpdates: true });
  assert.equal((await stat(config.file)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(join(dir, 'nested')), ['config.json']);
});

test('unknown keys survive an update', async () => {
  const dir = await folder();
  const file = join(dir, 'config.json');
  await writeFile(file, JSON.stringify({ updateFeed: 'https://example.com/feed', somethingNew: { a: 1 } }));
  const config = createConfig(file);
  await rememberWorkspace(config, '/work/one');
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { updateFeed: 'https://example.com/feed', somethingNew: { a: 1 }, defaultWorkspace: '/work/one', lastWorkspace: '/work/one', recentWorkspaces: ['/work/one'] });
});

test('the recent list is newest first, without duplicates, and capped at ten', () => {
  assert.deepEqual(withRecentWorkspace(['/b', '/a'], '/a'), ['/a', '/b']);
  let list = [];
  for (let index = 0; index < 15; index++) list = withRecentWorkspace(list, `/w${index}`);
  assert.equal(list.length, maxRecentWorkspaces);
  assert.equal(list[0], '/w14');
  assert.deepEqual(withRecentWorkspace('not a list', '/a'), ['/a']);
});

test('forgetting a workspace removes it from the list and from the default', async () => {
  const config = createConfig(join(await folder(), 'config.json'));
  await rememberWorkspace(config, '/one');
  await rememberWorkspace(config, '/two');
  assert.equal((await config.read()).defaultWorkspace, '/two');
  const next = await forgetWorkspace(config, '/two');
  assert.deepEqual(next, { lastWorkspace: null, recentWorkspaces: ['/one'] });
});

test('a launch opens what was open last, and the picker after Close Workspace, which leaves the default alone', async () => {
  const config = createConfig(join(await folder(), 'config.json'));
  await rememberWorkspace(config, '/one');
  assert.equal(startingWorkspace(await config.read()), '/one');
  await forgetLastWorkspace(config);
  assert.equal((await config.read()).defaultWorkspace, '/one', 'agents still use it');
  assert.equal(startingWorkspace(await config.read()), null);
  await rememberWorkspace(config, '/two');
  assert.equal(startingWorkspace(await config.read()), '/two');
});

test('a config from before lastWorkspace opens its default', () => {
  assert.equal(startingWorkspace({ defaultWorkspace: '/one' }), '/one');
  assert.equal(startingWorkspace({ defaultWorkspace: '/one', lastWorkspace: '/two' }), '/two');
  assert.equal(startingWorkspace({ defaultWorkspace: '/one', lastWorkspace: null }), null);
  assert.equal(startingWorkspace({}), null);
});

test('forgetting a workspace clears only what names it', async () => {
  const config = createConfig(join(await folder(), 'config.json'));
  await config.update({ defaultWorkspace: '/one', lastWorkspace: '/two', recentWorkspaces: ['/two', '/one'] });
  assert.deepEqual(await forgetWorkspace(config, '/two'), { defaultWorkspace: '/one', lastWorkspace: null, recentWorkspaces: ['/one'] });
  await config.update({ lastWorkspace: '/three' });
  assert.deepEqual(await forgetWorkspace(config, '/one'), { lastWorkspace: '/three', recentWorkspaces: [] });
});

test('concurrent updates are applied one after the other', async () => {
  const config = createConfig(join(await folder(), 'config.json'));
  await Promise.all(Array.from({ length: 8 }, (_, index) => rememberWorkspace(config, `/w${index}`)));
  assert.equal((await config.read()).recentWorkspaces.length, 8);
});

test('a damaged file is moved aside and replaced, never read as settings', async () => {
  const dir = await folder();
  const file = join(dir, 'config.json');
  await writeFile(file, '{ not json');
  const config = createConfig(file);
  assert.deepEqual(await config.read(), {});
  await config.update({ checkForUpdates: false });
  const names = await readdir(dir);
  assert.ok(names.some(name => name.startsWith('config.json.damaged-')));
  assert.deepEqual(await config.read(), { checkForUpdates: false });
});

test('upgradeWithoutAsking is a boolean that is false until the box is ticked, and other keys survive it', async () => {
  const config = createConfig(join(await folder(), 'config.json'));
  assert.equal(await upgradesWithoutAsking(config), false);
  await config.update({ updateFeed: 'https://example.com/feed' });
  await setUpgradeWithoutAsking(config, true);
  assert.equal(await upgradesWithoutAsking(config), true);
  assert.deepEqual(await config.read(), { updateFeed: 'https://example.com/feed', upgradeWithoutAsking: true });
  await config.update({ upgradeWithoutAsking: 'yes' });
  assert.equal(await upgradesWithoutAsking(config), false, 'only the boolean true counts');
});

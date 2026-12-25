import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { backgroundFor, createAppearance } from '../../../src/main/appearance.mjs';
import { createConfig } from '../../../src/main/config.mjs';

async function fixture(t, written) {
  const folder = await mkdtemp(join(tmpdir(), 'opendoc-appearance-'));
  const file = join(folder, 'config.json');
  const config = createConfig(file);
  // Reading waits for a save that is still under way (pageStarts does not wait for its own), so none lands in a folder being removed.
  t.after(async () => { await config.read(); await rm(folder, { recursive: true, force: true }); });
  if (written) await writeFile(file, JSON.stringify(written));
  const theme = { themeSource: 'unset' };
  const appearance = createAppearance({ config, theme, log: () => {} });
  await appearance.load();
  return { appearance, theme, saved: async () => JSON.parse(await readFile(file, 'utf8').catch(() => '{}')) };
}

/** pageStarts saves without making the page wait. */
const until = async check => { for (let tries = 0; tries < 200 && !(await check()); tries++) await new Promise(accept => setTimeout(accept, 10)); assert.ok(await check()); };

test('nobody has chosen: the app follows the system, and a page without a choice of its own is left alone', async t => {
  const { appearance, theme, saved } = await fixture(t);
  assert.equal(theme.themeSource, 'system');
  assert.equal(appearance.value, 'system');
  assert.equal(appearance.pageStarts(null), null);
  assert.deepEqual(await saved(), {});
});

test('the first page that has a stored choice makes it the app\'s, and it is saved', async t => {
  const { appearance, theme, saved } = await fixture(t, { defaultWorkspace: '/somewhere' });
  assert.equal(appearance.pageStarts('dark'), 'dark');
  assert.equal(theme.themeSource, 'dark');
  await until(async () => (await saved()).appearance === 'dark');
  assert.equal((await saved()).defaultWorkspace, '/somewhere');
  // A second workspace that had chosen light: the app's choice wins.
  assert.equal(appearance.pageStarts('light'), 'dark');
  assert.equal(theme.themeSource, 'dark');
});

test('a saved choice is applied before any page, and wins over what a page stored, System included', async t => {
  const { appearance, theme } = await fixture(t, { appearance: 'system' });
  assert.equal(theme.themeSource, 'system');
  assert.equal(appearance.pageStarts('dark'), 'system');
});

test('set takes effect at once, is saved, and refuses anything but the three values', async t => {
  const { appearance, theme, saved } = await fixture(t, { appearance: 'dark' });
  assert.equal(theme.themeSource, 'dark');
  assert.equal(await appearance.set('light'), true);
  assert.equal(theme.themeSource, 'light');
  assert.equal((await saved()).appearance, 'light');
  assert.equal(await appearance.set('sepia'), false);
  assert.equal(appearance.value, 'light');
});

test('a value the app does not know counts as no choice', async t => {
  const { appearance, theme } = await fixture(t, { appearance: 'purple' });
  assert.equal(theme.themeSource, 'system');
  assert.equal(appearance.pageStarts('light'), 'light');
});

test('a window starts on the page background of the theme in use', () => {
  assert.equal(backgroundFor({ shouldUseDarkColors: false }), '#f8f8f8');
  assert.equal(backgroundFor({ shouldUseDarkColors: true }), '#181818');
  assert.equal(backgroundFor({ shouldUseDarkColors: true, shouldUseHighContrastColors: true }), '#000000');
});

// The window and the app around it, where two things meet: a file that cannot be written while a workspace is opened.
import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, newProfile, newWorkspace, readConfig } from './support/app.mjs';
import { hostPid, isWorkspaceUrl, libraryReady, waitFor, waitForOpen } from './support/helpers.mjs';

const pageAt = (app, test_, what) => waitFor(() => app.windows().find(window => !window.isClosed() && test_(window.url())), { timeout: 120_000, what });
const pickerPage = app => pageAt(app, url => url.startsWith('app://shell/picker.html'), 'the picker');
const workspacePage = async app => {
  const page = await pageAt(app, isWorkspaceUrl, 'the workspace window');
  await libraryReady(page);
  return page;
};
/** A folder where the app's temporary file goes: the write fails, as on a full disk. */
const unwritable = async (app, file) => mkdir(`${file}.${await app.evaluate(() => process.pid)}.tmp`);

test('a config that cannot be written does not keep a workspace from opening', async () => {
  const workspace = await newWorkspace('edges-config');
  const profile = await newProfile('edges-config-profile', { lastWorkspace: null, recentWorkspaces: [workspace] });
  const app = await launchApp({ profile });
  try {
    const picker = await pickerPage(app);
    await unwritable(app, join(profile, 'config.json'));
    await picker.locator('ul.recent .open').click();
    await workspacePage(app);
    expect((await readConfig(profile)).lastWorkspace).toBeNull();
  } finally { await app.close(); }
});

test('an open that fails before its window leaves nothing open: the reason is shown and another workspace opens', async () => {
  const good = await newWorkspace('edges-good');
  const bad = await newWorkspace('edges-bad');
  const profile = await newProfile('edges-record-profile', { lastWorkspace: null, recentWorkspaces: [bad, good] });
  const app = await launchApp({ profile });
  try {
    const picker = await pickerPage(app);
    await unwritable(app, join(bad, '.opendoc', 'desktop.json'));
    const rows = picker.locator('ul.recent .open');
    await rows.first().click();
    await expect(picker.locator('#message')).toContainText('could not be opened', { timeout: 120_000 });
    await waitFor(() => !hostPid(app), { what: 'the service to stop' });
    // Not "open already", and nothing in the way of another one.
    await rows.first().click();
    await expect(picker.locator('#message')).toContainText('could not be opened', { timeout: 120_000 });
    await rows.nth(1).click();
    await workspacePage(app);
    await waitForOpen(good);
  } finally { await app.close(); }
});

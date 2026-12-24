// The window and the app around it, where two things meet: a file that cannot be written while a workspace is opened, and a
// restore or Close Workspace while one is being created.
import { expect, test } from '@playwright/test';
import { access, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, newProfile, newWorkspace, readConfig, stubNative } from './support/app.mjs';
import { hostPid, isWorkspaceUrl, libraryReady, waitFor, waitForOpen } from './support/helpers.mjs';
import { workDir } from './support/paths.mjs';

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

const fileItem = (app, label) => app.evaluate(({ Menu }, name) => Menu.getApplicationMenu().items.find(item => item.label === 'File').submenu.items.find(item => item.label === name).click(), label);

test('a restore and Close Workspace leave a creation under way alone', async () => {
  const workspace = await newWorkspace('edges-open');
  const target = join(workDir, `edges-made-${process.pid}`);
  const app = await launchApp({ profile: await newProfile('edges-create-profile', { defaultWorkspace: workspace }) });
  try {
    await stubNative(app, { openDialog: { canceled: false, filePaths: [target] } });
    await workspacePage(app);
    await waitForOpen(workspace);
    await fileItem(app, 'Workspace Backups…');
    const backups = await pageAt(app, url => url.startsWith('app://shell/backups.html'), 'the backups window');
    await fileItem(app, 'New Workspace…');
    await pageAt(app, url => url.startsWith('app://shell/status.html'), 'the progress window');
    expect(await backups.evaluate(() => window.opendocShell.restoreBackup('any'))).toMatchObject({ ok: false, message: expect.stringContaining('A workspace is opening') });
    await fileItem(app, 'Close Workspace');
    await waitForOpen(target, 180_000);
    expect(app.windows().filter(window => window.url().startsWith('app://shell/picker.html'))).toEqual([]);
    await access(join(target, '.opendoc', 'workspace.json'));
  } finally { await app.close(); }
});

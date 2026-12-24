// The Settings window: every row is changed in the app, checked in config.json and in what it affects, and seen again
// after a restart. A config file that cannot be written puts the control back and says why. The update address is a
// server of this test's own, on loopback.
import { expect, test } from '@playwright/test';
import { access, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { dataFolder, launchApp, newHome, newProfile, newWorkspace, readConfig, stubNative, setNative, nativeCalls } from './support/app.mjs';
import { isWorkspaceUrl, libraryReady, waitFor, waitForOpen } from './support/helpers.mjs';

const arabicName = 'مكتبة-التقارير-السنوية-لمركز-التخطيط-الاستراتيجي-وإدارة-المشاريع-المستقبلية';
/** The window closes on the key's way down, so the key's way up may find it gone. */
const escape = page => page.keyboard.press('Escape').catch(error => { if (!/closed/i.test(error.message)) throw error; });
const workspacePage = app => app.windows().find(page => isWorkspaceUrl(page.url()));
const shellPages = (app, name) => app.windows().filter(page => page.url().startsWith(`app://shell/${name}`));

/** Click a menu item of the app's menu by its path of labels. */
const menu = (app, ...path) => app.evaluate(({ Menu }, labels) => {
  let items = Menu.getApplicationMenu().items;
  let item;
  for (const label of labels) { item = items.find(entry => entry.label === label); if (!item) throw new Error(`No menu item ${label}`); items = item.submenu?.items ?? []; }
  item.click();
}, path);
const menuChecked = app => app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find(item => item.label === 'Help').submenu.items.find(item => item.label === 'Check for Updates Automatically').checked);

async function openSettings(app) {
  await menu(app, 'Edit', 'Settings…');
  const page = await waitFor(() => shellPages(app, 'settings.html')[0], { what: 'the Settings window' });
  await expect(page.getByRole('radio', { name: 'System' })).toBeEnabled();
  return page;
}

test.describe.serial('the Settings window', () => {
  let app; let page; let settings; let profile; let home; let first; let second; let third; let arabic; let feed; let feedAnswer = 'same'; let resources;
  const saved = () => readConfig(profile);
  const launch = async () => {
    app = await launchApp({ profile, env: { HOME: home, OPENDOC_DESKTOP_UPDATE_RESOURCES: resources }, colorScheme: null });
    await stubNative(app, {});
    await waitFor(() => workspacePage(app), { timeout: 120_000, what: 'the workspace page' });
    page = workspacePage(app);
  };
  const role = (name, options) => settings.getByRole(name, options);
  const radio = name => role('radio', { name });
  const toggle = name => role('switch', { name });
  const choose = name => radio(name).click();

  test.beforeAll(async () => {
    first = await newWorkspace('settings-first');
    second = await newWorkspace('settings-second');
    third = await newWorkspace('settings-third');
    arabic = await newWorkspace(arabicName);
    home = newHome('settings-home');
    feed = createServer((request, response) => {
      if (feedAnswer === 'broken' || !request.url.split('?')[0].endsWith('.yml')) { response.statusCode = 500; response.end(); return; }
      response.end('version: 0.0.1\nbuild: 1\nfiles:\n  - url: old.deb\n    sha512: AAAA\n    size: 1\npath: old.deb\nsha512: AAAA\nreleaseDate: 2026-01-01T00:00:00.000Z\n');
    });
    await new Promise(accept => feed.listen(0, '127.0.0.1', accept));
    resources = join(home, 'resources');
    await mkdir(resources, { recursive: true });
    await writeFile(join(resources, 'package-type'), 'deb\n');
    await writeFile(join(resources, 'app-update.yml'), `provider: generic\nurl: http://127.0.0.1:${feed.address().port}/\n`);
    profile = await newProfile('settings-profile', { defaultWorkspace: first, recentWorkspaces: [first, second, arabic], somethingNewer: { kept: true } });
    // A backup of an earlier upgrade.
    const backup = join(dataFolder(home), 'backups', 'ws-2026-01-01-000000');
    await mkdir(join(backup, 'workspace'), { recursive: true });
    await writeFile(join(backup, 'backup.json'), JSON.stringify({ formatVersion: 1, kind: 'upgrade', name: 'ws-2026-01-01-000000', source: first, from: '0.5.0', to: '0.6.0', time: '2026-01-01T00:00:00.000Z', files: 2, bytes: 5 * 1024 * 1024 }));
    await launch();
    await waitForOpen(first);
    await libraryReady(page);
  });

  test.afterAll(async () => {
    await app?.close().catch(() => {});
    feed?.close();
  });

  test('one window, from the menu and from the workspace page’s own menu', async () => {
    settings = await openSettings(app);
    await menu(app, 'Edit', 'Settings…');
    await page.evaluate(() => window.opendocDesktop.openSettings());
    await new Promise(accept => setTimeout(accept, 500));
    expect(shellPages(app, 'settings.html')).toHaveLength(1);
    await escape(settings);
    await waitFor(() => !shellPages(app, 'settings.html').length, { what: 'Escape to close Settings' });
    await page.evaluate(() => { location.hash = '#document/welcome'; });
    await page.getByRole('button', { name: 'Skills, shortcuts and appearance' }).click();
    await page.getByRole('menuitem', { name: 'Settings…' }).click();
    settings = await waitFor(() => shellPages(app, 'settings.html')[0], { what: 'Settings from the page’s menu' });
    await expect(radio('System')).toBeChecked();
  });

  test('appearance: both ways, at once', async () => {
    await choose('Dark');
    await expect.poll(async () => (await saved()).appearance).toBe('dark');
    expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark');
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.appearance)).toBe('dark');
    await page.evaluate(() => window.opendocDesktop.setAppearance('light'));
    await expect(radio('Light')).toBeChecked();
    // By keyboard: the arrows move the choice.
    await radio('Light').focus();
    await settings.keyboard.press('ArrowRight');
    await expect.poll(async () => (await saved()).appearance).toBe('dark');
  });

  test('the switches are written, turn off again, and the menu agrees', async () => {
    const upgrade = toggle('Upgrade without asking');
    await upgrade.click();
    await expect.poll(async () => (await saved()).upgradeWithoutAsking).toBe(true);
    await upgrade.click();
    await expect.poll(async () => (await saved()).upgradeWithoutAsking).toBe(false);
    await upgrade.press('Space');
    await expect.poll(async () => (await saved()).upgradeWithoutAsking).toBe(true);
    await toggle('Show notifications').click();
    await expect.poll(async () => (await saved()).notifications).toBe(false);
    const automatic = toggle('Check automatically');
    await expect(automatic).toBeChecked();
    await automatic.click();
    await expect.poll(async () => (await saved()).checkForUpdates).toBe(false);
    await expect.poll(() => menuChecked(app)).toBe(false);
    await menu(app, 'Help', 'Check for Updates Automatically'); // a click on a checkbox item turns it over
    await expect(automatic).toBeChecked();
    await menu(app, 'Help', 'Check for Updates Automatically');
    await expect(automatic).not.toBeChecked();
    expect((await saved()).somethingNewer).toEqual({ kept: true });
  });

  test('Check now says its result in place, with no dialog, and when it was', async () => {
    const check = role('button', { name: 'Check now' });
    const boxes = (await nativeCalls(app)).messages.length;
    await check.click();
    await expect(settings.locator('#update-message')).toHaveText('You have the newest version.');
    await expect(settings.locator('#update-note')).toContainText('Last checked');
    expect((await saved()).lastUpdateCheck).toBeTruthy();
    await expect(check).toBeFocused();
    feedAnswer = 'broken';
    await check.click();
    await expect(settings.locator('#update-message')).toContainText('Could not check:');
    feedAnswer = 'same';
    expect((await nativeCalls(app)).messages.length).toBe(boxes);
  });

  // A downloaded update cannot be made here without installing one, so the row is drawn from the state it would have.
  test('the Updates row keeps the keyboard when Check now gives way, and says nothing untrue before the updater starts', async () => {
    const draw = change => settings.evaluate(async change => drawUpdates({ ...(await window.opendocShell.settings()).updates, ...change }), change);
    const ready = { label: '9.0.0, build 9', restart: true, atQuit: false };
    await role('button', { name: 'Check now' }).focus();
    await draw({ ready });
    await expect(role('button', { name: 'Restart to update' })).toBeFocused();
    await draw({});
    await expect(role('button', { name: 'Check now' })).toBeFocused();
    await draw({ active: false, type: 'inactive', reason: 'not started' });
    await expect(settings.locator('#update-note')).toHaveText('Looking…');
    await expect(settings.locator('#release')).toBeHidden();
    await draw({});
  });

  test('backups are counted and shown, the AI apps are listed and managed, and the command is looked up', async () => {
    await expect(settings.locator('#backups-text')).toHaveText('1 backup, 5.0 MB.');
    await role('button', { name: 'Show backups' }).click();
    await waitFor(() => shellPages(app, 'backups.html')[0], { what: 'the backups window' });
    await shellPages(app, 'backups.html')[0].close();
    await expect(settings.locator('#apps-text')).toHaveText('None connected.');
    await role('button', { name: 'Manage AI apps' }).click();
    await waitFor(() => shellPages(app, 'ai-apps.html')[0], { what: 'the AI apps window' });
    await shellPages(app, 'ai-apps.html')[0].close();
    await expect(settings.locator('#command-text')).toHaveText('Not checked in a development copy.');
    await expect(role('button', { name: 'Check again for the opendoc command' })).toBeVisible();
    await expect(settings.locator('#command-action')).toBeHidden();
  });

  test('while it loads and when it cannot be read, no row is blank or dead, and Try again keeps the keyboard', async () => {
    const answer = mode => app.evaluate(({ ipcMain }, mode) => {
      const handlers = globalThis.__settingsRead ??= ipcMain._invokeHandlers.get('shell:settings');
      ipcMain.removeHandler('shell:settings');
      ipcMain.handle('shell:settings', mode === 'real' ? handlers : mode === 'wait' ? () => new Promise(() => {}) : () => { throw new Error('EIO: i/o error, read'); });
    }, mode);
    try {
      await answer('wait');
      await settings.reload();
      for (const id of ['#workspace-name', '#backups-text', '#update-note']) await expect(settings.locator(id)).toHaveText('Looking…');
      await answer('fail');
      await settings.reload();
      await expect(settings.getByRole('alert')).toContainText('Settings could not be read: EIO: i/o error, read');
      await expect(settings.getByRole('alert')).not.toContainText('remote method');
      await expect(settings.locator('.section').first()).toBeHidden();
    } finally { await answer('real'); }
    await role('button', { name: 'Try again' }).focus();
    await settings.keyboard.press('Enter');
    await expect(radio('Dark')).toBeFocused();
    await expect(settings.getByRole('alert')).toBeHidden();
    await expect(settings.getByRole('group', { name: 'Appearance' })).toHaveAccessibleDescription(/every window/);
  });

  test('a workspace that stays is kept while others are opened, and "Opened last" follows again', async () => {
    await expect(radio('Opened last')).toBeChecked();
    await expect(settings.locator('#workspace-path')).toContainText('settings-first');
    await choose('Always one');
    await expect.poll(async () => (await saved()).agentWorkspacePinned).toBe(true);
    const list = role('combobox', { name: 'Recent workspaces' });
    await list.selectOption(second);
    await expect.poll(async () => (await saved()).defaultWorkspace).toBe(second);
    await expect(settings.locator('#workspace-path')).toContainText('settings-second');
    // A folder from the dialog, one with a long Arabic name.
    await setNative(app, { openDialog: { canceled: false, filePaths: [arabic] } });
    await role('button', { name: 'Choose folder…' }).click();
    await expect.poll(async () => (await saved()).defaultWorkspace).toBe(arabic);
    await expect(settings.locator('#workspace-name')).toHaveText(arabic.split('/').pop());
    // Another workspace is opened from the menu.
    await setNative(app, { openDialog: { canceled: false, filePaths: [third] } });
    await menu(app, 'File', 'Open Workspace…');
    await waitForOpen(third);
    page = await waitFor(() => workspacePage(app), { what: 'the new workspace page' });
    await libraryReady(page);
    let value = await saved();
    expect([value.defaultWorkspace, value.lastWorkspace]).toEqual([arabic, third]);
    await expect(settings.locator('#workspace-path')).toContainText('مكتبة');
    // A folder that is not a workspace is refused in the row.
    const plain = join(home, 'plain');
    await mkdir(plain, { recursive: true });
    await setNative(app, { openDialog: { canceled: false, filePaths: [plain] } });
    await role('button', { name: 'Choose folder…' }).click();
    await expect(settings.locator('#workspace-message')).toContainText('not a workspace yet');
    // Gone: shown as missing, with the way to choose another.
    await rename(arabic, `${arabic}-moved`);
    await settings.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(settings.locator('#workspace-warning')).toContainText('no longer there');
    await expect(settings.locator('#workspace-warning')).toContainText('Choose another one below.');
    await rename(`${arabic}-moved`, arabic);
    await choose('Opened last');
    await expect.poll(async () => (await saved()).defaultWorkspace).toBe(third);
    expect((await saved()).agentWorkspacePinned).toBeUndefined();
    await expect(settings.locator('#workspace-choose')).toBeHidden();
    await choose('Always one');
    await role('combobox', { name: 'Recent workspaces' }).selectOption(second);
    await expect.poll(async () => (await saved()).defaultWorkspace).toBe(second);
  });

  test('a config file that cannot be written puts each control back and says why', async () => {
    const pid = await app.evaluate(() => process.pid);
    const block = join(profile, `config.json.${pid}.tmp`);
    await mkdir(block);
    try {
      const before = await saved();
      await toggle('Show notifications').click();
      await expect(settings.locator('#notifications-message')).toContainText('Not saved:');
      await expect(toggle('Show notifications')).not.toBeChecked();
      await choose('Light');
      await expect(settings.locator('#appearance-message')).toContainText('Not saved:');
      await expect(radio('Dark')).toBeChecked();
      expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark');
      expect(await page.evaluate(() => localStorage.getItem('opendoc-appearance'))).toBe('dark');
      await choose('Opened last');
      await expect(settings.locator('#workspace-message')).toContainText('Not saved:');
      await expect(radio('Always one')).toBeChecked();
      await toggle('Upgrade without asking').click();
      await expect(settings.locator('#upgrade-message')).toContainText('Not saved:');
      await expect(toggle('Upgrade without asking')).toBeChecked();
      expect(await saved()).toEqual(before);
      // The workspace's own menu changes what is on screen even when it cannot be saved, and this window says what is on screen.
      await page.evaluate(() => window.opendocDesktop.setAppearance('light'));
      await expect(radio('Light')).toBeChecked();
      await page.evaluate(() => window.opendocDesktop.setAppearance('dark'));
      await expect(radio('Dark')).toBeChecked();
    } finally { await rm(block, { recursive: true }); }
    // Once it can be written again, the message goes with the next change.
    await toggle('Show notifications').click();
    await expect.poll(async () => (await saved()).notifications).toBe(true);
    await expect(settings.locator('#notifications-message')).toBeEmpty();
    await toggle('Show notifications').click();
    await expect.poll(async () => (await saved()).notifications).toBe(false);
  });

  test('at 640 x 480 nothing is cut off sideways, and it works without a workspace', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.getTitle() === 'Settings').setContentSize(640, 480));
    await expect.poll(() => settings.evaluate(() => innerWidth)).toBeLessThanOrEqual(640);
    expect(await settings.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await menu(app, 'File', 'Close Workspace');
    await waitFor(() => shellPages(app, 'picker.html')[0], { what: 'the chooser' });
    expect(shellPages(app, 'settings.html')).toHaveLength(1);
    await escape(settings);
    await waitFor(() => !shellPages(app, 'settings.html').length, { what: 'Settings to close' });
    settings = await openSettings(app);
    await expect(radio('Always one')).toBeChecked();
  });

  test('everything is kept across a restart', async () => {
    await app.close();
    await writeFile(join(profile, 'config.json'), JSON.stringify({ ...(await saved()), lastWorkspace: third }));
    await launch();
    await waitForOpen(third);
    await libraryReady(page);
    settings = await openSettings(app);
    await expect(radio('Dark')).toBeChecked();
    await expect(radio('Always one')).toBeChecked();
    await expect(settings.locator('#workspace-path')).toContainText('settings-second');
    await expect(toggle('Upgrade without asking')).toBeChecked();
    await expect(toggle('Show notifications')).not.toBeChecked();
    await expect(toggle('Check automatically')).not.toBeChecked();
    await expect(settings.locator('#update-note')).toContainText('Last checked');
    const value = await saved();
    expect([value.defaultWorkspace, value.lastWorkspace, value.somethingNewer]).toEqual([second, third, { kept: true }]);
    expect(app.consoleProblems.filter(line => /Content Security Policy|Refused/i.test(line))).toEqual([]);
  });
});

// Started as an AppImage, the app writes the command itself, so the row can repair and install it.
test('the command row names another opendoc that comes first, and installs or repairs this app’s', async () => {
  test.setTimeout(300_000); // an AppImage copies its runtime before the first window
  const workspace = await newWorkspace('settings-command');
  const home = newHome('settings-command-home');
  const bin = join(home, 'bin');
  const ours = join(home, '.local', 'bin', 'opendoc');
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, 'opendoc'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  // No system folders: an opendoc installed on this computer must not be found.
  const shell = join(home, 'shell');
  await writeFile(shell, `#!/bin/sh\nPATH='${bin}:${join(home, '.local', 'bin')}'\nshift 2\neval "$1"\n`, { mode: 0o755 });
  const appImage = join(home, 'opendoc-desktop.AppImage');
  await writeFile(appImage, '#!/bin/sh\n', { mode: 0o755 });
  const profile = await newProfile('settings-command-profile', { defaultWorkspace: workspace, checkForUpdates: false });
  const app = await launchApp({ profile, env: { HOME: home, SHELL: shell, APPIMAGE: appImage } });
  try {
    await stubNative(app);
    await libraryReady(await app.firstWindow({ timeout: 90_000 }));
    await waitForOpen(workspace);
    const settings = await openSettings(app);
    const text = settings.locator('#command-text');
    const check = settings.getByRole('button', { name: 'Check again for the opendoc command' });
    await expect(text).toHaveText('Another one comes first, so agents run that one.');
    await expect(settings.locator('#command-path')).toContainText('bin/opendoc');
    await expect(settings.locator('#command-advice')).toContainText('does not change or delete it');
    await expect(settings.getByRole('button', { name: 'Repair' })).toBeVisible();

    await rm(join(bin, 'opendoc'));
    await rm(ours);
    await check.click();
    await expect(text).toContainText('Not found.');
    const install = settings.getByRole('button', { name: 'Install' });
    await install.focus();
    await settings.keyboard.press('Enter');
    await expect(text).toContainText('This app’s, version');
    await expect(settings.locator('#command-message')).toContainText('The command is written.');
    await expect(check).toBeFocused(); // the Install button went away
    await access(ours);
  } finally { await app.close(); }
});

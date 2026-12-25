// Menus: Open and New Workspace, Show Workspace Folder, Help, the Edit roles and the About dialog.
import { expect, test } from '@playwright/test';
import { realpath } from 'node:fs/promises';
import { launchApp, nativeCalls, newProfile, newWorkspace, readConfig, setNative, stubNative } from './support/app.mjs';
import { desktopRecord, isWorkspaceUrl, libraryReady, waitFor } from './support/helpers.mjs';
import { workDir } from './support/paths.mjs';

const menuLabels = (app, path = []) => app.evaluate(({ Menu }, names) => {
  let items = Menu.getApplicationMenu().items;
  for (const name of names) items = items.find(item => item.label === name).submenu.items;
  return items.map(item => item.label || `[${item.role ?? item.type}]`);
}, path);
const clickItem = (app, path) => app.evaluate(({ Menu }, names) => {
  let item = { submenu: { items: Menu.getApplicationMenu().items } };
  for (const name of names) item = item.submenu.items.find(entry => entry.label === name);
  item.click();
}, path);

test.describe.serial('menus', () => {
  let app; let page; let first; let second; let profile;

  test.beforeAll(async () => {
    first = await newWorkspace('menu-a');
    second = await newWorkspace('menu-b');
    profile = await newProfile('menu-profile', { defaultWorkspace: first });
    app = await launchApp({ profile });
    await stubNative(app, { openDialog: { canceled: false, filePaths: [second] } });
    page = await app.firstWindow();
    await libraryReady(page);
  });

  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('the menu has Open, New, Show Workspace Folder, Help and the Edit roles, and no reload or developer tools', async () => {
    expect(await menuLabels(app)).toEqual(['File', 'Edit', 'View', 'Window', 'Help']);
    const file = await menuLabels(app, ['File']);
    expect(file).toEqual(expect.arrayContaining(['New Document…', 'New Presentation…', 'Open Workspace…', 'New Workspace…', 'Open Recent', 'Show Workspace Folder', 'Workspace Backups…', 'Quit']));
    expect(file).not.toContain('Show Log');
    expect(await menuLabels(app, ['Edit'])).toEqual(expect.arrayContaining(['Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Select All']));
    const view = (await menuLabels(app, ['View'])).join(' ');
    expect(view).not.toMatch(/reload|devtools|developer/i);
    expect(await menuLabels(app, ['Help'])).toEqual(expect.arrayContaining(['Report a Problem…', 'Show Log', 'OpenDoc on GitHub', 'About OpenDoc Desktop']));
  });

  test('New Document and New Presentation open Create in the page, and wait while a dialog is open or the page is gone', async () => {
    const enabled = () => app.evaluate(({ Menu }) => ['page:new-document', 'page:new-presentation'].map(id => Menu.getApplicationMenu().getMenuItemById(id).enabled));
    await waitFor(async () => (await enabled()).every(Boolean), { what: 'the page to offer its commands' });
    const dialog = page.getByRole('dialog', { name: 'Create with your agent' });
    const chosen = format => dialog.getByRole('button', { name: format, exact: true, pressed: true });
    await clickItem(app, ['File', 'New Presentation…']);
    await expect(chosen('Presentation')).toBeVisible();
    await clickItem(app, ['File', 'New Document…']); // a dialog that is open keeps its place
    await page.waitForTimeout(300);
    await expect(chosen('Presentation')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await clickItem(app, ['File', 'New Document…']);
    await expect(chosen('Document')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    // Only the open workspace's page may offer commands, and names it makes up change nothing.
    await page.evaluate(() => window.opendocDesktop.setCommands(['quit', 'New', 42]));
    expect(await enabled()).toEqual([false, false]);
    await page.reload();
    await libraryReady(page);
    await waitFor(async () => (await enabled()).every(Boolean), { what: 'the reloaded page to offer its commands' });
  });

  test('View goes to each page of the workspace, and what a page cannot do is disabled', async () => {
    const enabled = id => app.evaluate(({ Menu }, name) => Menu.getApplicationMenu().getMenuItemById(`page:${name}`).enabled, id);
    for (const [label, hash, heading] of [['Presentations', '#presentations', 'Presentations'], ['Templates', '#templates', 'Templates'], ['Themes', '#themes', 'Themes'], ['Media && Assets', '#assets', 'Media & Assets'], ['Documents', '#library', 'Documents']]) {
      await clickItem(app, ['View', label]);
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
      expect(new URL(page.url()).hash).toBe(hash);
    }
    expect(await enabled('show-documents')).toBe(true);
    expect(await enabled('present')).toBe(false); // nothing is open to present
  });

  test('About credits the original project, with its link, the version and the build number', async () => {
    await clickItem(app, ['Help', 'About OpenDoc Desktop']);
    await waitFor(async () => (await nativeCalls(app)).messages.length > 0, { what: 'the About dialog' });
    const [about] = (await nativeCalls(app)).messages;
    expect(about.title).toBe('About OpenDoc Desktop');
    expect(about.message).toBe('OpenDoc Desktop 0.6.1');
    expect(about.detail).toContain('Build 7');
    expect(about.detail).toContain('0123456789ab');
    expect(about.detail).toContain('original OpenDoc project by RyanYahya');
    expect(about.detail).toContain('https://github.com/RyanYahya/OpenDoc');
    await setNative(app, { messageChoice: 1 });
    await clickItem(app, ['Help', 'About OpenDoc Desktop']);
    await waitFor(async () => (await nativeCalls(app)).external.includes('https://github.com/RyanYahya/OpenDoc'), { what: 'the project link' });
    await setNative(app, { messageChoice: 0 });
  });

  test('Help links to the original project', async () => {
    await clickItem(app, ['Help', 'OpenDoc on GitHub']);
    await waitFor(async () => (await nativeCalls(app)).external.length >= 2, { what: 'the help link' });
  });

  test('Show Workspace Folder shows the workspace folder', async () => {
    await clickItem(app, ['File', 'Show Workspace Folder']);
    await waitFor(async () => (await nativeCalls(app)).folders.length > 0, { what: 'the reveal' });
    expect((await nativeCalls(app)).folders.at(-1)).toBe(await realpath(first));
  });

  test('Open Workspace switches: one window, one workspace, desktop.json follows', async () => {
    await clickItem(app, ['File', 'Open Workspace…']);
    await waitFor(async () => (await desktopRecord(second).catch(() => null))?.pid === app.process().pid, { timeout: 120_000, what: 'the second workspace' });
    await waitFor(() => app.windows().some(window => isWorkspaceUrl(window.url())), { what: 'the window' });
    expect(await desktopRecord(first).catch(() => null)).toBeNull();
    const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    expect(windows).toBe(1);
    expect((await readConfig(profile)).recentWorkspaces).toEqual([await realpath(second), await realpath(first)]);
    await libraryReady(app.windows().find(window => isWorkspaceUrl(window.url())));
    expect(await menuLabels(app, ['File', 'Open Recent'])).toHaveLength(2);
  });

  test('New Workspace asks for a new or empty folder', async () => {
    await setNative(app, { openDialog: { canceled: true, filePaths: [] } });
    await clickItem(app, ['File', 'New Workspace…']);
    await waitFor(async () => (await nativeCalls(app)).opens.length >= 2, { what: 'the folder dialog' });
    const dialog = (await nativeCalls(app)).opens.at(-1);
    expect(dialog.properties).toEqual(expect.arrayContaining(['openDirectory', 'createDirectory']));
    expect(dialog.message).toMatch(/new or empty/);
    // Linux shows the title and not the message, and the dialog starts beside the open workspace.
    expect(dialog.title).toMatch(/new or empty/);
    expect(dialog.defaultPath).toBe(workDir);
  });

  test('New Workspace in a folder with files says so, without a command line', async () => {
    await setNative(app, { openDialog: { canceled: false, filePaths: [workDir] } });
    await clickItem(app, ['File', 'New Workspace…']);
    const said = async () => (await nativeCalls(app)).messages.find(options => options.title === 'Could not create the workspace');
    await waitFor(async () => Boolean(await said()), { what: 'the refusal' });
    expect((await said()).message).toBe('That folder already has files. Choose a new or empty folder.');
  });
});

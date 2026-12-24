// Help > Keyboard Shortcuts: the list in the app, its ways in, where the focus goes, a small window, and the same
// list in the browser edition, where the page listens for the key itself.
import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { launchApp, newProfile, newWorkspace } from './support/app.mjs';
import { libraryReady, serverRecord, waitFor } from './support/helpers.mjs';
import { runtimeDir } from './support/paths.mjs';

const help = app => app.evaluate(({ Menu }) => { Menu.getApplicationMenu().getMenuItemById('page:shortcuts').click(); });
const size = (app, width, height) => app.evaluate(({ BrowserWindow }, next) => BrowserWindow.getAllWindows()[0].setContentSize(...next), [width, height]);
const listOf = page => page.getByRole('dialog', { name: 'Keyboard shortcuts' });
const row = (list, label) => list.locator('dl > div').filter({ has: list.page().getByText(label, { exact: true }) });

test.describe.serial('keyboard shortcuts', () => {
  let app; let page; let workspace;

  test.beforeAll(async () => {
    workspace = await newWorkspace('shortcuts');
    app = await launchApp({ profile: await newProfile('shortcuts-profile', { defaultWorkspace: workspace }) });
    page = await app.firstWindow();
    await libraryReady(page);
  });

  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('Help opens the list with the app\'s keys, and leaves out what this page does not offer', async () => {
    const opener = page.getByRole('link', { name: 'Themes' });
    await opener.focus();
    await waitFor(() => app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('page:shortcuts').enabled), { what: 'the menu item' });
    await help(app);
    const list = listOf(page);
    await expect(list).toBeVisible();
    await expect(list.getByRole('region', { name: 'Shortcuts' })).toBeFocused();
    await expect(list.getByRole('heading', { level: 3 })).toHaveText(['Everywhere', 'Library', 'Reader', 'Editing', 'Comments']);
    await expect(row(list, 'Close the workspace').locator('kbd kbd')).toHaveText(['Ctrl', 'Shift', 'W']);
    await expect(row(list, 'Go to Documents').locator('kbd kbd')).toHaveText(['Ctrl', '1']);
    await expect(row(list, 'Search all documents').locator('kbd kbd')).toHaveText(['Ctrl', 'Shift', 'F']);
    for (const label of ['Find in the document', 'Print', 'Export', 'Present']) await expect(row(list, label)).toHaveCount(0); // they need an open document
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await expect(opener).toBeFocused();
  });

  test('the sidebar footer opens it and gets the focus back', async () => {
    const button = page.getByRole('button', { name: 'Keyboard shortcuts' });
    await button.click();
    await expect(listOf(page)).toBeVisible();
    await listOf(page).getByRole('button', { name: 'Close keyboard shortcuts' }).click();
    await expect(listOf(page)).toBeHidden();
    await expect(button).toBeFocused();
  });

  test('at 640 x 480 the drawer makes way for it, and the list scrolls inside one column', async () => {
    await size(app, 640, 480);
    await page.getByRole('button', { name: 'Open sidebar' }).click();
    await page.getByRole('dialog', { name: 'Workspace navigation' }).getByRole('button', { name: 'Keyboard shortcuts' }).click();
    const list = listOf(page);
    await expect(list).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Workspace navigation' })).toBeHidden();
    const body = list.getByRole('region', { name: 'Shortcuts' });
    await expect(body).toBeFocused();
    const box = await list.boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(480);
    expect(await body.evaluate(element => element.scrollHeight > element.clientHeight && element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.keyboard.press('End');
    await expect(row(list, 'Close the comment box or panel')).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath('shortcuts-small.png') });
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await expect(page.getByRole('button', { name: 'Open sidebar' })).toBeFocused();
    await size(app, 1200, 800);
  });

  test('the reader\'s menu opens it; Escape closes only the list, not the comments panel behind it', async () => {
    await page.getByText('Welcome to OpenDoc').first().click();
    await page.waitForSelector('canvas', { state: 'attached' });
    await page.getByRole('button', { name: /^Comments/ }).first().click();
    await expect(page.locator('#reader-panel')).toBeVisible();
    const menu = page.getByRole('button', { name: 'Skills, shortcuts and appearance' });
    await menu.click();
    await page.getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
    await expect(listOf(page).getByRole('region', { name: 'Shortcuts' })).toBeFocused();
    await expect(row(listOf(page), 'Print').locator('kbd kbd')).toHaveText(['Ctrl', 'P']);
    await expect(row(listOf(page), 'Export').locator('kbd kbd')).toHaveText(['Ctrl', 'E']);
    await page.keyboard.press('Escape');
    await expect(listOf(page)).toBeHidden();
    await expect(menu).toBeFocused();
    await expect(page.locator('#reader-panel')).toBeVisible();
  });

  test('a read-only workspace lists no key that would change it', async () => {
    await page.evaluate(() => { document.documentElement.dataset.readOnly = 'declined-upgrade'; });
    await help(app);
    await expect(listOf(page).getByRole('heading', { level: 3 })).toHaveText(['Everywhere', 'Reader']);
    for (const label of ['Save all changes', 'Create, on Documents, Presentations or a project']) await expect(row(listOf(page), label)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.evaluate(() => { delete document.documentElement.dataset.readOnly; });
  });

  test('the browser edition opens it with Ctrl+/ and lists no key that needs the app', async () => {
    const other = await newWorkspace('shortcuts-browser');
    const service = spawn(process.execPath, [join(runtimeDir, 'node_modules', 'opendoc', 'bin', 'opendoc.mjs'), 'start', '--no-open'], { cwd: other, stdio: 'ignore', detached: true });
    try {
      let origin;
      await waitFor(async () => { try { origin = (await serverRecord(other)).origin; return (await fetch(`${origin}/api/session`)).ok; } catch { return false; } }, { timeout: 120_000, what: 'the browser service' });
      // A window with no preload script is what a browser gives the page: no bridge to the app.
      const opened = app.waitForEvent('window');
      await app.evaluate(({ BrowserWindow }, url) => { void new BrowserWindow({ width: 1100, height: 800 }).loadURL(url); }, origin);
      const browser = await opened;
      await libraryReady(browser);
      expect(await browser.evaluate(() => typeof window.opendocDesktop)).toBe('undefined');
      await browser.keyboard.press('Control+/');
      const list = listOf(browser);
      await expect(list).toBeVisible();
      await expect(row(list, 'Save all changes')).toHaveCount(1);
      for (const label of ['Close the workspace', 'Go to Documents', 'Quit', 'New document']) await expect(row(list, label)).toHaveCount(0);
      await browser.keyboard.press('Escape');
      await expect(list).toBeHidden();
      // An Arabic layout types another character on that key.
      await browser.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ظ', code: 'Slash', ctrlKey: true, bubbles: true })));
      await expect(list).toBeVisible();
      await browser.screenshot({ path: test.info().outputPath('shortcuts-browser.png') });
      await browser.close();
    } finally { try { process.kill(-service.pid, 'SIGKILL'); } catch { /* already gone */ } }
  });
});

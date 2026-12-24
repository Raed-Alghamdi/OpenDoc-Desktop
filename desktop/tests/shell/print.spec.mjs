// Print… and Export… from the menu and the reader's Export menu. The system's print dialog is never opened here: the
// print call of each new window is recorded in the main process and answered by the test. The viewer is real, so the
// test sees that it held the whole document when the app asked to print.
import { expect, test } from '@playwright/test';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, newProfile, newWorkspace } from './support/app.mjs';
import { libraryReady, waitFor } from './support/helpers.mjs';

const enabled = (app, name) => app.evaluate(({ Menu }, id) => Menu.getApplicationMenu().getMenuItemById(`page:${id}`).enabled, name);
const choose = (app, name) => app.evaluate(({ Menu }, id) => { Menu.getApplicationMenu().getMenuItemById(`page:${id}`).click(); }, name);
const printed = app => app.evaluate(() => globalThis.__printed);
const answer = (app, value) => app.evaluate((_electron, next) => { globalThis.__answer = next; }, value);
const windows = app => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

test.describe.serial('print', () => {
  let app; let page; let workspace; let profile;
  const exports = async () => (await readdir(join(workspace, 'output'))).filter(name => name.endsWith('.pdf'));
  const menu = () => page.locator('.export-dropdown');

  test.beforeAll(async () => {
    workspace = await newWorkspace('print');
    profile = await newProfile('print-profile', { defaultWorkspace: workspace });
    // No session bus: even a print call that slipped past the stub could not reach the desktop's dialog on the real screen.
    app = await launchApp({ profile, env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent' } });
    page = await app.firstWindow();
    await libraryReady(page);
    await app.evaluate(({ app: electron }) => {
      globalThis.__printed = [];
      globalThis.__answer = [true, ''];
      electron.on('browser-window-created', (_event, window) => {
        window.webContents.print = (_options, done) => {
          const contents = window.webContents;
          const viewer = contents.mainFrame.framesInSubtree.find(frame => frame.url.startsWith('chrome-extension:'));
          void viewer.executeJavaScript("(v => [v.loadState_, v.docLength_])(document.querySelector('pdf-viewer'))").then(([state, pages]) => {
            globalThis.__printed.push({ url: contents.getURL(), state, pages });
            done(...globalThis.__answer);
          });
        };
      });
    });
  });

  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('the menu offers Print… and Export… only while a document is open', async () => {
    await waitFor(async () => enabled(app, 'show-documents'), { what: 'the page to offer its commands' });
    expect([await enabled(app, 'export'), await enabled(app, 'print')]).toEqual([false, false]);
    await page.getByText('Welcome to OpenDoc').first().click();
    await page.waitForSelector('canvas', { state: 'attached' });
    await waitFor(async () => await enabled(app, 'export') && await enabled(app, 'print'), { what: 'the reader to offer them' });
  });

  test('Export… opens the Export menu with the keyboard on its first item, and Escape gives the keyboard back', async () => {
    await choose(app, 'export');
    await expect(menu().getByLabel('Filename')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu()).toBeHidden();
    await expect(page.getByRole('button', { name: 'Export document' })).toBeFocused();
  });

  test('Print… saves the PDF, prints it once the viewer holds all of it, and closes the window it used', async () => {
    await expect(menu()).toBeHidden();
    await choose(app, 'print');
    await expect(menu().getByText('PDF saved')).toBeVisible({ timeout: 60_000 });
    await waitFor(async () => (await printed(app)).length === 1, { what: 'the print call' });
    const [job] = await printed(app);
    expect(await exports()).toEqual(['Welcome to OpenDoc.pdf']);
    expect(job).toEqual({ url: expect.stringMatching(/^file:.*\/output\/Welcome%20to%20OpenDoc\.pdf$/), state: 'success', pages: 8 });
    await waitFor(async () => await windows(app) === 1, { what: 'the print window to close' });
    // The Print… that was pressed is redrawn with the result; the keyboard stays on it.
    await expect(menu().getByRole('button', { name: 'Print…' })).toBeFocused();
  });

  test('printing again with nothing changed uses the same file; a cancelled dialog says nothing', async () => {
    await answer(app, [false, 'Print job canceled']);
    await menu().getByRole('button', { name: 'Print…' }).click();
    await waitFor(async () => (await printed(app)).length === 2, { what: 'the second print call' });
    await waitFor(async () => await windows(app) === 1, { what: 'the print window to close' });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Export document' }).click();
    await menu().getByRole('button', { name: 'Print…' }).click();
    await waitFor(async () => (await printed(app)).length === 3, { what: 'the third print call' });
    expect(await exports()).toEqual(['Welcome to OpenDoc.pdf']);
  });

  test('when the dialog does not open, the PDF stays open and the menu says what to press', async () => {
    await answer(app, [false, 'Invalid printer settings']);
    await menu().getByRole('button', { name: 'Print…' }).click();
    await expect(menu().getByText('The PDF is open in its own window. Choose its print button.')).toBeVisible();
    expect(await windows(app)).toBe(2);
    await app.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) if (window.getParentWindow()) window.close(); });
    await page.keyboard.press('Escape');
  });

  test('only a PDF in the output folder of the open workspace is printed', async () => {
    await writeFile(join(workspace, 'outside.pdf'), '%PDF-1.7');
    const before = (await printed(app)).length;
    for (const path of [join(workspace, 'outside.pdf'), join(workspace, 'package.json'), '/etc/passwd', 'output/Welcome to OpenDoc.pdf'])
      expect(await page.evaluate(value => window.opendocDesktop.printFile(value), path)).toBe('refused');
    expect((await printed(app)).length).toBe(before);
    expect(await windows(app)).toBe(1);
  });

  test('with unsaved text, Print… waits as Export does and says why', async () => {
    await page.locator('button[data-text-target][aria-label^="Paragraph: Bring your idea"]').first().click();
    await page.getByRole('button', { name: 'Edit selected text' }).click();
    await page.getByLabel('Text correction').fill('A draft that is not saved yet.');
    await page.getByRole('button', { name: 'Done' }).click();
    const before = (await printed(app)).length;
    await choose(app, 'print');
    await expect(menu().getByText('Save your corrections first')).toBeVisible();
    await expect(menu().getByRole('button', { name: 'Print…' })).toBeDisabled();
    expect((await printed(app)).length).toBe(before);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Discard' }).click();
  });

  test('after a PowerPoint is saved, Print… is still in the menu', async () => {
    await page.evaluate(() => { location.hash = '#document/welcome-presentation'; });
    await page.getByRole('button', { name: 'Export presentation' }).click({ timeout: 90_000 });
    await menu().getByRole('combobox', { name: 'Export format' }).click();
    await page.getByRole('option', { name: /PowerPoint/ }).click();
    await menu().getByRole('button', { name: 'Save PowerPoint' }).click({ timeout: 90_000 });
    await expect(menu().getByText('PowerPoint saved')).toBeVisible({ timeout: 90_000 });
    await expect(menu().getByRole('button', { name: 'Print…' })).toBeEnabled();
  });
});

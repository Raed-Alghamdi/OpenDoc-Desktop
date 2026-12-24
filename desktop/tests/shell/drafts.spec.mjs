// Unsaved text edits survive an end of the app that asks nothing, as a log out, a crash and a power cut are; "Leave" still
// loses them.
import { expect, test } from '@playwright/test';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, newHome, newProfile, newWorkspace, setNative, stubNative } from './support/app.mjs';
import { libraryReady, slow, waitFor, waitForExit } from './support/helpers.mjs';
import { waitForNoElectron } from './support/processes.mjs';

const home = newHome('drafts-home');
const kept = async app => {
  const folder = join(app.dataFolder, 'drafts');
  const files = await readdir(folder).catch(() => []);
  return Promise.all(files.filter(name => name.endsWith('.json')).map(name => readFile(join(folder, name), 'utf8')));
};
const openDocument = async page => {
  await libraryReady(page);
  await page.getByText('Welcome to OpenDoc').first().click();
  await page.waitForSelector('canvas', { state: 'attached' });
};

test.describe.serial('unsaved edits across a lost session', () => {
  let app; let page; let profile;
  const start = async () => {
    app = await launchApp({ profile, env: { HOME: home } });
    await stubNative(app, { messageChoice: 'Stay' });
    page = await app.firstWindow();
    await openDocument(page);
  };

  test.beforeAll(async () => {
    const workspace = await newWorkspace('drafts');
    profile = await newProfile('drafts-profile', { defaultWorkspace: workspace });
    await start();
  });

  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('a draft is on disk as it is typed, and is back after the app was killed', async () => {
    await page.locator('button[data-text-target][aria-label^="Paragraph: A local place"]').first().click({ timeout: slow.timeout });
    await page.getByRole('button', { name: 'Edit selected text' }).click();
    const field = page.getByLabel('Text correction');
    await field.fill((await field.inputValue()).replace('A local place', 'A tiny local place'));
    await waitFor(async () => (await kept(app)).some(text => text.includes('A tiny local place')), { what: 'the draft on disk' });

    const child = app.process();
    child.kill('SIGKILL');
    await waitForExit(child, 30_000);
    await waitForNoElectron(30_000);
    await start();
    await expect(page.getByText('1 unsaved change').first()).toBeVisible(slow);
  });

  test('Leave removes it, and it stays gone', async () => {
    const child = app.process();
    await setNative(app, { messageChoice: 'Leave' });
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
    expect(await waitForExit(child, 30_000)).toBe(true);
    expect(await kept(app)).toEqual([]);
    await start();
    await expect(page.getByText('1 unsaved change')).toHaveCount(0);
  });
});

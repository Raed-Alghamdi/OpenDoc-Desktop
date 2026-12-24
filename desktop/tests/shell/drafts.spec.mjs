// Unsaved text edits survive an end of the app that asks nothing, as a log out, a crash and a power cut are; "Leave" still
// loses them.
import { expect, test } from '@playwright/test';
import { cp, readdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, newHome, newProfile, newWorkspace, setNative, stubNative } from './support/app.mjs';
import { writeDocument } from './support/documents.mjs';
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
  let app; let page; let profile; let workspace;
  const start = async () => {
    app = await launchApp({ profile, env: { HOME: home } });
    await stubNative(app, { messageChoice: 'Stay' });
    page = await app.firstWindow();
    await openDocument(page);
  };

  test.beforeAll(async () => {
    workspace = await newWorkspace('drafts');
    profile = await newProfile('drafts-profile', { defaultWorkspace: workspace });
    await start();
  });

  test.afterAll(async () => {
    // A draft that is left would be asked about, and nobody would answer.
    if (app) await setNative(app, { messageChoice: 'Leave' }).catch(() => {});
    await app?.close().catch(() => {});
  });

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

  test('a new document with the ID of a deleted one starts with none of its edits or comments, and they come back with it', async () => {
    const same = 'يلتزم الطرفان بأحكام هذا العقد';
    const write = title => writeDocument(workspace, 'document', { title, paragraphs: [same], arabic: true });
    const library = () => page.evaluate(() => { location.hash = 'library'; });
    const paragraph = () => page.locator('button[data-text-target][aria-label^="Paragraph:"]').first();
    const open = async title => {
      await library();
      await page.getByRole('link', { name: new RegExp(title) }).first().click(slow);
      await expect(paragraph()).toBeVisible(slow);
    };
    const comment = async () => {
      await paragraph().click();
      await page.locator('button').filter({ hasText: /^Comment$/ }).click();
      return page.getByRole('textbox', { name: 'Comment' });
    };
    const remove = async title => {
      await library();
      await page.getByRole('button', { name: `Options for ${title} (document)` }).click();
      await page.getByRole('menuitem', { name: 'Delete' }).click();
      const dialog = page.getByRole('dialog', { name: 'Delete document?' });
      await dialog.getByRole('button', { name: 'Delete document' }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole('link', { name: new RegExp(title) })).toHaveCount(0);
    };

    await write('العقد الأول');
    await open('العقد الأول');
    await paragraph().click();
    await page.getByRole('button', { name: 'Edit selected text' }).click();
    await page.getByLabel('Text correction').fill('words of the first contract');
    await expect(page.getByText('1 unsaved change').first()).toBeVisible(slow);
    await page.keyboard.press('Escape');
    await (await comment()).fill('a remark on the first contract');
    await page.getByRole('button', { name: 'Close comment composer' }).click();

    await remove('العقد الأول');
    await write('العقد الثاني');
    await open('العقد الثاني');
    await expect(await comment()).toHaveValue('');
    await expect(page.getByText('1 unsaved change')).toHaveCount(0);
    await page.getByRole('button', { name: 'Close comment composer' }).click();

    await remove('العقد الثاني');
    // Back from Trash under its own ID.
    await page.evaluate(() => { location.hash = 'trash'; });
    await page.locator('.trash-content').getByRole('listitem').filter({ hasText: 'العقد الأول' }).getByRole('button', { name: /^Restore .* \(document\)$/ }).click();
    await expect(page.locator('.trash-content').getByRole('listitem').filter({ hasText: 'العقد الأول' })).toHaveCount(0);
    const all = async () => {
      await open('العقد الأول');
      await expect(page.getByText('1 unsaved change').first()).toBeVisible(slow);
      await expect(await comment()).toHaveValue('a remark on the first contract');
      await page.getByRole('button', { name: 'Close comment composer' }).click();
    };
    await all();

    // The same document in a new folder, as git, a sync program and a copy make it: nothing that was typed is lost from sight.
    const made = () => page.evaluate(async () => (await (await fetch('/api/documents')).json()).find(item => item.id === 'document')?.made);
    const folder = join(workspace, 'documents', 'document'), before = await made();
    await library();
    await cp(folder, join(workspace, 'again'), { recursive: true });
    await rm(folder, { recursive: true });
    await rename(join(workspace, 'again'), folder);
    await waitFor(async () => { const now = await made(); return now && now !== before; }, { what: 'the new folder' });
    await page.reload();
    await libraryReady(page);
    await all();
  });
});

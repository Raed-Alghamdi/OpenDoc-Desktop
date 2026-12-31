// The new wording of a saved comment (Edit comment) that was typed and not saved survives a restart like a comment that was not sent, and
// so it does when the Comments tab is left.
import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { launchApp, newHome, newProfile, newWorkspace, stubNative } from './support/app.mjs';
import { libraryReady, slow, waitFor, waitForExit } from './support/helpers.mjs';
import { unpackedDir } from './support/paths.mjs';
import { waitForNoElectron } from './support/processes.mjs';

const at = '2026-01-05T09:00:00.000Z';
const seeded = (id, blockId, text, status = 'open') => ({ id, blockId, text, quote: '', status, createdAt: at, updatedAt: at, version: 1,
  history: [{ at, action: 'created' }, ...(status === 'resolved' ? [{ at, action: 'resolved' }] : [])] });

test.describe.serial('the new wording of a saved comment', () => {
  let app; let page; let profile; let workspace;
  const home = newHome('kept-comment-edit-home');
  const file = () => join(workspace, 'documents/welcome/comments.json');
  const start = async () => {
    app = await launchApp({ profile, env: { HOME: home } });
    await stubNative(app, { messageChoice: 'Stay' });
    page = await app.firstWindow();
    await libraryReady(page);
    await page.getByText('Welcome to OpenDoc').first().click();
    await page.waitForSelector('canvas', { state: 'attached' });
  };
  const ended = async child => { expect(await waitForExit(child, 30_000)).toBe(true); await waitForNoElectron(30_000); };
  const quit = async () => {
    const child = app.process();
    await app.evaluate(({ app: electron }) => { setImmediate(() => electron.quit()); });
    await ended(child);
  };
  const kill = async () => { const child = app.process(); child.kill('SIGKILL'); await ended(child); };
  const kept = async () => {
    const folder = join(app.dataFolder, 'drafts'), files = await readdir(folder).catch(() => []);
    return (await Promise.all(files.filter(name => name.endsWith('.json')).map(name => readFile(join(folder, name), 'utf8')))).join();
  };
  const panel = () => page.locator('#reader-panel');
  const card = id => panel().locator(`[data-comment-id="${id}"]`);
  const field = id => card(id).getByRole('textbox', { name: 'Edit comment' });
  const toggle = () => page.getByRole('button', { name: /^Comments(, \d+ open)?$/ });
  const showComments = async () => {
    if (await toggle().getAttribute('aria-expanded') !== 'true') await toggle().click();
    await expect(card('one')).toBeVisible(slow);
  };
  const closeComments = async () => { await toggle().click(); await expect(panel()).toBeHidden(); };
  /** As an agent does it, with the command the app ships. */
  const agent = (...words) => promisify(execFile)(join(unpackedDir, 'resources', 'cli', 'opendoc'), ['comments', ...words], { cwd: workspace, env: { PATH: '/usr/bin:/bin', HOME: home, LANG: 'C.UTF-8' }, timeout: 240_000 });
  const saved = async id => JSON.parse(await readFile(file(), 'utf8')).find(row => row.id === id);
  const edit = async id => { await card(id).getByRole('button', { name: 'Edit comment' }).click(); await expect(field(id)).toBeFocused(); };

  test.beforeAll(async () => {
    workspace = await newWorkspace('kept-comment-edit');
    await writeFile(file(), JSON.stringify([
      seeded('one', 'welcome-introduction', 'Shorten this paragraph.'),
      seeded('two', 'welcome-cover-caption', 'اختصر هذا التعليق من فضلك.'),
      seeded('three', 'welcome-edition', 'Name the year once.'),
    ]));
    profile = await newProfile('kept-comment-edit-profile', { defaultWorkspace: workspace });
    await start();
    await showComments();
  });
  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('is back when the Comments tab was left and is opened again', async () => {
    await edit('one');
    await field('one').fill('Shorten this paragraph, and name the reader.');
    await closeComments();
    await showComments();
    await expect(field('one')).toHaveValue('Shorten this paragraph, and name the reader.');
    await page.getByRole('tab', { name: 'History' }).click();
    await expect(field('one')).toHaveCount(0);
    await page.getByRole('tab', { name: /^Comments/ }).click();
    await expect(field('one')).toHaveValue('Shorten this paragraph, and name the reader.');
  });

  test('is back after a quit, which asks nothing, and after the app was killed', async () => {
    if (!await field('one').isVisible()) await edit('one');
    await field('one').fill('Shorten this paragraph to two lines.');
    await closeComments();
    await quit();
    await start();
    await showComments();
    await expect(field('one')).toHaveValue('Shorten this paragraph to two lines.');

    await field('one').fill('اختصر هذه الفقرة إلى سطرين.');
    await waitFor(async () => (await kept()).includes('اختصر هذه الفقرة إلى سطرين.'), { what: 'the words on disk' });
    await kill();
    await start();
    await showComments();
    await expect(field('one')).toHaveValue('اختصر هذه الفقرة إلى سطرين.');

    // Where the panel was open it opens with the document, words and all, and leaves the keyboard to the page.
    await page.reload();
    await page.waitForSelector('canvas', { state: 'attached' });
    await expect(field('one')).toHaveValue('اختصر هذه الفقرة إلى سطرين.');
    await expect(field('one')).not.toBeFocused();
  });

  test('Escape and editing another comment keep the words, Cancel gives them up', async () => {
    await field('one').focus();
    await page.keyboard.press('Escape');
    await expect(field('one')).toHaveCount(0);
    await expect(panel()).toBeVisible();
    await edit('three');
    await field('three').fill('Name the year once, on the cover.');
    await page.keyboard.press('Escape');
    await edit('one');
    await expect(field('one')).toHaveValue('اختصر هذه الفقرة إلى سطرين.');
    await card('one').getByRole('button', { name: 'Cancel' }).click();
    await edit('one');
    await expect(field('one')).toHaveValue('Shorten this paragraph.');
    await card('one').getByRole('button', { name: 'Cancel' }).click();
    await waitFor(async () => !(await kept()).includes('اختصر هذه الفقرة'), { what: 'the first words to go from the disk' });
    expect(await kept()).toContain('on the cover.');
    // The last words that are left are shown when the tab is opened again.
    await closeComments();
    await showComments();
    await expect(field('three')).toHaveValue('Name the year once, on the cover.');
    // Closed with Escape, it stays closed when the list is used to go to a place.
    await field('three').focus();
    await page.keyboard.press('Escape');
    await card('one').locator('.comment-jump').click();
    await expect(page.locator('.component-target.selected, [aria-pressed="true"]').first()).toBeAttached();
    await expect(field('three')).toHaveCount(0);
    await edit('three');
    await expect(field('three')).toHaveValue('Name the year once, on the cover.');
  });

  test('a saved wording is not kept, and a field in which nothing was typed is not opened again', async () => {
    await card('three').getByRole('button', { name: 'Save' }).click();
    await expect(card('three').locator('.comment-jump')).toContainText('Name the year once, on the cover.');
    expect((await saved('three')).text).toBe('Name the year once, on the cover.');
    await waitFor(async () => !await kept(), { what: 'the copy on disk to go' });
    await edit('three');
    await closeComments();
    await quit();
    await start();
    await showComments();
    await expect(card('three').getByRole('button', { name: 'Edit comment' })).toBeVisible();
    await expect(panel().getByRole('textbox', { name: 'Edit comment' })).toHaveCount(0);
  });

  test('a comment that an agent changed or resolved meanwhile says what it says now, and can still be saved', async () => {
    await edit('one');
    await field('one').fill('Two lines, for the board.');
    await waitFor(async () => (await kept()).includes('Two lines, for the board.'), { what: 'the words on disk' });
    await kill();
    await agent('edit', 'welcome', 'one', 'Changed by the agent.');
    await start();
    await showComments();
    await expect(field('one')).toHaveValue('Two lines, for the board.');
    await expect(card('one')).toContainText('This comment was changed while you were editing it.');
    await expect(card('one')).toContainText('Changed by the agent.');
    await card('one').getByRole('button', { name: 'Save' }).click();
    await expect(card('one').locator('.comment-jump')).toContainText('Two lines, for the board.');
    expect(await saved('one')).toMatchObject({ text: 'Two lines, for the board.', history: [{ action: 'created' }, { action: 'edited' }, { action: 'edited', previousText: 'Changed by the agent.' }] });

    await edit('two');
    await field('two').fill('اختصره إلى سطر واحد.');
    await agent('resolve', 'welcome', 'two');
    await expect(panel().getByRole('button', { name: 'Resolved (1)' })).toBeVisible(); // its form is open, in that group
    await expect(field('two')).toHaveValue('اختصره إلى سطر واحد.');
    await expect(card('two')).not.toContainText('was changed while');
    await card('two').getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await saved('two')).text).toBe('اختصره إلى سطر واحد.');
    expect((await saved('two')).status).toBe('resolved');
  });

  test('a field stays open while the wording in it is the one that an agent just wrote', async () => {
    await edit('three');
    await field('three').fill('Something of my own.');
    await agent('edit', 'welcome', 'three', 'Agent wording.');
    await expect(card('three')).toContainText('This comment was changed while you were editing it.');
    await field('three').fill('Agent wording. ');
    // The list is read again because of another comment, and then the same wording arrives as the field's own.
    await agent('edit', 'welcome', 'one', 'Another one changed.');
    await expect(card('one').locator('.comment-jump')).toContainText('Another one changed.');
    await expect(field('three')).toBeFocused();
    await field('three').fill('Agreed by both.');
    await waitFor(async () => (await kept()).includes('Agreed by both.'), { what: 'the words on disk' });
    await agent('edit', 'welcome', 'three', 'Agreed by both.');
    await expect(card('three').getByRole('button', { name: 'Save' })).toBeDisabled();
    await agent('edit', 'welcome', 'one', 'Another one changed again.');
    await expect(card('one').locator('.comment-jump')).toContainText('Another one changed again.');
    await expect(field('three')).toBeFocused();
    expect(await kept()).toContain('Agreed by both.');
    await page.keyboard.press('End');
    await page.keyboard.type(' And more.');
    await expect(field('three')).toHaveValue('Agreed by both. And more.');
    // Its first wording, typed back over the agent's, is one to keep.
    await field('three').fill('Name the year once.');
    await page.keyboard.press('Escape');
    await edit('three');
    await expect(field('three')).toHaveValue('Name the year once.');
    await card('three').getByRole('button', { name: 'Cancel' }).click();
  });

  test('a save that comes too late shows what the comment says now and keeps the words', async () => {
    await edit('three');
    await field('three').fill('The year, once.');
    // The page does not hear of the agent's change: what it reads because of that never comes, and it has asked before Save is clicked.
    await page.evaluate(() => {
      const real = window.fetch.bind(window);
      let held = true;
      globalThis.__unheard = 0;
      window.fetch = async (input, init) => {
        if (held && String(input).endsWith('/comments') && !init?.method) { globalThis.__unheard++; return new Promise(() => {}); }
        const response = await real(input, init);
        if (init?.method === 'PATCH') held = false;
        return response;
      };
    });
    await agent('edit', 'welcome', 'three', 'Changed a moment before.');
    let before = 0;
    await waitFor(async () => { const now = await page.evaluate(() => globalThis.__unheard), quiet = now > 0 && now === before; before = now; return quiet; }, { interval: 1500, what: 'the page to have asked for the change' });
    await expect(card('three')).not.toContainText('Changed a moment before.');
    await card('three').getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('This comment changed elsewhere.').first()).toBeVisible();
    await expect(card('three')).toContainText('Changed a moment before.');
    await expect(field('three')).toHaveValue('The year, once.');
    await card('three').getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await saved('three')).text).toBe('The year, once.');
  });

  test('a save whose answer never came is not offered again', async () => {
    await edit('three');
    await field('three').fill('The year, once and for all.');
    await waitFor(async () => (await kept()).includes('once and for all'), { what: 'the words on disk' });
    // The service writes it and the page does not hear of it.
    await page.evaluate(() => {
      const real = window.fetch.bind(window);
      window.fetch = async (input, init) => { const response = await real(input, init); return init?.method === 'PATCH' ? new Promise(() => {}) : response; };
    });
    await card('three').getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await saved('three')).text).toBe('The year, once and for all.');
    await kill();
    await start();
    await showComments();
    await expect(card('three').locator('.comment-jump')).toContainText('The year, once and for all.');
    await expect(field('three')).toHaveCount(0);
    await waitFor(async () => !await kept(), { what: 'the copy on disk to go' });
  });

  test('deleting a comment does not give up the words that were typed for it', async () => {
    await edit('three');
    await field('three').fill('Name the year on the cover only.');
    await page.keyboard.press('Escape');
    await card('three').getByRole('button', { name: 'Delete comment' }).click();
    const lost = panel().getByRole('textbox', { name: 'Your text' });
    await expect(lost).toHaveValue('Name the year on the cover only.');
    await expect(lost).not.toBeFocused();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(lost).toHaveCount(0);
    await edit('three');
    await expect(field('three')).toHaveValue('Name the year on the cover only.');
    await card('three').getByRole('button', { name: 'Cancel' }).click();
    await waitFor(async () => !await kept(), { what: 'the copy on disk to go' });
  });

  test('the words for a comment that was deleted are shown to copy or discard, and are in its field again when it is restored', async () => {
    await edit('one');
    await field('one').fill('Words for a comment that goes.');
    await waitFor(async () => (await kept()).includes('Words for a comment that goes.'), { what: 'the words on disk' });
    await kill();
    await agent('delete', 'welcome', 'one');
    await start();
    if (await toggle().getAttribute('aria-expanded') !== 'true') await toggle().click();
    const lost = panel().getByRole('textbox', { name: 'Your text' });
    await expect(lost).toHaveValue('Words for a comment that goes.');
    await expect(lost).toHaveAttribute('readonly', '');
    await expect(panel()).toContainText('The comment you were editing was deleted.');
    await panel().getByRole('button', { name: /Recently deleted/ }).click();
    await panel().locator('.deleted-comments').getByRole('button', { name: 'Restore' }).first().click();
    await expect(field('one')).toHaveValue('Words for a comment that goes.');
    await expect(lost).toHaveCount(0);
    // The keyboard is in the field when it goes; another comment's words, typed later, do not hide these.
    await field('one').fill('Words for a comment that goes again.');
    await agent('delete', 'welcome', 'one');
    await expect(lost).toHaveValue('Words for a comment that goes again.');
    await expect(lost).toBeFocused();
    await edit('three');
    await field('three').fill('Words that were typed later.');
    await expect(lost).toHaveValue('Words for a comment that goes again.');
    await panel().getByRole('button', { name: 'Discard' }).click();
    await expect(lost).toHaveCount(0);
    await expect(field('three')).toHaveValue('Words that were typed later.');
    await card('three').getByRole('button', { name: 'Cancel' }).click();
    await waitFor(async () => !await kept(), { what: 'the copy on disk to go' });
  });
});

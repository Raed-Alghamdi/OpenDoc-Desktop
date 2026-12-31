// A text correction that the page could not take into the draft ("Your text is kept here") survives a restart like a typed comment:
// after a quit, which asks nothing about it, and after an end of the app that nobody chose.
import { expect, test } from '@playwright/test';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, newHome, newProfile, newWorkspace, setNative, stubNative } from './support/app.mjs';
import { writeDocument } from './support/documents.mjs';
import { libraryReady, slow, waitFor, waitForExit } from './support/helpers.mjs';
import { waitForNoElectron } from './support/processes.mjs';

const title = 'Quarterly note';
const first = 'The first paragraph of the note.', second = 'The second paragraph of the note.', third = 'The third paragraph of the note.';

test.describe.serial('a correction that the page could not take in', () => {
  let app; let page; let profile; let workspace;
  const home = newHome('kept-correction-home');
  const source = () => join(workspace, 'documents', 'note', 'index.tsx');
  /** Every question is answered with Stay, so an end that asks one does not come. */
  const start = async () => {
    app = await launchApp({ profile, env: { HOME: home } });
    await stubNative(app, { messageChoice: 'Stay' });
    page = await app.firstWindow();
    await libraryReady(page);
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
  const field = () => page.getByLabel('Text correction');
  const problem = () => page.locator('.correction-error');
  const paragraph = words => page.locator(`button[data-text-target][aria-label^="Paragraph: ${words}"]`).first();
  const open = async (words = first) => {
    await page.evaluate(() => { location.hash = 'library'; });
    await page.getByRole('link', { name: new RegExp(title) }).first().click(slow);
    await expect(paragraph(words)).toBeVisible(slow);
  };
  const edit = async words => {
    await paragraph(words).click(slow);
    await page.getByRole('button', { name: 'Edit selected text' }).click();
    await expect(field()).toBeFocused();
  };
  /** What an agent leaves for a moment while it writes: the page shows the last version that could be drawn. */
  const breakSource = async () => {
    const whole = await readFile(source(), 'utf8');
    await writeFile(source(), whole.replace('</Pages>', ''));
    await expect(page.locator('.render-banner.error')).toBeVisible(slow);
    return () => writeFile(source(), whole);
  };

  test.beforeAll(async () => {
    workspace = await newWorkspace('kept-correction');
    await writeDocument(workspace, 'note', { title, paragraphs: [first, second, third] });
    profile = await newProfile('kept-correction-profile', { defaultWorkspace: workspace });
    await start();
  });
  test.afterAll(async () => {
    if (app) await setNative(app, { messageChoice: 'Leave' }).catch(() => {});
    await app?.close().catch(() => {});
  });

  test('is back after a quit and after the app was killed', async () => {
    await open();
    const mend = await breakSource();
    await edit(first);
    await field().fill('Words typed while the document could not be drawn.');
    await expect(problem()).toContainText('Your text is kept here');
    await expect(page.getByText('1 unsaved change')).toHaveCount(0);
    await quit();
    await mend();
    await start();
    await open();
    await expect(field()).toHaveValue('Words typed while the document could not be drawn.', slow);

    await field().fill('Other words, typed after that.');
    await expect(problem()).toBeVisible();
    await waitFor(async () => (await kept()).includes('Other words, typed after that.'), { what: 'the words on disk' });
    await kill();
    await start();
    await open();
    await expect(field()).toHaveValue('Other words, typed after that.', slow);
  });

  test('goes from the disk with Discard, and does not come back', async () => {
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(field()).toHaveCount(0);
    await waitFor(async () => !await kept(), { what: 'the copy on disk to go' });
    await quit();
    await start();
    await open();
    await page.waitForTimeout(1000);
    await expect(field()).toHaveCount(0);
  });

  test('is not covered by another editor while the document still cannot be drawn', async () => {
    const mend = await breakSource();
    await edit(first);
    await field().fill('Words of before.');
    await expect(problem()).toBeVisible();
    await open();
    await expect(field()).toHaveValue('Words of before.', slow);
    await expect(problem()).toContainText('The document is updating.');
    await paragraph(third).click();
    await expect(field()).toHaveValue('Words of before.');
    await mend();
    await expect(page.locator('.render-banner.error')).toHaveCount(0, slow);
    await expect(field()).toHaveValue('Words of before.');
    // "Use latest text" is the user's way to give it up.
    await problem().getByRole('button', { name: 'Use latest text' }).click();
    await expect(field()).toHaveValue(first);
    await waitFor(async () => !await kept(), { what: 'the copy on disk to go' });
    await page.keyboard.press('Escape');
  });

  test('is shown to copy or discard when its component is gone by the next start', async () => {
    await open();
    const mend = await breakSource();
    await edit(second);
    await field().fill('كلمات عن فقرة حُذفت.');
    await expect(problem()).toBeVisible();
    await quit();
    await mend();
    await writeDocument(workspace, 'note', { title, paragraphs: [first] });
    await start();
    await open();
    await expect(field()).toHaveValue('كلمات عن فقرة حُذفت.', slow);
    await expect(field()).toHaveAttribute('readonly', '');
    await expect(field()).toBeInViewport();
    await expect(problem()).toContainText('This component is no longer in the document. Your text is kept here to copy or discard.');
    // Nothing else is said about it: neither that it cannot be corrected, nor that the agent does not see a selection that is not there.
    await expect(page.locator('.text-edit-panel .correction-note')).toHaveCount(0);
    await expect(page.getByText('Your agent may not see the current selection.')).toHaveCount(0);
    // It stands at the bottom, and what is above the page can be used.
    await page.locator('.reader-back').click({ trial: true, timeout: 10_000 });
    const [panel, area] = [await page.locator('.text-edit-panel').boundingBox(), await page.locator('.reader-scroll').boundingBox()];
    expect(panel.y).toBeGreaterThan(area.y + area.height / 3);
    expect(panel.x).toBeGreaterThanOrEqual(area.x);
    // A second restart finds it the same.
    await kill();
    await start();
    await open();
    await expect(field()).toHaveValue('كلمات عن فقرة حُذفت.', slow);
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(field()).toHaveCount(0);
    await waitFor(async () => !await kept(), { what: 'the copy on disk to go' });
    await writeDocument(workspace, 'note', { title, paragraphs: [first, second, third] });
    await expect(paragraph(third)).toBeVisible(slow);
  });

  test('is given up alone when its component is gone, and the draft beside it can be saved', async () => {
    await open();
    await edit(first);
    await field().fill('A finished correction of the first paragraph.');
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByText('1 unsaved change').first()).toBeVisible(slow);
    const mend = await breakSource();
    await edit(third);
    await field().fill('Refused words for the third.');
    await expect(problem()).toBeVisible();
    await waitFor(async () => (await kept()).includes('Refused words for the third.'), { what: 'the words on disk' });
    await kill();
    await mend();
    await writeDocument(workspace, 'note', { title, paragraphs: [first, second] });
    await start();
    await open();
    await expect(field()).toHaveValue('Refused words for the third.', slow);
    await expect(problem()).toContainText('This component is no longer in the document.', { timeout: 30_000 });
    await problem().getByRole('button', { name: 'Discard this text' }).click();
    await expect(field()).toHaveCount(0);
    await waitFor(async () => !(await kept()).includes('Refused words'), { what: 'the refused words to go from the disk' });
    expect(await kept()).toContain('A finished correction of the first paragraph.');
    await page.getByRole('button', { name: 'Refresh draft' }).click();
    await page.getByRole('button', { name: /^Save all/ }).click();
    await waitFor(async () => (await readFile(source(), 'utf8')).includes('A finished correction of the first paragraph.'), { what: 'the draft in the document' });
    await waitFor(async () => !await kept(), { what: 'the copy on disk to go' });
    await writeDocument(workspace, 'note', { title, paragraphs: [first, second, third] });
    await expect(paragraph(third)).toBeVisible(slow);
  });

  test('is also kept when it only takes back what the draft added', async () => {
    await open();
    await edit(first);
    await field().fill(`${first} And more.`);
    await waitFor(async () => (await kept()).includes('And more.'), { what: 'the draft on disk' });
    const mend = await breakSource();
    await field().fill(first);
    await expect(problem()).toContainText('Your text is kept here');
    await waitFor(async () => (await kept()).includes('opendoc:kept-text:'), { what: 'the words on disk' });
    await kill();
    await mend();
    await start();
    await open();
    await expect(field()).toHaveValue(first, slow);
    await expect(problem()).toBeVisible();
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await waitFor(async () => !await kept(), { what: 'the copy on disk to go' });
  });

  test('is not replaced by the draft when it only takes back what the draft added and the document is drawn again', async () => {
    await open();
    await edit(first);
    await field().fill(`${first} And more.`);
    await expect(page.getByText('1 unsaved change').first()).toBeVisible(slow);
    const mend = await breakSource();
    await field().fill(first);
    await expect(problem()).toContainText('Your text is kept here');
    await mend();
    await expect(page.locator('.render-banner.error')).toHaveCount(0, slow);
    await expect(problem()).toContainText('The document changed.', { timeout: 30_000 });
    await expect(field()).toHaveValue(first);
    // "Reset text" shows what the draft has, and that can be edited on once the draft is refreshed.
    await problem().getByRole('button', { name: 'Reset text' }).click();
    await expect(field()).toHaveValue(`${first} And more.`);
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await waitFor(async () => !await kept(), { what: 'the copy on disk to go' });
  });

  test('is still held for review after the draft beside it was refreshed, however much is typed', async () => {
    await open();
    await edit(first);
    await field().fill(`${first} And more.`);
    await expect(page.getByText('1 unsaved change').first()).toBeVisible(slow);
    // An agent changes another paragraph.
    await writeDocument(workspace, 'note', { title, paragraphs: [first, 'The second one, changed by the agent.', third] });
    await expect(page.getByRole('button', { name: 'Refresh draft' })).toBeEnabled({ timeout: 30_000 });
    await field().press('End');
    await page.keyboard.type(' One');
    await expect(problem()).toContainText('The document changed.');
    await page.getByRole('button', { name: 'Refresh draft' }).click();
    await expect(page.getByRole('button', { name: 'Refresh draft' })).toHaveCount(0);
    await field().focus();
    await page.keyboard.press('End');
    await page.keyboard.type(' two');
    await expect(field()).toHaveValue(`${first} And more. One two`);
    await expect(problem()).toContainText('The document changed.');
    expect(await kept()).toContain('opendoc:kept-text:');
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await waitFor(async () => !await kept(), { what: 'the copy on disk to go' });
    await writeDocument(workspace, 'note', { title, paragraphs: [first, second, third] });
    await expect(paragraph(second)).toBeVisible(slow);
  });

  test('an editor in which nothing was typed, or whose words the draft has, is not opened again', async () => {
    await edit(first);
    await page.waitForTimeout(500);
    expect(await kept()).toBe('');
    await kill();
    await start();
    await open();
    await page.waitForTimeout(1000);
    await expect(field()).toHaveCount(0);

    await edit(first);
    await field().fill('Words that the draft took in.');
    await waitFor(async () => (await kept()).includes('Words that the draft took in.'), { what: 'the draft on disk' });
    expect(await kept()).not.toContain('opendoc:kept-text:');
    await kill();
    await start();
    await open('Words that the draft took in.');
    await expect(page.getByText('1 unsaved change').first()).toBeVisible(slow);
    await expect(field()).toHaveCount(0);
  });

  test('Leave, which is asked about the text edits beside it, takes it too; Stay keeps both', async () => {
    const mend = await breakSource();
    await edit(third);
    await field().fill('Words beside a draft.');
    await expect(problem()).toBeVisible();
    await waitFor(async () => (await kept()).includes('Words beside a draft.'), { what: 'the words on disk' });
    const child = app.process();
    await app.evaluate(({ app: electron }) => { setImmediate(() => electron.quit()); });
    expect(await waitForExit(child, 3000)).toBe(false);
    await expect(field()).toHaveValue('Words beside a draft.');
    await setNative(app, { messageChoice: 'Leave' });
    await quit();
    expect(await kept()).toBe('');
    await mend();
    await start();
    await open();
    await page.waitForTimeout(1000);
    await expect(field()).toHaveCount(0);
    await expect(page.getByText('1 unsaved change')).toHaveCount(0);
  });
});

// A whole template filled in by hand: every text of a Pitch deck in one draft, which is more than one save once took, and a
// text that does not fit its place, which no longer keeps the page from showing every other change.
import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, newProfile, newWorkspace, stubNative } from './support/app.mjs';
import { libraryReady, slow } from './support/helpers.mjs';

test.describe.serial('a whole template by hand', () => {
  let app; let page; let workspace;
  const box = () => page.getByRole('textbox', { name: 'Slide number' });
  const editor = () => page.getByRole('textbox', { name: 'Text correction' });
  const saveAll = () => page.getByRole('button', { name: /Save all/ });
  const discard = () => page.locator('.save-bar').getByRole('button', { name: 'Discard' });
  const question = () => page.getByRole('alertdialog');
  const misfit = () => page.locator('.edit-session-notice', { hasText: 'then save.' });
  const count = number => expect(page.locator('.save-bar')).toContainText(`${number} unsaved change${number === 1 ? '' : 's'}`);
  const place = target => page.locator(`[data-text-target="${target.id}"]`);
  const source = () => readFile(join(workspace, 'documents/our-pitch/index.tsx'), 'utf8');
  const artifact = () => page.evaluate(() => fetch('/api/documents').then(response => response.json()).then(all => all.find(item => item.id === 'our-pitch').artifact));
  /** Every text that a click can replace, once each, in the order of the slides. */
  const texts = async () => {
    const seen = new Set();
    return (await artifact()).textTargets.flatMap(target => {
      const run = target.runs.find(item => item.source && !item.protected);
      if (!run || !/[\p{L}\p{N}]/u.test(run.source.value) || seen.has(run.source.bindingId)) return [];
      seen.add(run.source.bindingId);
      return [{ id: target.id, text: run.source.value, whole: target.text, slide: target.lines[0].page }];
    }).sort((one, other) => one.slide - other.slide);
  };
  const go = async slide => {
    // Typed as somebody does it, while the slides may still be moving from the last one.
    await box().click();
    await page.keyboard.type(String(slide));
    await page.keyboard.press('Enter');
    await expect(box()).toHaveValue(String(slide));
  };
  /** Clicks a text, types over it and goes on. */
  const type = async (target, words) => {
    await place(target).click();
    await expect(editor()).toBeFocused();
    expect(await editor().evaluate(field => field.value.slice(field.selectionStart, field.selectionEnd))).toBe(target.text);
    await page.keyboard.insertText(words);
    await page.keyboard.press('Escape');
    await expect(editor()).toHaveCount(0);
  };
  /** Other words of the same length and nearly the same width, so that they fit where the template's did. */
  const others = text => text.replace(/[a-z\d]/gi, letter => 'edsbatqnljivwhopgcrfumkyxzEDSBATQNLJIVWHOPGCRFUMKYXZ1032547698'['abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.indexOf(letter)]);
  const save = async () => { await saveAll().click(); await expect(page.locator('.save-bar')).toContainText('All changes saved', slow); };
  const shown = (target, words) => expect(place(target)).toHaveAttribute('aria-label', new RegExp(words.replace(/[^\p{L}\p{N}]+/gu, '.*').slice(0, 60)), slow);
  const long = 'Words that somebody pasted here without looking at the room there is for them. '.repeat(12).trim();

  test.beforeAll(async () => {
    workspace = await newWorkspace('whole-template');
    app = await launchApp({ profile: await newProfile('whole-template-profile', { defaultWorkspace: workspace }) });
    await stubNative(app);
    page = await app.firstWindow();
    await libraryReady(page);
    await page.evaluate(() => { location.hash = 'templates/pitch-deck'; });
    // Said before anybody begins: nobody without an agent can put a picture into its frames.
    await expect(page.getByText('Its picture places stay empty: only your agent can put pictures in.')).toBeVisible(slow);
    await page.getByRole('button', { name: 'Fill it in yourself…', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Fill it in yourself' });
    await expect(dialog.getByText('Its picture places stay empty: only your agent can put pictures in.')).toBeVisible();
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Our pitch');
    await dialog.getByRole('button', { name: 'Create and fill in' }).click();
    await page.waitForSelector('[data-sheet="1"] [data-text-target]', { state: 'attached', timeout: 180_000 });
  });

  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('every text is typed over, without a save in between, and one save takes them all', async () => {
    test.setTimeout(600_000);
    const all = await texts();
    expect(all.length).toBeGreaterThan(110);
    const words = all.map(({ text }) => others(text));
    let slide = 0;
    for (const [index, target] of all.entries()) {
      if (target.slide !== slide) { slide = target.slide; await go(slide); }
      await type(target, words[index]);
    }
    await count(all.length);
    await shown(all.at(-1), words.at(-1));
    await expect(misfit()).toHaveCount(0);
    await save();
    const text = await source();
    for (const value of words) expect(text).toContain(JSON.stringify(value).slice(1, -1));
    // What the PDF was made with, and the texts it was found to have.
    const printed = (await artifact()).textTargets.map(target => target.text).join('\n');
    for (const value of words) expect(printed).toContain(value);
  });

  test('a text that does not fit is named, the page goes on showing what is typed, and nothing is lost', async () => {
    const all = await texts();
    const claim = all.find(target => target.slide === 3 && target.text.length > 20), later = all.find(target => target.slide === 6 && target.text.length > 10);
    const before = await source();
    await go(3);
    await type(claim, long);
    const sentence = '“Words that somebody pasted here without…” does not fit its place on slide 3. Shorten it, then save.';
    await expect(misfit().getByText(sentence)).toBeVisible(slow);
    await go(6);
    await type(later, 'Typed later');
    await shown(later, 'Typed later');
    await expect(misfit().getByText(sentence)).toBeVisible(slow);
    // Nowhere in the words that agents get, which name containers.
    await expect(page.getByText(/layout note|container|clipped/)).toHaveCount(0);

    // Refused in the same words, with both changes still there, and what was typed just before is shown all the same.
    await type({ ...later, text: 'Typed later' }, 'Typed at once');
    await saveAll().click();
    await expect(misfit().getByText(sentence)).toBeVisible(slow);
    await shown(later, 'Typed at once');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await count(2);
    expect(await source()).toBe(before);

    await misfit().getByRole('button', { name: 'Show' }).click();
    await expect(box()).toHaveValue('3');
    await expect(place(claim)).toHaveAttribute('aria-pressed', 'true');
    await expect(place(claim)).toBeInViewport();
    await page.getByRole('button', { name: 'Edit selected text' }).click();
    await expect(editor()).toHaveValue(long);
    await editor().fill('Short again');
    await page.keyboard.press('Escape');
    await expect(misfit()).toHaveCount(0, slow);

    // Without its title the deck gives no new pages at all. It is said in the same way, and Undo brings the title back.
    const title = all.find(target => target.id.startsWith('company-name'));
    await go(1);
    await place(title).click();
    await editor().fill('');
    await page.keyboard.press('Escape');
    await expect(misfit().getByText(`The text that said “${title.text}” on slide 1 cannot be left empty. Type something there, then save.`)).toBeVisible(slow);
    await page.keyboard.press('Control+z');
    await expect(misfit()).toHaveCount(0, slow);
    await save();
    expect(await source()).toContain('Short again');
    expect(await source()).toContain('Typed at once');
  });

  test('Discard asks when there is more than one change, and keeps them unless it is told', async () => {
    const [one, other] = (await texts()).filter(target => target.slide === 3);
    const before = await source();
    await go(3);
    await type(one, 'One');
    await discard().click();
    await expect(page.locator('.save-bar')).toHaveCount(0);
    await expect(question()).toHaveCount(0);

    await type(one, 'One');
    await type(other, 'Two');
    for (const keep of [() => page.keyboard.press('Escape'), () => page.keyboard.press('Enter')]) {
      await discard().focus();
      await page.keyboard.press('Enter');
      await expect(question()).toContainText('Discard 2 unsaved changes?What you typed since the last save is lost.');
      await expect(question().getByRole('button', { name: 'Keep editing' })).toBeFocused();
      // The draft behind the question stays as it is asked about.
      await page.keyboard.press('Control+z');
      await expect(question()).toContainText('Discard 2 unsaved changes?');
      await keep();
      await expect(question()).toHaveCount(0);
      await count(2);
    }
    // The History panel offers it too, because a draft is in the way of a restore.
    await page.getByRole('button', { name: 'Version history' }).click();
    await page.locator('.history-notice-actions').getByRole('button', { name: 'Discard' }).click();
    await expect(question()).toContainText('Discard 2 unsaved changes?');
    await page.keyboard.press('Escape');
    await count(2);
    await page.getByRole('button', { name: 'Version history' }).click();
    await discard().click();
    await question().getByRole('button', { name: 'Discard' }).click();
    await expect(question()).toHaveCount(0);
    await expect(page.locator('.save-bar')).toHaveCount(0);
    await expect(page.locator('.reader-scroll')).toBeFocused();
    expect(await source()).toBe(before);
  });
});

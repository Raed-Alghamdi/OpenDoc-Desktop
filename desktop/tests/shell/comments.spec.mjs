// Resolve and Reopen in the reader's Comments panel: resolved comments leave the open list for a group at the end, Undo
// brings one back, focus stays in the list, a comment changed by someone else is not overwritten, and nothing is offered
// while the workspace is read-only (workspace-versions.spec.mjs) or the service is away.
import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { launchApp, newProfile, newWorkspace } from './support/app.mjs';
import { libraryReady } from './support/helpers.mjs';
import { unpackedDir } from './support/paths.mjs';

const at = '2026-01-05T09:00:00.000Z';
const seeded = (id, blockId, text, status = 'open') => ({ id, blockId, text, quote: '', status, createdAt: at, updatedAt: at, version: 1,
  history: [{ at, action: 'created' }, ...(status === 'resolved' ? [{ at, action: 'resolved' }] : [])] });

test.describe.serial('resolve and reopen comments', () => {
  let app; let page; let workspace; let profile;
  const file = () => join(workspace, 'documents/welcome/comments.json');
  const statuses = async () => Object.fromEntries(JSON.parse(await readFile(file(), 'utf8')).map(row => [row.id, row.status]));
  const panel = () => page.locator('#reader-panel');
  const card = id => panel().locator(`[data-comment-id="${id}"]`);
  const openCards = () => panel().locator('.comment-card.open');
  const group = () => panel().getByRole('button', { name: /^Resolved \(/ });
  const badge = count => page.getByRole('button', { name: count ? `Comments, ${count} open` : 'Comments', exact: true });

  test.beforeAll(async () => {
    workspace = await newWorkspace('comments');
    await writeFile(file(), JSON.stringify([
      seeded('one', 'welcome-introduction', 'Shorten this paragraph.'),
      seeded('two', 'welcome-cover-caption', 'اختصر هذا التعليق من فضلك، ثم راجع العنوان.'),
      seeded('three', 'welcome-edition', 'Name the year once.'),
      seeded('done', 'welcome-introduction', 'Already dealt with.', 'resolved'),
    ]));
    profile = await newProfile('comments-profile', { defaultWorkspace: workspace });
    app = await launchApp({ profile });
    page = await app.firstWindow();
    await libraryReady(page);
    await page.getByText('Welcome to OpenDoc').first().click();
    await page.waitForSelector('canvas', { state: 'attached' });
    await badge(3).click();
  });

  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('open comments come first and resolved ones wait in a closed group', async () => {
    await expect(openCards()).toHaveCount(3);
    await expect(group()).toHaveText('Resolved (1)');
    await expect(group()).toHaveAttribute('aria-expanded', 'false');
    await expect(card('done')).toHaveCount(0);
  });

  test('Resolve moves a comment into the group, updates the badge and the marker, and focuses the next one', async () => {
    const marked = () => page.locator('.comment-marker').count();
    await expect.poll(marked).toBeGreaterThan(1);
    const before = await marked();
    await card('two').getByRole('button', { name: 'Resolve comment' }).focus();
    await page.keyboard.press('Enter');
    await expect(openCards()).toHaveCount(2);
    await expect(badge(2)).toBeVisible();
    await expect(group()).toHaveText('Resolved (2)');
    await expect(card('three').getByRole('button', { name: 'Resolve comment' })).toBeFocused();
    await expect.poll(marked).toBeLessThan(before);
    expect((await statuses()).two).toBe('resolved');
  });

  test('Undo on the notice opens it again', async () => {
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(openCards()).toHaveCount(3);
    await expect(badge(3)).toBeVisible();
    await expect.poll(async () => (await statuses()).two).toBe('open');
  });

  test('Reopen, in the opened group, returns the comment and focuses it', async () => {
    await group().click();
    await card('done').getByRole('button', { name: 'Reopen comment' }).click();
    await expect(openCards()).toHaveCount(4);
    await expect(card('done').locator('.comment-jump')).toBeFocused();
    await expect(group()).toHaveCount(0);
  });

  test('with none left open, focus goes to the group and the list says so', async () => {
    for (let left = 4; left > 0; left--) {
      await openCards().first().getByRole('button', { name: 'Resolve comment' }).click();
      await expect(openCards()).toHaveCount(left - 1);
    }
    await expect(panel().getByText('No open comments', { exact: true })).toBeVisible();
    await expect(badge(0)).toBeVisible();
    await expect(group()).toBeFocused();
    await expect(group()).toHaveText('Resolved (4)');
    await expect(group()).toHaveAttribute('aria-expanded', 'false');
  });

  test('a comment the command changed first is left as it is, and the list catches up', async () => {
    await group().click();
    await card('one').getByRole('button', { name: 'Reopen comment' }).click();
    await expect(openCards()).toHaveCount(1);
    // The page holds version N. The command edits it while the page's own reads are held back until the write has been
    // answered, so the click really is late however slowly the change reaches the page.
    await page.evaluate(() => {
      const real = window.fetch.bind(window);
      let held = true;
      window.fetch = async (input, init) => {
        if (held && String(input).endsWith('/comments') && !init?.method) return new Promise(() => {});
        const response = await real(input, init);
        if (init?.method === 'PATCH') held = false;
        return response;
      };
    });
    const launcher = join(unpackedDir, 'resources', 'cli', 'opendoc');
    await promisify(execFile)(launcher, ['comments', 'edit', 'welcome', 'one', 'Changed by the agent.'], { cwd: workspace, env: { PATH: '/usr/bin:/bin', HOME: profile, LANG: 'C.UTF-8' }, timeout: 240_000 });
    await card('one').getByRole('button', { name: 'Resolve comment' }).click();
    await expect(page.getByText('This comment changed elsewhere, so nothing was done.').first()).toBeVisible();
    await expect(card('one').getByText('Changed by the agent.')).toBeVisible();
    expect((await statuses()).one).toBe('open');
    // The button was disabled while the answer was awaited; the keyboard comes back to it.
    await expect(card('one').getByRole('button', { name: 'Resolve comment' })).toBeFocused();
  });

  test('after Resolve, focus skips an open comment that is being edited', async () => {
    for (const id of ['two', 'three']) await card(id).getByRole('button', { name: 'Reopen comment' }).click();
    await expect(openCards()).toHaveCount(3);
    await card('two').getByRole('button', { name: 'Edit comment' }).click();
    await card('one').getByRole('button', { name: 'Resolve comment' }).click();
    await expect(openCards()).toHaveCount(2);
    await expect(card('three').getByRole('button', { name: 'Resolve comment' })).toBeFocused();
  });

  test('Cancel and Escape on an edit give the keyboard back to Edit', async () => {
    const edit = card('two').getByRole('button', { name: 'Edit comment' });
    await card('two').getByRole('button', { name: 'Cancel' }).click();
    await expect(edit).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(card('two').getByRole('textbox', { name: 'Edit comment' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(edit).toBeFocused();
  });

  test('the age of a comment moves on in a window where nothing else does', async () => {
    const launcher = join(unpackedDir, 'resources', 'cli', 'opendoc');
    await promisify(execFile)(launcher, ['comments', 'add', 'welcome', 'welcome-introduction', 'Written just now.'], { cwd: workspace, env: { PATH: '/usr/bin:/bin', HOME: profile, LANG: 'C.UTF-8' }, timeout: 240_000 });
    const age = panel().locator('.comment-card.open', { hasText: 'Written just now.' }).locator('time');
    await expect(age).toHaveText('now');
    // The panel is opened again under the test's clock, so that its timers are the test's too.
    await page.clock.install();
    await badge(3).click();
    await expect(panel()).toBeHidden();
    await badge(3).click();
    await expect(age).toHaveText('now');
    await page.clock.fastForward('07:31'); // ages move in steps of half a minute
    await expect(age).toHaveText('7m ago');
  });
});

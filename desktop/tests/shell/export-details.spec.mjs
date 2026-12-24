// Small things around an export that the app says or does differently from the browser edition: showing a file that
// has gone, the words after "Download a copy", and a selection that could not be shared with the agent.
import { expect, test } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { launchApp, nativeCalls, newProfile, newWorkspace, setNative, stubNative } from './support/app.mjs';
import { libraryReady } from './support/helpers.mjs';

test.describe.configure({ mode: 'serial' });

let app, page, workspace;

test.beforeAll(async () => {
  workspace = await newWorkspace('export-details');
  app = await launchApp({ profile: await newProfile('export-details-profile', { defaultWorkspace: workspace }) });
  await stubNative(app, {});
  await setNative(app, { saveDialog: { canceled: true } });
  page = await app.firstWindow();
  await libraryReady(page);
  await page.getByText('Welcome to OpenDoc').first().click();
  await page.waitForSelector('canvas', { state: 'attached' });
});
test.afterAll(async () => { await app?.close().catch(() => {}); });

test('the app does not speak of a browser after "Download a copy", and says when the file to show has gone', async () => {
  await page.getByRole('button', { name: 'Export document' }).click();
  await page.getByRole('button', { name: 'Save PDF' }).click();
  await page.getByRole('link', { name: 'Download a copy' }).click();
  await expect.poll(async () => (await nativeCalls(app)).saves.length).toBe(1);
  await expect(page.locator('.export-dropdown')).not.toContainText(/browser/i);
  await rm(`${workspace}/output/Welcome to OpenDoc.pdf`);
  await page.getByRole('button', { name: 'Show in folder' }).click();
  await expect(page.locator('.export-dropdown').getByRole('alert')).toHaveText('This exported file is no longer available. Export a new copy.');
  expect((await nativeCalls(app)).folders).toEqual([]);
  // The button is disabled while it looks; the keyboard stays on it.
  await expect(page.getByRole('button', { name: 'Show in folder' })).toBeFocused();
  await page.keyboard.press('Escape');
});

test('in Previous exports, a file found to be gone leaves the keyboard on its Delete button', async () => {
  await page.getByRole('button', { name: 'Export document' }).click();
  await page.getByRole('button', { name: 'Save PDF' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Export document' }).click();
  await page.getByRole('button', { name: 'Previous exports' }).click();
  const show = page.getByRole('dialog').getByRole('button', { name: /^Show in folder:/ }).first();
  await expect(show).toBeEnabled();
  await rm(`${workspace}/output/Welcome to OpenDoc.pdf`);
  await show.focus();
  await page.keyboard.press('Enter');
  await expect(show).toBeDisabled();
  await expect(page.getByRole('dialog').getByRole('button', { name: /^Delete export:/ }).first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a selection that cannot be shared is sent once more, then said in one line that goes away when it works again', async () => {
  // The app's own scheme cannot be intercepted from outside, so the page's fetch fails in its place.
  await page.evaluate(() => {
    const real = window.fetch;
    window.__context = { failures: 1, seen: 0 };
    window.fetch = (input, init) => {
      if (String(input) !== '/api/context') return real(input, init);
      window.__context.seen++;
      return window.__context.failures-- > 0 ? Promise.resolve(Response.json({ error: 'no' }, { status: 500 })) : real(input, init);
    };
  });
  const fail = times => page.evaluate(value => { window.__context.failures = value; }, times);
  const seen = () => page.evaluate(() => window.__context.seen);
  const notice = page.getByText('Your agent may not see the current selection.');
  const next = page.getByRole('button', { name: 'Next page' });
  await next.click();
  await expect.poll(seen, { timeout: 10_000 }).toBe(2);
  await expect(notice).toHaveCount(0);
  await fail(1000);
  await next.click();
  await expect(notice).toBeVisible();
  await expect(notice.locator('..')).toHaveAttribute('role', 'status');
  await fail(0);
  await next.click();
  await expect(notice).toHaveCount(0);
});

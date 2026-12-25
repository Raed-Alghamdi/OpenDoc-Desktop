// The buttons of a pack dialog sit on its bottom edge while its text scrolls, so that no line is cut in half above them.
import { expect, test } from '@playwright/test';
import { launchApp, newProfile, newWorkspace, stubNative } from './support/app.mjs';
import { libraryReady } from './support/helpers.mjs';

test('the footer of a scrolling pack dialog is flush with the bottom, at a wide and a narrow size', async () => {
  const workspace = await newWorkspace('pack-dialog');
  const app = await launchApp({ profile: await newProfile('pack-dialog-profile', { defaultWorkspace: workspace }) });
  try {
    await stubNative(app, {});
    const page = await app.firstWindow();
    await libraryReady(page);
    await page.evaluate(() => { location.hash = '#themes'; });
    await page.getByRole('button', { name: /Import pack/ }).first().click();
    const dialog = page.locator('.pack-import-dialog');
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
    // Stands in for a long review.
    await dialog.locator('.pack-step').evaluate(step => step.prepend(Object.assign(document.createElement('div'), { style: 'height: 900px' })));
    for (const [width, height] of [[1280, 700], [500, 520]]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
      await expect.poll(() => dialog.evaluate(element => {
        element.scrollTop = 0;
        const inside = element.getBoundingClientRect().bottom - parseFloat(getComputedStyle(element).borderBottomWidth);
        return element.scrollHeight > element.clientHeight && Math.abs(inside - element.querySelector('.dialog-actions').getBoundingClientRect().bottom) < 1.5;
      })).toBe(true);
    }
  } finally { await app.close().catch(() => {}); }
});

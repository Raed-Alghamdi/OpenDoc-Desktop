// A right click in a text field offers the clipboard.
import { expect, test } from '@playwright/test';
import { launchApp, newProfile, newWorkspace } from './support/app.mjs';
import { libraryReady, waitFor } from './support/helpers.mjs';

test('a text field has Cut, Copy and Paste; a place with nothing to copy has no menu', async () => {
  const workspace = await newWorkspace('context-menu');
  const app = await launchApp({ profile: await newProfile('context-menu-profile', { defaultWorkspace: workspace }) });
  try {
    // Records the menus instead of showing them.
    await app.evaluate(({ Menu }) => {
      globalThis.__popups = [];
      Menu.prototype.popup = function () { globalThis.__popups.push(this.items.filter(item => item.type !== 'separator').map(item => item.role.toLowerCase())); };
    });
    const popups = () => app.evaluate(() => globalThis.__popups);
    const page = await app.firstWindow();
    await libraryReady(page);
    await page.locator('h1').first().click({ button: 'right' });
    const field = page.getByRole('searchbox').or(page.getByPlaceholder(/Search/)).first();
    await field.fill('abc');
    await field.click({ button: 'right' });
    await waitFor(async () => (await popups()).length > 0, { what: 'the menu' });
    expect(await popups()).toEqual([['cut', 'copy', 'paste', 'selectall']]);
  } finally { await app.close().catch(() => {}); }
});

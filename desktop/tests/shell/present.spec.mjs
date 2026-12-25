// Presenting a presentation: full screen from the button and the menu, the keys of presentation programs, the black end
// screen, sharp slides, unsaved edits, a change while presenting, and the browser edition's own F5.
import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, newProfile, newWorkspace, stubNative } from './support/app.mjs';
import { libraryReady, waitFor } from './support/helpers.mjs';

const menuItem = (app, id) => app.evaluate(({ Menu }, name) => Menu.getApplicationMenu().getMenuItemById(name).enabled, id);
const clickMenu = (app, id) => app.evaluate(({ Menu }, name) => { Menu.getApplicationMenu().getMenuItemById(name).click(); }, id);
const filled = page => page.evaluate(() => !!document.fullscreenElement);
const awake = app => app.evaluate(() => globalThis.__awake);
const stage = page => page.locator('.present-stage');
const at = (page, slide) => expect(stage(page)).toHaveAttribute('data-slide', String(slide));
/** The slide on screen: how it fits the stage, and whether its canvas has one pixel for each of the screen's. */
const shown = page => page.evaluate(() => {
  const slide = document.querySelector('.present-slide[data-shown="true"]');
  if (!slide) return null;
  const canvas = slide.querySelector('canvas'), box = canvas.getBoundingClientRect(), stage = document.querySelector('.present-stage').getBoundingClientRect();
  return { slide: Number(slide.dataset.slide), hash: slide.querySelector('.pdf-page').dataset.renderHash, sharp: Math.abs(canvas.width - box.width * devicePixelRatio) <= 1,
    fits: Math.max(box.width / stage.width, box.height / stage.height), centered: Math.abs((box.left + box.right) - (stage.left + stage.right)) <= 2 && Math.abs((box.top + box.bottom) - (stage.top + stage.bottom)) <= 2 };
});

async function openDeck(page) {
  await page.getByText('Welcome to OpenDoc').nth(0).waitFor();
  await page.evaluate(() => { location.hash = 'document/welcome-presentation'; });
  await page.waitForSelector('[data-sheet="1"] [data-pdf-text]', { state: 'attached', timeout: 120_000 });
}
const goSlide = async (page, number) => {
  const input = page.getByRole('textbox', { name: 'Slide number' });
  await input.fill(String(number));
  await input.press('Enter');
};

test.describe.serial('presenting', () => {
  let app; let page; let workspace;
  const button = () => page.getByRole('button', { name: 'Present', exact: true });
  const dialog = () => page.getByRole('dialog', { name: /^Presenting / });

  test.beforeAll(async () => {
    workspace = await newWorkspace('present');
    app = await launchApp({ profile: await newProfile('present-profile', { defaultWorkspace: workspace }) });
    await stubNative(app);
    page = await app.firstWindow();
    await libraryReady(page);
    await app.evaluate(({ powerSaveBlocker }) => {
      globalThis.__awake = [];
      const { start, stop } = powerSaveBlocker;
      powerSaveBlocker.start = type => { globalThis.__awake.push(type); return start.call(powerSaveBlocker, type); };
      powerSaveBlocker.stop = id => { globalThis.__awake.push('stopped'); return stop.call(powerSaveBlocker, id); };
    });
  });

  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('a document has nothing to present', async () => {
    await page.evaluate(() => { location.hash = 'document/welcome'; });
    await page.waitForSelector('[data-sheet="1"] [data-pdf-text]', { state: 'attached', timeout: 120_000 });
    await expect(button()).toHaveCount(0);
    expect(await menuItem(app, 'page:present')).toBe(false);
  });

  test('the button presents from the slide in view, full screen, sharp, with the screen kept awake', async () => {
    await openDeck(page);
    await goSlide(page, 3);
    await waitFor(() => menuItem(app, 'page:present'), { what: 'the reader to offer Present' });
    await button().click();
    await expect(dialog()).toBeVisible();
    await expect(stage(page)).toBeFocused();
    await at(page, 3);
    await expect.poll(() => filled(page)).toBe(true);
    await expect.poll(async () => (await shown(page))).toMatchObject({ slide: 3, sharp: true, centered: true });
    expect((await shown(page)).fits).toBeGreaterThan(0.99);
    await expect.poll(() => awake(app)).toEqual(['prevent-display-sleep']);
    // Nothing of the reader: no targets, markers or text layer.
    await expect(page.locator('.present .component-target, .present .comment-marker, .present .textLayer')).toHaveCount(0);
    // The slides beside it are drawn before they are asked for.
    for (const slide of [2, 4]) await expect(page.locator(`.present-slide[data-slide="${slide}"] .pdf-page`)).toHaveAttribute('data-rendered', 'true');
  });

  test('the keys and a click step, Home and End jump, and the pointer and counter leave when still', async () => {
    for (const [index, key] of ['ArrowRight', 'ArrowDown', 'Space', 'Enter', 'PageDown'].entries()) {
      await page.keyboard.press(key);
      await at(page, 4 + index);
    }
    for (const [index, key] of ['ArrowLeft', 'ArrowUp', 'Backspace', 'PageUp'].entries()) {
      await page.keyboard.press(key);
      await at(page, 7 - index);
    }
    await stage(page).click({ position: { x: 200, y: 200 } });
    await at(page, 5);
    await page.keyboard.press('Home');
    await at(page, 1);
    await page.keyboard.press('ArrowLeft');
    await at(page, 1);
    await expect(page.locator('.present [role="status"]')).toHaveText(/^Slide 1 of \d+$/);
    await expect(stage(page)).toHaveClass(/idle/, { timeout: 5000 });
    await expect(page.locator('.present-counter')).toHaveCSS('opacity', '0');
    expect(await stage(page).evaluate(element => getComputedStyle(element).cursor)).toBe('none');
    await page.mouse.move(300, 300);
    await page.mouse.move(320, 320);
    await expect(stage(page)).not.toHaveClass(/idle/);
    await expect(page.locator('.present-counter')).toHaveCSS('opacity', '1');
  });

  test('B and the full stop black the screen, and the next step brings the same slide back', async () => {
    const slide = await stage(page).getAttribute('data-slide');
    for (const key of ['b', '.']) {
      await page.keyboard.press(key);
      await expect(page.locator('.present-blank')).toBeVisible();
      await page.keyboard.press(key);
      await expect(page.locator('.present-blank')).toHaveCount(0);
    }
    await page.keyboard.press('b');
    await page.keyboard.press('PageDown');
    await expect(page.locator('.present-blank')).toHaveCount(0);
    await at(page, slide);
  });

  test('after the close button has had the focus, a step goes back to the slide, and high contrast keeps the screen black', async () => {
    const close = page.getByRole('button', { name: 'End presentation' });
    await page.keyboard.press('Home');
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(stage(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('ArrowRight');
    await at(page, 2);
    await expect(stage(page)).toBeFocused();
    await page.keyboard.press('Space');
    await at(page, 3);
    await page.emulateMedia({ forcedColors: 'active' });
    await expect(page.locator('.present')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
    await page.emulateMedia({ forcedColors: 'none' });
  });

  test('the black screen follows the last slide, one more step leaves, and the reader is at the last slide', async () => {
    await page.keyboard.press('End');
    const count = Number(await stage(page).getAttribute('data-slide'));
    expect(count).toBeGreaterThan(5);
    await page.keyboard.press('ArrowRight');
    await at(page, 'end');
    await expect(page.locator('.present-message')).toContainText('The presentation has ended');
    await page.keyboard.press('ArrowLeft');
    await at(page, count);
    await page.keyboard.press('Space');
    await page.keyboard.press('Space');
    await expect(dialog()).toBeHidden();
    await expect.poll(() => filled(page)).toBe(false);
    await expect.poll(() => awake(app)).toEqual(['prevent-display-sleep', 'stopped']);
    await expect(page.getByRole('textbox', { name: 'Slide number' })).toHaveValue(String(count));
    await expect(button()).toBeFocused();
    await expect(button()).toHaveAttribute('aria-description', 'Present from this slide');
  });

  test('ended on the last slide by Escape, the reader is on it, and its number and strip follow a scroll', async () => {
    const count = String(await page.locator('.page-thumb').count());
    const input = page.getByRole('textbox', { name: 'Slide number' });
    await goSlide(page, 1);
    await expect(input).toHaveValue('1');
    await button().click();
    await expect.poll(() => filled(page)).toBe(true);
    await page.keyboard.press('End');
    await page.keyboard.press('Escape');
    await expect(dialog()).toBeHidden();
    await expect.poll(() => filled(page)).toBe(false);
    await page.waitForTimeout(1600); // past the moment the reader is held at the slide
    await expect(input).toHaveValue(count);

    // A number typed and entered leaves the keyboard in the field, which goes on following the pages.
    await goSlide(page, 2);
    await expect(input).toBeFocused();
    await page.locator('.reader-scroll').hover();
    await page.mouse.wheel(0, 100_000);
    await expect(input).toHaveValue(count);
    await expect(page.locator('.page-thumb.active')).toBeInViewport();
    await goSlide(page, 1);
    await expect(page.locator('.page-thumb.active')).toBeInViewport();

    // Escape gives up a number half typed: the field names the slide on screen again, not what was typed.
    await input.fill('3');
    await input.press('Escape');
    await expect(input).toHaveValue('1');
    await expect(input).toBeFocused();
    await input.blur();
    await expect(page.locator('.page-thumb.active')).toHaveAttribute('aria-label', 'Go to slide 1');
  });

  test('the menu presents too, and Escape or the system\'s way out of full screen ends it at the slide shown', async () => {
    await goSlide(page, 2);
    // A click or key lets a page fill the screen for a few seconds. A menu click gives it neither, so let that pass.
    await page.waitForTimeout(6000);
    await clickMenu(app, 'page:present');
    await new Promise(accept => setTimeout(accept, 1500));
    await at(page, 2);
    await expect.poll(() => filled(page)).toBe(true);
    console.log('WINDOW', await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; return JSON.stringify({ full: window.isFullScreen(), menu: window.isMenuBarVisible(), size: window.getContentSize() }); }));
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Escape');
    await expect(dialog()).toBeHidden();
    await expect.poll(() => filled(page)).toBe(false);
    await expect(page.getByRole('textbox', { name: 'Slide number' })).toHaveValue('4');

    await button().click();
    await expect.poll(() => filled(page)).toBe(true);
    await page.keyboard.press('ArrowRight');
    await page.evaluate(() => document.exitFullscreen());
    await expect(dialog()).toBeHidden();
    await expect(page.getByRole('textbox', { name: 'Slide number' })).toHaveValue('5');
    await button().click();
    await page.mouse.move(100, 100);
    await page.mouse.move(120, 120);
    await page.getByRole('button', { name: 'End presentation' }).click();
    await expect(dialog()).toBeHidden();
  });

  test('a change to the presentation shows on the same slide', async () => {
    await goSlide(page, 2);
    await button().click();
    await expect.poll(async () => (await shown(page))?.slide).toBe(2);
    const before = (await shown(page)).hash;
    const entry = join(workspace, 'documents/welcome-presentation/index.tsx');
    const text = await readFile(entry, 'utf8');
    await writeFile(entry, text.replace('You direct. The work takes shape.', 'You lead. The work takes shape.'));
    await expect.poll(async () => (await shown(page))?.hash, { timeout: 90_000 }).not.toBe(before);
    expect((await shown(page)).slide).toBe(2);
    await at(page, 2);
    const edited = (await shown(page)).hash;
    await writeFile(entry, text);
    await expect.poll(async () => (await shown(page))?.hash, { timeout: 90_000 }).not.toBe(edited);
    await page.keyboard.press('Escape');
    await expect(dialog()).toBeHidden();
  });

  test('a screen reader is read the words on the slide, also those a style sets in capitals', async () => {
    const entry = join(workspace, 'documents/welcome-presentation/index.tsx');
    const text = await readFile(entry, 'utf8');
    const sheet = page.locator('[data-sheet="1"] .pdf-page');
    const hash = () => sheet.getAttribute('data-render-hash');
    await goSlide(page, 1);
    const plain = await hash();
    await writeFile(entry, text.replace('fontSize:24,width:440', "fontSize:24,width:440,textTransform:'uppercase'"));
    let styled = plain;
    try {
      // The reader draws the new render first: presenting before would read the old one.
      await expect.poll(hash, { timeout: 90_000 }).not.toBe(plain);
      styled = await hash();
      await button().click();
      await expect(page.locator('.present .sr-only p').filter({ hasText: 'A local place to make work' })).toHaveCount(1, { timeout: 90_000 });
      await page.keyboard.press('Escape');
      await expect(dialog()).toBeHidden();
    } finally { await writeFile(entry, text); }
    await expect.poll(hash, { timeout: 90_000 }).not.toBe(styled);
  });

  test('unsaved text edits are said before starting, and the saved slides are shown', async () => {
    await page.waitForSelector('button[data-text-target]', { state: 'attached', timeout: 90_000 });
    await goSlide(page, 1);
    const saved = await page.locator('[data-sheet="1"] .pdf-page').getAttribute('data-render-hash');
    await page.locator('[data-sheet="1"] button[data-text-target][aria-label^="Paragraph: A local place"]').click();
    await page.getByRole('button', { name: 'Edit selected text' }).click();
    const field = page.getByLabel('Text correction');
    await field.fill((await field.inputValue()).replace('A local place', 'A tiny local place'));
    await expect(page.getByRole('button', { name: /^Save all/ })).toBeEnabled();
    await clickMenu(app, 'page:present');
    const question = page.getByRole('dialog', { name: 'Present the saved slides?' });
    await expect(question).toContainText('unsaved text changes are not in them');
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog()).toHaveCount(0);
    await button().click();
    await question.getByRole('button', { name: 'Present saved slides' }).click();
    await expect.poll(async () => (await shown(page))?.hash).toBe(saved);
    await expect.poll(() => filled(page)).toBe(true);
    await page.keyboard.press('Control+z'); // nothing typed here reaches the reader
    await page.keyboard.press('Escape');
    await expect(dialog()).toBeHidden();
    await expect(page.getByRole('button', { name: /^Save all/ })).toBeEnabled();
    await page.getByRole('button', { name: 'Discard' }).click();
  });

  test('without the desktop app, F5 presents instead of reloading', async () => {
    const opened = app.waitForEvent('window');
    await app.evaluate(async ({ BrowserWindow }) => {
      const session = BrowserWindow.getAllWindows()[0].webContents.session;
      await new BrowserWindow({ width: 1200, height: 800, webPreferences: { session, sandbox: true, contextIsolation: true } }).loadURL('app://opendoc/#document/welcome-presentation');
    });
    const browser = await opened;
    await browser.waitForSelector('[data-sheet="1"] [data-pdf-text]', { state: 'attached', timeout: 120_000 });
    await browser.evaluate(() => { window.__same = true; });
    await browser.keyboard.press('F5');
    await at(browser, 1);
    expect(await browser.evaluate(() => window.__same)).toBe(true);
    await browser.keyboard.press('Escape');
    await expect(browser.locator('.present')).toHaveCount(0);
    await browser.close();
  });
});

test('a presentation that was never drawn says why it cannot be presented', async () => {
  const workspace = await newWorkspace('present-broken');
  await writeFile(join(workspace, 'documents/welcome-presentation/index.tsx'), 'export default function (');
  const app = await launchApp({ profile: await newProfile('present-broken-profile', { defaultWorkspace: workspace }) });
  try {
    await stubNative(app);
    const page = await app.firstWindow();
    await libraryReady(page);
    await page.evaluate(() => { location.hash = 'document/welcome-presentation'; });
    await expect(page.locator('.render-banner.error')).toBeVisible({ timeout: 120_000 });
    const button = page.getByRole('button', { name: 'Present', exact: true });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute('aria-description', 'This presentation has an error. Present it once that is fixed.');
    expect(await menuItem(app, 'page:present')).toBe(false);
  } finally { await app.close().catch(() => {}); }
});

for (const factor of [1.5, 2]) {
  test(`at a scale factor of ${factor} the slide has a pixel for each of the screen's`, async () => {
    const workspace = await newWorkspace('present-scale');
    const app = await launchApp({ profile: await newProfile('present-scale-profile', { defaultWorkspace: workspace }), args: [`--force-device-scale-factor=${factor}`] });
    try {
      await stubNative(app);
      const page = await app.firstWindow();
      await libraryReady(page);
      await openDeck(page);
      await page.getByRole('button', { name: 'Present', exact: true }).click();
      await expect.poll(async () => (await shown(page))).toMatchObject({ slide: 1, sharp: true, centered: true });
      expect(await page.evaluate(() => devicePixelRatio)).toBe(factor);
    } finally { await app.close().catch(() => {}); }
  });
}

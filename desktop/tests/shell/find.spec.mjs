// Find in a document: the bar, the highlights on the drawn pages, the keyboard, links from a search, a change while it is
// open, and the browser edition, which has no menu to press its keys.
import { expect, test } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, newProfile, newWorkspace, stubNative } from './support/app.mjs';
import { libraryReady, waitFor } from './support/helpers.mjs';

const filler = 'Ordinary words fill this page so that the reader has somewhere to scroll to and from. '.repeat(14);
const source = (extra = '') => `import { Document, Pages, PageBreak, Heading, Paragraph, Callout } from 'opendoc';
export const meta = { title: 'Find proof', description: 'Fixture', kind: 'report', theme: 'neutral' };
export default function Proof() {
  return <Document title="Find proof"><Pages title="Running header">
    <Heading id="title" level={1}>The lantern report</Heading>
    <Paragraph id="near">A lantern stands near the second lantern, within one view.</Paragraph>
    <Paragraph id="fill-1">${filler}</Paragraph>
    <PageBreak />
    <Paragraph id="fill-2">${filler}</Paragraph>
    <PageBreak />
    <Callout id="aside" title="Aside"><Paragraph id="far">Far below, the zanzibar lantern waits.</Paragraph></Callout>
    <Paragraph id="justified" style={{ textAlign: 'justify' }}>Justified lines stretch their spaces so that extraordinarily long internationalization arrangements still meet both margins, and the phrase comfortable accommodation arrangements crosses them.</Paragraph>
    <Paragraph id="arabic" style={{ direction: 'rtl', textAlign: 'right' }}>تحتوي المكتبة على كتب كثيرة، وتفتح المكتبة أبوابها كل صباح.</Paragraph>
    <Paragraph id="mixed">The word مكتبة means library.</Paragraph>
    ${extra}
  </Pages></Document>;
}
`;

const scrollTop = page => page.locator('.reader-scroll').evaluate(element => element.scrollTop);
/** Every highlight is inside its page, and inside the reader's view when it is the current one. */
const marks = page => page.evaluate(() => {
  const view = document.querySelector('.reader-scroll').getBoundingClientRect();
  return [...document.querySelectorAll('.find-mark')].map(mark => {
    const box = mark.getBoundingClientRect();
    const sheet = [...document.querySelectorAll('[data-sheet]')].find(item => {
      const at = item.querySelector('.pdf-page').getBoundingClientRect();
      return box.top >= at.top - 2 && box.bottom <= at.bottom + 2;
    });
    const words = [...(sheet?.querySelectorAll('[data-pdf-text]') ?? [])].filter(span => {
      const at = span.getBoundingClientRect();
      return box.left + box.width / 2 >= at.left && box.left + box.width / 2 <= at.right && box.top + box.height / 2 >= at.top && box.top + box.height / 2 <= at.bottom;
    }).map(span => span.textContent);
    return { page: Number(sheet?.dataset.sheet ?? 0), current: mark.classList.contains('current'), exact: mark.dataset.exact === 'true',
      width: box.width, under: words.join(' '), visible: box.top >= view.top && box.bottom <= view.bottom };
  });
});
const clickMenu = (app, id) => app.evaluate(({ Menu }, name) => { Menu.getApplicationMenu().getMenuItemById(name).click(); }, id);
const menuEnabled = (app, id) => app.evaluate(({ Menu }, name) => Menu.getApplicationMenu().getMenuItemById(name).enabled, id);

test.describe.serial('find in a document', () => {
  let app; let page; let workspace; let entry;
  const bar = () => page.getByRole('search', { name: 'Find in this document' });
  const field = () => page.getByRole('textbox', { name: 'Find in document' });
  const count = () => page.locator('.find-count');
  const search = async text => { await field().fill(text); };

  test.beforeAll(async () => {
    workspace = await newWorkspace('find');
    await mkdir(join(workspace, 'documents/find-proof'), { recursive: true });
    entry = join(workspace, 'documents/find-proof/index.tsx');
    await writeFile(entry, source());
    app = await launchApp({ profile: await newProfile('find-profile', { defaultWorkspace: workspace }) });
    await stubNative(app);
    page = await app.firstWindow();
    await libraryReady(page);
  });

  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('Edit > Find is offered in a document only, and opens the bar with the field focused', async () => {
    expect(await menuEnabled(app, 'page:find')).toBe(false);
    await page.getByText('Find proof', { exact: true }).first().click();
    await page.waitForSelector('[data-sheet="1"] [data-pdf-text]', { state: 'attached' });
    await waitFor(() => menuEnabled(app, 'page:find'), { what: 'the reader to offer Find' });
    expect(await menuEnabled(app, 'page:find-next')).toBe(false);
    await clickMenu(app, 'page:find');
    await expect(field()).toBeFocused();
    await expect(count()).toHaveText('');
  });

  test('typing counts the whole document, highlights the words and says where it is', async () => {
    await search('LANTERN');
    await expect(count()).toHaveText('1 of 4');
    await expect.poll(async () => (await marks(page)).filter(mark => mark.page === 1).length).toBe(3);
    const first = (await marks(page)).find(mark => mark.current);
    expect(first).toMatchObject({ page: 1, exact: true, visible: true });
    expect(first.under).toContain('lantern');
    await expect(page.getByRole('status').filter({ hasText: '1 of 4, page 1' })).toHaveCount(1);
  });

  test('Enter and Shift+Enter move, and the reader scrolls only when the match is out of view', async () => {
    const top = await scrollTop(page);
    await page.keyboard.press('Enter');
    await expect(count()).toHaveText('2 of 4');
    expect(await scrollTop(page)).toBe(top);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(count()).toHaveText('4 of 4');
    await expect.poll(async () => (await marks(page)).find(mark => mark.current)).toMatchObject({ page: 3, exact: true, visible: true });
    await page.keyboard.press('Enter');
    await expect(count()).toHaveText('1 of 4');
    await expect.poll(() => scrollTop(page)).toBeLessThan(400);
    await page.keyboard.press('Shift+Enter');
    await expect(count()).toHaveText('4 of 4');
    await bar().getByRole('button', { name: 'Previous match' }).click();
    await expect(count()).toHaveText('3 of 4');
    await bar().getByRole('button', { name: 'Next match' }).click();
    await expect(count()).toHaveText('4 of 4');
    await clickMenu(app, 'page:find-next');
    await expect(count()).toHaveText('1 of 4');
    await clickMenu(app, 'page:find-previous');
    await expect(count()).toHaveText('4 of 4');
  });

  test('a phrase across justified lines and Arabic typed another way are found, each highlight on its own words', async () => {
    await search('comfortable accommodation arrangements');
    await expect(count()).toHaveText('1 of 1');
    await expect.poll(async () => (await marks(page)).filter(mark => mark.current && mark.visible).length).toBeGreaterThan(0);
    // ه for ة, and no hamza: the same words as written.
    await search('المكتبه');
    await expect(count()).toHaveText('1 of 2');
    await expect.poll(async () => (await marks(page)).filter(mark => mark.page === 3).length).toBeGreaterThan(0);
    await search('مكتبه');
    await expect(count()).toHaveText('1 of 3');
    await expect(field()).toHaveAttribute('dir', 'auto');
    await expect(field()).toHaveAttribute('lang', 'ar');
  });

  test('a line with an Arabic word among English ones marks the word, not the line', async () => {
    await search('means library');
    await expect(count()).toHaveText('1 of 1');
    await expect.poll(async () => (await marks(page)).filter(mark => mark.current)).not.toHaveLength(0);
    const found = await marks(page);
    expect(found.every(mark => mark.exact)).toBe(true);
    // Both words together are well short of the whole line.
    const width = await page.locator('[data-sheet="3"] .pdf-page').evaluate(element => element.getBoundingClientRect().width);
    expect(found.reduce((sum, mark) => sum + mark.width, 0)).toBeLessThan(width / 4);
  });

  test('two matches on a line that can only be marked whole paint it once, and the current one shows', async () => {
    await writeFile(entry, source('<Paragraph id="vowelled" style={{ direction: \'rtl\', textAlign: \'right\' }}>هذه فقرة عربية تتحدث عن المستشفى الجامعي. قَرَارُ اللَّجْنَةِ الطِّبِّيَّةِ بشأن الإحالة، وزيارةُ المُستشفى يوم الأحد. ثم عاد إلى المستشفى مرة أخرى.</Paragraph>'));
    await search('مستشفي');
    await expect(count()).toContainText('of 3', { timeout: 60_000 });
    const boxes = () => page.locator('.find-mark').evaluateAll(found => found.map(mark => ({ current: mark.classList.contains('current'),
      at: [mark.style.left, mark.style.top, mark.style.width, mark.style.height].map(value => Math.round(parseFloat(value))).join() })));
    for (const at of ['1 of 3', '2 of 3']) {
      await expect(count()).toHaveText(at);
      await expect.poll(async () => (await boxes()).filter(mark => mark.current).length, { message: at }).toBe(1);
      const found = await boxes();
      expect(new Set(found.map(mark => mark.at)).size, at).toBe(found.length);
      // Fewer boxes than matches: two of them share a line.
      expect(found.length, at).toBeLessThan(3);
      await page.screenshot({ path: join(process.env.SHOTS ?? test.info().outputDir, `find-vowelled-${at[0]}.png`) });
      await field().press('Enter');
    }
    await writeFile(entry, source());
    await search('lantern');
    await expect(count()).toContainText('of 4', { timeout: 60_000 });
  });

  test('no matches is said plainly, and nothing is highlighted', async () => {
    await search('quetzalcoatl');
    await expect(count()).toHaveText('No matches');
    await expect(bar().getByRole('button', { name: 'Next match' })).toBeDisabled();
    await expect(page.locator('.find-mark')).toHaveCount(0);
  });

  test('Escape closes and puts the focus back; the last search and a selected phrase fill the next one', async () => {
    await search('zanzibar');
    await page.keyboard.press('Escape');
    await expect(bar()).toBeHidden();
    await expect(page.locator('.find-mark')).toHaveCount(0);
    await page.getByRole('button', { name: 'Comments', exact: true }).focus();
    await clickMenu(app, 'page:find');
    await expect(field()).toBeFocused();
    await expect(field()).toHaveValue('zanzibar');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Comments', exact: true })).toBeFocused();
  });

  test('a link opens the bar at the first match on its page, and leaves the address plain', async () => {
    await page.evaluate(() => { location.hash = 'library'; });
    await page.evaluate(() => { location.hash = 'document/find-proof?find=lantern&page=3'; });
    await expect(field()).toHaveValue('lantern');
    await expect(count()).toHaveText('4 of 4');
    await expect.poll(async () => (await marks(page)).find(mark => mark.current)).toMatchObject({ page: 3, visible: true });
    expect(new URL(page.url()).hash).toBe('#document/find-proof');
    await page.evaluate(() => { location.hash = 'document/find-proof?find=Aside'; });
    await expect(count()).toHaveText('1 of 1');
    expect(new URL(page.url()).hash).toBe('#document/find-proof');
  });

  test('a link whose words are not in the text still opens at its page', async () => {
    await page.evaluate(() => { location.hash = 'library'; });
    await page.evaluate(() => { location.hash = 'document/find-proof?find=quetzalcoatl&page=3'; });
    await expect(count()).toHaveText('No matches');
    await expect(page.getByRole('textbox', { name: 'Page number' })).toHaveValue('3');
  });

  test('the count follows a change to the document while the bar is open', async () => {
    await search('lantern');
    await expect(count()).toContainText('of 4');
    await writeFile(entry, source('<Paragraph id="added">One more lantern arrives.</Paragraph>'));
    await expect(count()).toContainText('of 5', { timeout: 60_000 });
    await writeFile(entry, await readFile(entry, 'utf8').then(text => text.replaceAll('lantern', 'beacon')));
    await expect(count()).toHaveText('No matches', { timeout: 60_000 });
    await writeFile(entry, source());
    await expect(count()).toContainText('of 4', { timeout: 60_000 });
  });

  test('the window at its smallest keeps the whole bar in it', async () => {
    await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(640, 480); window.setSize(640, 480); });
    await expect.poll(async () => {
      const box = await bar().boundingBox();
      const width = await page.evaluate(() => innerWidth);
      return box && box.x >= 0 && box.x + box.width <= width;
    }).toBe(true);
    // Beside the open side panel the pages are narrower than the bar likes to be.
    const comments = page.getByRole('button', { name: /^Comments/ }).first();
    await comments.click();
    await expect.poll(async () => {
      const box = await bar().boundingBox();
      const pages = await page.locator('.reader-scroll').boundingBox();
      return box && box.x >= pages.x && box.x + box.width <= pages.x + pages.width;
    }).toBe(true);
    await comments.click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1400, 900));
  });

  test('without the desktop app the page takes the keys itself', async () => {
    const opened = app.waitForEvent('window');
    await app.evaluate(async ({ BrowserWindow }) => {
      const session = BrowserWindow.getAllWindows()[0].webContents.session;
      const window = new BrowserWindow({ width: 1200, height: 800, webPreferences: { session, sandbox: true, contextIsolation: true } });
      await window.loadURL('app://opendoc/#document/find-proof');
    });
    const browser = await opened;
    await browser.waitForSelector('[data-sheet="1"] [data-pdf-text]', { state: 'attached' });
    expect(await browser.evaluate(() => typeof window.opendocDesktop)).toBe('undefined');
    await browser.locator('.reader-scroll').focus();
    await browser.keyboard.press('Control+f');
    const input = browser.getByRole('textbox', { name: 'Find in document' });
    await expect(input).toBeFocused();
    await input.fill('lantern');
    await expect(browser.locator('.find-count')).toHaveText('1 of 4');
    await browser.keyboard.press('Control+g');
    await expect(browser.locator('.find-count')).toHaveText('2 of 4');
    await browser.keyboard.press('Control+Shift+g');
    await expect(browser.locator('.find-count')).toHaveText('1 of 4');
    // An Arabic layout sends another letter for the same key.
    await browser.keyboard.press('Escape');
    await browser.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ب', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true })));
    await expect(input).toBeFocused();
    await browser.close();
  });
});

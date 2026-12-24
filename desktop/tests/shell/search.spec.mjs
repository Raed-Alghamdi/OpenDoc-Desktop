// Search inside all documents: the library's search field also lists the documents whose words match, and Edit > Search
// All Documents… goes to it from anywhere.
import { expect, test } from '@playwright/test';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, newProfile, newWorkspace, stubNative } from './support/app.mjs';
import { writeDocument } from './support/documents.mjs';
import { isWorkspaceUrl, libraryReady, readJson, slow, waitFor } from './support/helpers.mjs';

const clickMenu = (app, menu, label) => app.evaluate(({ Menu }, [menu, name]) => {
  Menu.getApplicationMenu().items.find(item => item.label === menu).submenu.items.find(item => item.label === name).click();
}, [menu, label]);
const workspacePage = app => app.windows().find(page => isWorkspaceUrl(page.url()));

test.describe.serial('search inside documents', () => {
  let app; let page; let workspace;
  const field = () => page.getByRole('textbox', { name: /^Search/ });
  const inside = () => page.getByRole('region', { name: 'Inside documents' });
  const results = () => inside().getByRole('link');

  test.beforeAll(async () => {
    workspace = await newWorkspace('search');
    const file = join(workspace, 'projects.json');
    const manifest = await readJson(file);
    manifest.projects.push({ id: 'committee', name: 'Committee', defaultTheme: null });
    await writeFile(file, JSON.stringify(manifest));
    await writeDocument(workspace, 'field-notes', { title: 'Field notes', paragraphs: ['The pelican roster was agreed.', 'A second pelican count follows.'] });
    await writeDocument(workspace, 'minutes', { title: 'محضر الاجتماع', paragraphs: ['ناقشت اللَّجنة قائمة pelican الجديدة.'], project: 'committee', arabic: true });
    await mkdir(join(workspace, 'documents', 'broken'));
    await writeFile(join(workspace, 'documents', 'broken', 'index.tsx'), 'export default =');
    const profile = await newProfile('search-profile', { defaultWorkspace: workspace });
    app = await launchApp({ profile });
    await stubNative(app, {});
    await waitFor(() => workspacePage(app), { timeout: 120_000, what: 'the workspace page' });
    page = workspacePage(app);
    await libraryReady(page);
    await expect(page.getByRole('link', { name: 'Field notes Document' })).toBeVisible(slow);
  });

  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('Edit > Search All Documents… goes to Documents and selects what the field holds', async () => {
    await field().fill('old words');
    await clickMenu(app, 'View', 'Templates');
    await expect(page.getByRole('heading', { level: 1, name: 'Templates' })).toBeVisible();
    await clickMenu(app, 'View', 'Documents');
    await expect(page.getByRole('heading', { level: 1, name: 'Documents' })).toBeVisible();
    await page.getByRole('link', { name: 'Themes', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Themes' })).toBeVisible();
    await clickMenu(app, 'Edit', 'Search All Documents…');
    await expect(page.getByRole('textbox', { name: 'Search documents' })).toBeFocused();
    await field().fill('old words');
    await expect(field()).toHaveValue('old words');
    await field().blur();
    await clickMenu(app, 'Edit', 'Search All Documents…');
    await expect(field()).toBeFocused();
    expect(await field().evaluate(input => input.value.slice(input.selectionStart, input.selectionEnd))).toBe('old words');
  });

  test('words inside documents are listed with their line, their page and how many there are', async () => {
    await field().fill('p');
    await expect(inside()).toBeHidden();
    await field().fill('pelican');
    await expect(results()).toHaveCount(2, slow);
    const notes = results().filter({ hasText: 'Field notes' });
    await expect(notes).toContainText('2 matches');
    await expect(notes).toContainText('Page 1');
    await expect(notes).toContainText('Getting started');
    await expect(notes).toContainText('The pelican roster was agreed.');
    await expect(notes.locator('mark')).toHaveText(['pelican']);
    await expect(inside().getByRole('status')).toHaveText('Found in 2 documents');
    await expect(page.locator('.documents-content .library-count')).toHaveText('0 documents matching by name, project, or tag');
    await expect(inside()).toContainText('1 document could not be searched.');
    // No name matches, so the library does not also say there is nothing.
    await expect(page.getByText('No matching documents')).toBeHidden();
  });

  test('Arabic is found however it is typed, and the line keeps its own direction', async () => {
    await field().fill('اللجنه');
    await expect(results()).toHaveCount(1, slow);
    await expect(results().locator('mark')).toHaveText(['اللَّجنة']);
    await expect(results().locator('.inside-line')).toHaveCSS('direction', 'rtl');
    await field().fill('zebra crossing');
    await expect(inside().getByRole('status')).toHaveText('No document contains “zebra crossing”.', slow);
    await expect(page.getByText('No matching documents')).toBeVisible();
    await expect(page.locator('.documents-content .empty-state')).toContainText('Try other words.');
    // The answer from inside the documents is on screen in the smallest window too.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(640, 480));
    await expect(inside().getByRole('status')).toBeInViewport({ ratio: 1 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 800));
  });

  test('a presentation is found from the Documents page and is said to be one', async () => {
    await field().fill('OpenDoc');
    await expect(results().filter({ hasText: 'Presentation' }).first()).toContainText('Slide', slow);
  });

  test('choosing a result opens the reader with the words and the page in its address, and Back keeps the search', async () => {
    await field().fill('pelican');
    await expect(results()).toHaveCount(2, slow);
    // The words and the page travel in the link; the reader takes them from there and may tidy its address afterwards.
    await expect(results().filter({ hasText: 'Field notes' })).toHaveAttribute('href', '#document/field-notes?find=pelican&page=1');
    await results().filter({ hasText: 'Field notes' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Field notes' })).toBeVisible(slow);
    expect(new URL(page.url()).hash).toMatch(/^#document\/field-notes(\?|$)/);
    await page.getByRole('button', { name: 'Back to Documents' }).click();
    await expect(field()).toHaveValue('pelican');
    await expect(results()).toHaveCount(2, slow);
  });

  test('a slow search says so, a late answer is dropped, and a failure is told', async () => {
    // The app's pages use their own protocol, which the browser's request routing does not see: stand in for fetch instead.
    await page.evaluate(() => {
      const real = window.fetch.bind(window);
      const held = new Promise(resolve => { window.releaseSearch = resolve; });
      window.fetch = async (input, init) => {
        const url = String(input);
        // Held, and answered without the signal, so the late answer really arrives.
        if (url.includes('/api/search?q=roster')) { await held; return real(input, { ...init, signal: undefined }); }
        if (url.includes('/api/search?q=agreed')) return new Response('{"error":"The disk is busy."}', { status: 500 });
        return real(input, init);
      };
    });
    await field().fill('roster');
    await expect(inside().getByRole('status')).toHaveText('Searching…');
    await field().fill('count follows');
    await expect(results().locator('mark')).toHaveText(['count follows'], slow);
    await page.evaluate(() => window.releaseSearch());
    await page.waitForTimeout(500);
    await expect(results().locator('mark')).toHaveText(['count follows']);
    await field().fill('agreed');
    await expect(inside().getByRole('status')).toHaveText('Couldn’t search inside documents. The disk is busy.', slow);
    await expect(results()).toHaveCount(0);
    await field().fill('x'.repeat(201));
    await expect(inside().getByRole('status')).toHaveText('Use 200 characters or fewer to search inside documents.');
  });

  test('a project searches its own documents, and a filter narrows the results', async () => {
    await page.getByRole('link', { name: 'Committee', exact: true }).click();
    await page.getByRole('textbox', { name: 'Search this project' }).fill('pelican');
    await expect(results()).toHaveCount(1, slow);
    await expect(results()).toContainText('محضر الاجتماع');
    await expect(inside()).not.toContainText('could not be searched');
    await page.evaluate(() => { location.hash = '#library?q=pelican&language=arabic'; });
    await expect(results()).toHaveCount(1, slow);
  });

  test('the status is there before there is anything to say, so the first answer is announced', async () => {
    await page.evaluate(() => { location.hash = '#library'; });
    // The request never answers, so the page is in the moment before there is anything to say.
    await page.evaluate(() => {
      const real = window.fetch;
      window.restoreFetch = () => { window.fetch = real; };
      window.fetch = (input, init) => String(input).includes('/api/search?q=held') ? new Promise(() => {}) : real.call(window, input, init);
    });
    await field().fill('held');
    // A live region that appears together with its words is often not read out.
    await expect(page.locator('.inside-search [role="status"]')).not.toHaveCSS('display', 'none');
    expect(await page.locator('.inside-search [role="status"]').evaluate(element => element.closest('[hidden]'))).toBeNull();
    await expect(inside()).toBeHidden();
    await page.evaluate(() => window.restoreFetch());
    await field().fill('');
  });

  test('a filter is applied before the fifty are taken, and a moved document is named under its new project', async () => {
    await page.evaluate(() => { location.hash = '#library'; });
    await field().fill('pelican');
    await expect(results()).toHaveCount(2, slow);
    const file = join(workspace, 'projects.json');
    const manifest = await readJson(file);
    manifest.assignments['field-notes'] = 'committee';
    // Swapped in whole, as the app writes it: the watcher may read a file rewritten in place while it is still empty.
    await writeFile(`${file}.tmp`, JSON.stringify(manifest));
    await rename(`${file}.tmp`, file);
    await expect(results().filter({ hasText: 'Field notes' })).toContainText('Committee', slow);
    const asked = [];
    await page.exposeFunction('asked', url => asked.push(url));
    await page.evaluate(() => {
      const real = window.fetch.bind(window);
      window.fetch = (input, init) => { if (String(input).includes('/api/search')) void window.asked(String(input)); return real(input, init); };
    });
    await page.evaluate(() => { location.hash = '#library?q=pelican&language=arabic'; });
    await expect(results()).toHaveCount(1, slow);
    await waitFor(() => asked.some(url => new URL(url, 'http://localhost').searchParams.get('only') === 'minutes'), { what: 'a search of the filtered documents only' });
    await page.evaluate(() => { location.hash = '#library?q=roster&language=arabic'; });
    await expect(inside().getByRole('status')).toHaveText('No document matching the filters contains “roster”.', slow);
  });
});

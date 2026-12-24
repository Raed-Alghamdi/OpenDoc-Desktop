// Trash: deleted documents are listed and restored from the window, into another project or under a free ID when they
// cannot go back as they were.
import { expect, test } from '@playwright/test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, newProfile, newWorkspace, stubNative } from './support/app.mjs';
import { writeDocument } from './support/documents.mjs';
import { isWorkspaceUrl, libraryReady, readJson, slow, waitFor } from './support/helpers.mjs';

const clickView = (app, label) => app.evaluate(({ Menu }, name) => {
  Menu.getApplicationMenu().items.find(item => item.label === 'View').submenu.items.find(item => item.label === name).click();
}, label);
const workspacePage = app => app.windows().find(page => isWorkspaceUrl(page.url()));
const projects = workspace => readJson(join(workspace, 'projects.json'));
const arabic = 'محضر اجتماع اللجنة';

async function deleteFromLibrary(page, name) {
  await page.getByRole('button', { name: `Options for ${name} (document)` }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete document?' });
  await expect(dialog).toContainText('will move to Trash, where you can restore it.');
  await dialog.getByRole('button', { name: 'Delete document' }).click();
  await expect(dialog).toBeHidden();
}

test.describe.serial('Trash', () => {
  let app; let page; let workspace;
  const trash = () => page.locator('.trash-content');
  const row = name => trash().getByRole('listitem').filter({ hasText: name });

  test.beforeAll(async () => {
    workspace = await newWorkspace('trash');
    const manifest = await projects(workspace);
    manifest.projects.push({ id: 'committee', name: 'Committee', defaultTheme: null });
    await writeFile(join(workspace, 'projects.json'), JSON.stringify(manifest));
    await writeDocument(workspace, 'field-notes', { title: 'Field notes', paragraphs: ['Notes from the visit.'] });
    await writeDocument(workspace, 'minutes', { title: arabic, paragraphs: ['ناقشت اللجنة المعايير.'], project: 'committee', arabic: true });
    const profile = await newProfile('trash-profile', { defaultWorkspace: workspace });
    app = await launchApp({ profile });
    await stubNative(app, {});
    await waitFor(() => workspacePage(app), { timeout: 120_000, what: 'the workspace page' });
    page = workspacePage(app);
    await libraryReady(page);
    await expect(page.getByRole('link', { name: 'Field notes Document' })).toBeVisible(slow);
  });

  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('View > Trash opens the page, which says what an empty Trash is for', async () => {
    await clickView(app, 'Trash');
    await expect(trash().getByRole('heading', { level: 1, name: 'Trash' })).toBeVisible();
    await expect(trash()).toContainText('Documents and presentations you delete stay here until you restore them.');
    expect(new URL(page.url()).hash).toBe('#trash');
    await expect(page).toHaveTitle('Trash · OpenDoc');
    await expect(page.getByRole('link', { name: 'Trash', exact: true })).toHaveAttribute('aria-current', 'page');
  });

  test('a deleted document is listed, and Restore puts it back and offers to open it', async () => {
    await clickView(app, 'Documents');
    // Whose button the keyboard should be on afterwards: the next card's, or the one before for the last.
    const menus = await page.locator('[data-document-menu]').evaluateAll(nodes => nodes.map(node => node.dataset.documentMenu));
    const at = menus.indexOf('field-notes');
    await deleteFromLibrary(page, 'Field notes');
    await expect(page.locator(`[data-document-menu="${menus[at + 1] ?? menus[at - 1]}"]`)).toBeFocused();
    // A reader that was on it, or a link to it, says where it may be.
    await page.evaluate(() => { location.hash = 'document/field-notes'; });
    await expect(page.getByRole('heading', { name: 'Document not found' })).toBeVisible();
    await page.getByRole('button', { name: 'Open Trash' }).click();
    await expect(trash().getByRole('heading', { level: 1, name: 'Trash' })).toBeVisible();
    await clickView(app, 'Documents');
    await page.getByRole('link', { name: 'Trash', exact: true }).click();
    await expect(row('Field notes')).toContainText('Document');
    await expect(row('Field notes')).toContainText('Getting started');
    await expect(row('Field notes')).toContainText('Deleted');
    await expect(trash().getByRole('status')).toHaveText('1 deleted item');
    const restore = row('Field notes').getByRole('button', { name: /^Restore .*Field notes.* \(document\)$/ });
    await restore.focus();
    await page.keyboard.press('Enter');
    await expect(row('Field notes')).toBeHidden();
    await expect(trash().getByRole('heading', { level: 1 })).toBeFocused();
    await expect(page.getByText(/Field notes.? restored/)).toBeVisible();
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Field notes' })).toBeVisible(slow);
    expect((await projects(workspace)).assignments['field-notes']).toBe('getting-started');
    await clickView(app, 'Documents');
    await expect(page.getByRole('link', { name: 'Field notes Document' })).toBeVisible();
  });

  test('a document whose project was deleted is restored into the one chosen, or none', async () => {
    await deleteFromLibrary(page, arabic);
    const manifest = await projects(workspace);
    await writeFile(join(workspace, 'projects.json'), JSON.stringify({ ...manifest, projects: manifest.projects.filter(project => project.id !== 'committee') }));
    await clickView(app, 'Trash');
    await expect(row(arabic)).toContainText('Committee(deleted)', slow);
    const restore = row(arabic).getByRole('button', { name: /^Restore .* \(document\)…$/ });
    await restore.click();
    const dialog = page.getByRole('dialog', { name: 'Choose where to restore it' });
    await expect(dialog).toContainText('The project it was in no longer exists.');
    await expect(dialog.getByRole('combobox', { name: 'Project' })).toContainText('No project');
    await expect(dialog.getByRole('combobox', { name: 'Project' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(restore).toBeFocused();
    await restore.click();
    await dialog.getByRole('combobox', { name: 'Project' }).click();
    await page.getByRole('option', { name: 'Getting started' }).click();
    await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(row(arabic)).toBeHidden();
    expect((await projects(workspace)).assignments.minutes).toBe('getting-started');
  });

  test('a document whose ID another one took is restored beside it, also when that happens after the list was read', async () => {
    await clickView(app, 'Documents');
    await deleteFromLibrary(page, 'Field notes');
    await clickView(app, 'Trash');
    const restore = row('Field notes').getByRole('button', { name: /^Restore / });
    await expect(restore).toHaveText('Restore');
    // The folder appears without an index.tsx, so no change in the library tells the page to read Trash again.
    await mkdir(join(workspace, 'documents', 'field-notes'));
    await restore.click();
    const dialog = page.getByRole('dialog', { name: 'Restore as a second copy?' });
    await expect(dialog).toContainText('field-notes-2');
    await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(row('Field notes')).toBeHidden();
    expect((await projects(workspace)).assignments['field-notes-2']).toBe('getting-started');
    await expect(readFile(join(workspace, 'documents', 'field-notes-2', 'index.tsx'), 'utf8')).resolves.toContain('Field notes');
    await rm(join(workspace, 'documents', 'field-notes'), { recursive: true });
  });

  test('a refused restore says which item, and a long project name keeps the line in one piece', async () => {
    const long = 'National coordination programme for every region, its committees and all of their follow-up work';
    const id = '22222222-2222-4222-8222-222222222222';
    const manifest = await projects(workspace);
    await writeFile(join(workspace, 'projects.json'), JSON.stringify({ ...manifest, projects: [...manifest.projects, { id: 'long', name: long, defaultTheme: null }] }));
    await mkdir(join(workspace, '.opendoc', 'trash', id, 'document'), { recursive: true });
    await writeFile(join(workspace, '.opendoc', 'trash', id, 'document', 'index.tsx'), 'export default null;\n');
    await writeFile(join(workspace, '.opendoc', 'trash', id, 'receipt.json'), JSON.stringify({ id: 'weekly', title: 'Weekly update', projectId: 'long', format: 'document', deletedAt: '2026-01-02T10:00:00.000Z' }));
    await clickView(app, 'Documents');
    await clickView(app, 'Trash');
    await expect(row('Weekly update')).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(640, 480));
    const tops = await row('Weekly update').locator('.card-meta > span').evaluateAll(spans => spans.map(span => Math.round(span.getBoundingClientRect().top + span.getBoundingClientRect().height / 2)));
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(6);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 800));
    await page.evaluate(() => {
      const real = window.fetch.bind(window);
      window.fetch = (input, init) => { if (!String(input).endsWith('/restore')) return real(input, init); window.fetch = real; return Promise.resolve(new Response('{"error":"The disk is busy."}', { status: 500 })); };
    });
    await row('Weekly update').getByRole('button', { name: /^Restore / }).click();
    await expect(page.locator('.ui-notification-title[data-type="error"]')).toHaveText(/Couldn’t restore .?Weekly update.?\. The disk is busy\./);
    await rm(join(workspace, '.opendoc', 'trash', id), { recursive: true });
  });

  test('a damaged entry is listed with its problem, and the list still works', async () => {
    const id = '00000000-0000-4000-8000-000000000000';
    await mkdir(join(workspace, '.opendoc', 'trash', id), { recursive: true });
    await writeFile(join(workspace, '.opendoc', 'trash', id, 'receipt.json'), 'not json');
    await clickView(app, 'Documents');
    await clickView(app, 'Trash');
    await expect(row('Unreadable item')).toContainText('can’t be read');
    await expect(row('Unreadable item').getByRole('button')).toHaveCount(0);
  });

  test('a read-only workspace shows Trash without Restore', async () => {
    await app.close();
    const readOnly = await newWorkspace('trash-read-only');
    await writeDocument(readOnly, 'field-notes', { title: 'Field notes', paragraphs: ['Notes.'] });
    const removed = '11111111-1111-4111-8111-111111111111';
    const kept = join(readOnly, '.opendoc', 'trash', removed);
    await mkdir(join(kept, 'document'), { recursive: true });
    await writeFile(join(kept, 'document', 'index.tsx'), 'export default null;\n');
    await writeFile(join(kept, 'receipt.json'), JSON.stringify({ id: 'older', title: 'Older work', projectId: 'getting-started', format: 'document', deletedAt: '2026-01-02T10:00:00.000Z' }));
    const file = join(readOnly, 'package.json');
    await writeFile(file, (await readFile(file, 'utf8')).replace(/(@ryanyahya\/opendoc@)[0-9.]+/, '$10.6.9'));
    const profile = await newProfile('trash-read-only-profile', { defaultWorkspace: readOnly });
    app = await launchApp({ profile });
    await stubNative(app, {});
    await waitFor(() => workspacePage(app), { timeout: 120_000, what: 'the workspace page' });
    page = workspacePage(app);
    await libraryReady(page);
    await clickView(app, 'Trash');
    await expect(row('Older work')).toBeVisible();
    await expect(page.getByText('newer than the').first()).toBeVisible();
    await expect(trash().getByRole('button')).toHaveCount(0);
  });
});

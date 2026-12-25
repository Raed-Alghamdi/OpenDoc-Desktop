// "Fill it in yourself": a template's page and the create dialog make a document without an agent, and the reader opens it
// ready for its text to be replaced. The browser edition and a read-only workspace are tried too.
import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { cp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, newProfile, newWorkspace, stubNative } from './support/app.mjs';
import { libraryReady, readJson, serverRecord, slow, waitFor } from './support/helpers.mjs';
import { runtimeDir } from './support/paths.mjs';

test.describe.serial('start from a template by hand', () => {
  let app; let page; let workspace;
  const dialog = () => page.getByRole('dialog', { name: 'Fill it in yourself' });
  const line = () => page.locator('.fill-in-line');
  const editor = () => page.getByRole('textbox', { name: 'Text correction' });
  const selected = () => editor().evaluate(field => field.value.slice(field.selectionStart, field.selectionEnd));
  const goHash = hash => page.evaluate(value => { location.hash = value; }, hash);
  const openTemplate = async id => { await goHash(`templates/${id}`); await expect(page.getByRole('button', { name: 'Use with your agent' })).toBeVisible(slow); };
  const rendered = () => page.waitForSelector('[data-sheet="1"] [data-text-target]', { state: 'attached', timeout: 180_000 });
  const source = (id, file = 'index.tsx') => readFile(join(workspace, 'documents', id, file), 'utf8');

  test.beforeAll(async () => {
    workspace = await newWorkspace('by-hand');
    // A template of the user's own with a data file, whose values are no samples any more.
    const own = join(workspace, 'templates', 'own-invoice');
    await cp(join(workspace, 'templates', 'invoice'), own, { recursive: true });
    for (const [file, from, to] of [['data.json', '"synthetic": true', '"synthetic": false'], ['template.json', '"name": "Invoice"', '"name": "Own invoice"']]) {
      const text = await readFile(join(own, file), 'utf8');
      expect(text).toContain(from);
      await writeFile(join(own, file), text.replace(from, to));
    }
    app = await launchApp({ profile: await newProfile('by-hand-profile', { defaultWorkspace: workspace }) });
    await stubNative(app);
    page = await app.firstWindow();
    await libraryReady(page);
  });

  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('a template says which ways there are: by hand, with a data file, or with the agent only', async () => {
    await openTemplate('executive-brief');
    await expect(page.getByRole('button', { name: 'Fill it in yourself…', exact: true })).toBeEnabled();
    await expect(page.getByText('not add or remove rows')).toHaveCount(0);
    await openTemplate('own-invoice');
    await expect(page.getByRole('button', { name: 'Fill it in yourself…', exact: true })).toBeVisible();
    await expect(page.getByText('not add or remove rows')).toBeVisible();
    // Prices and totals are calculated from the data, so they are not text a click can replace: the page says so first.
    await expect(page.getByText('Amounts, totals and other calculated text stay as they are')).toBeVisible();
    // The PDF of these four calls itself an example, with amounts and dates that no click can change.
    for (const [id, name] of [['invoice', 'Invoice'], ['quotation', 'Quotation'], ['business-proposal', 'Business proposal'], ['monthly-report', 'Monthly report']]) {
      await openTemplate(id);
      await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Fill it in yourself…', exact: true })).toHaveCount(0);
      await expect(page.getByText('sample values that only your agent can replace, so it cannot be filled in by hand')).toBeVisible();
      await expect(page.getByText('not add or remove rows')).toHaveCount(0);
    }
    await openTemplate('image-story');
    await expect(page.getByRole('button', { name: 'Fill it in yourself…', exact: true })).toHaveCount(0);
    await expect(page.getByText('needs pictures placed by your agent')).toBeVisible();
  });

  test('a name, a project and a theme make the document, and one click on its text edits it', async () => {
    await openTemplate('executive-brief');
    await page.getByRole('button', { name: 'Fill it in yourself…', exact: true }).click();
    await expect(dialog().getByRole('textbox', { name: 'Name', exact: true })).toBeFocused();
    await expect(dialog().getByRole('button', { name: 'Create and fill in' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Fill it in yourself…', exact: true })).toBeFocused();

    await page.keyboard.press('Enter');
    await dialog().getByRole('textbox', { name: 'Name', exact: true }).fill('Board update');
    await dialog().getByRole('button', { name: 'Create and fill in' }).click();
    await rendered();
    await expect(page).toHaveURL(/#document\/board-update$/);
    // The keyboard lands on the pages, not nowhere.
    await expect(page.locator('.reader-scroll')).toBeFocused();
    await expect(line()).toContainText('Click any text to replace it, and save now and then. To add or remove parts, ask your agent.');

    await page.getByRole('button', { name: /Board update/ }).and(page.locator('[data-text-target]')).click();
    await expect(editor()).toBeFocused();
    expect(await selected()).toBe('Board update');
    await page.keyboard.type('Board update for May');
    await page.getByRole('button', { name: /Save all/ }).click();
    await expect.poll(() => source('board-update'), slow).toContain('Board update for May');
  });

  test('a name in use says so; Arabic names each get an ID and are told about direction', async () => {
    await openTemplate('executive-brief');
    await page.getByRole('button', { name: 'Fill it in yourself…', exact: true }).click();
    await dialog().getByRole('textbox', { name: 'Name', exact: true }).fill('Board update');
    await dialog().getByRole('button', { name: 'Create and fill in' }).click();
    await expect(dialog().getByRole('alert')).toContainText('already have a document with that name');
    await expect(dialog().getByRole('textbox', { name: 'Name', exact: true })).toHaveAttribute('aria-invalid', 'true');
    for (const [name, id] of [['التقرير السنوي', 'document'], ['الخطة الفصلية', 'document-2']]) {
      if (!(await dialog().isVisible())) { await openTemplate('executive-brief'); await page.getByRole('button', { name: 'Fill it in yourself…', exact: true }).click(); }
      await dialog().getByRole('textbox', { name: 'Name', exact: true }).fill(name);
      await expect(dialog().getByText('The layout stays left to right.')).toBeVisible();
      await expect(dialog().getByRole('textbox', { name: 'Name', exact: true })).toHaveAttribute('lang', 'ar');
      await dialog().getByRole('button', { name: 'Create and fill in' }).click();
      await expect(page).toHaveURL(new RegExp(`#document/${id}$`), slow);
      await rendered();
      expect(await source(id)).toContain(name);
    }
  });

  test('a fixed word stays: a click selects only the words after it', async () => {
    await openTemplate('scientific-paper');
    await page.getByRole('button', { name: 'Fill it in yourself…', exact: true }).click();
    await dialog().getByRole('textbox', { name: 'Name', exact: true }).fill('Harbour wall');
    await dialog().getByRole('button', { name: 'Create and fill in' }).click();
    await rendered();
    await page.getByRole('button', { name: /Abstract\. Replace this placeholder/ }).and(page.locator('[data-text-target]')).click();
    await expect(editor()).toBeFocused();
    expect(await selected()).toBe('Replace this placeholder with a summary of your manuscript.');
    await page.keyboard.type('One year of measurements.');
    await expect(editor()).toHaveValue('Abstract. One year of measurements.');
    await page.getByRole('button', { name: /Save all/ }).click();
    await expect.poll(() => source('harbour-wall'), slow).toContain('abstract="One year of measurements."');
  });

  test('a template of the user’s own with a data file: what is typed goes into that file', async () => {
    await openTemplate('own-invoice');
    await page.getByRole('button', { name: 'Fill it in yourself…', exact: true }).click();
    await dialog().getByRole('textbox', { name: 'Name', exact: true }).fill('May invoice');
    await dialog().getByRole('button', { name: 'Create and fill in' }).click();
    await rendered();
    await page.getByRole('button', { name: /SAMPLE-Q-001/ }).and(page.locator('[data-text-target]')).click();
    await expect(editor()).toBeFocused();
    // Two values share this line, so nothing is preselected for the user to type over.
    expect(await selected()).toBe('');
    // Typed over as a whole, it says which parts there are.
    await editor().fill('INV-7');
    await expect(page.getByRole('alert')).toContainText('Change one part of this line at a time: “SAMPLE-INV-001” or “SAMPLE-Q-001”. The other words need an agent.');
    await page.getByRole('button', { name: 'Use latest text' }).click();
    await expect(editor()).toHaveValue(/SAMPLE-INV-001.*SAMPLE-Q-001/);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await editor().press('Escape');
    await page.getByRole('button', { name: /Studio address placeholder/ }).and(page.locator('[data-text-target]')).click();
    await expect(editor()).toBeFocused();
    await page.keyboard.type('12 Harbour Road');
    await page.getByRole('button', { name: /Save all/ }).click();
    await expect.poll(() => source('may-invoice', 'data.json'), slow).toContain('12 Harbour Road');
  });

  test('the line goes for good once dismissed, and a document not filled in by hand only selects', async () => {
    await line().getByRole('button', { name: 'Dismiss this tip' }).click();
    await expect(line()).toHaveCount(0);
    await openTemplate('literary-text');
    await page.getByRole('button', { name: 'Fill it in yourself…', exact: true }).click();
    await dialog().getByRole('textbox', { name: 'Name', exact: true }).fill('A short story');
    await dialog().getByRole('button', { name: 'Create and fill in' }).click();
    await rendered();
    await expect(line()).toHaveCount(0);
    // Still filling in: the click edits, with no line.
    await page.getByRole('button', { name: /A short story/ }).and(page.locator('[data-text-target]')).click();
    await expect(editor()).toBeFocused();
    await goHash('library');
    await page.getByText('Welcome to OpenDoc', { exact: true }).first().click();
    await rendered();
    await page.locator('[data-sheet="1"] [data-text-target]').first().click();
    await expect(page.getByRole('group', { name: 'Selection actions' })).toBeVisible();
    await expect(editor()).toHaveCount(0);
  });

  test('the create dialog offers it quietly, with what was already chosen', async () => {
    await openTemplate('executive-brief');
    await page.getByRole('button', { name: 'Use with your agent' }).click();
    const create = page.getByRole('dialog', { name: 'Create with your agent' });
    const choose = async name => { await create.getByRole('combobox', { name: 'Template' }).click(); await page.getByRole('option', { name }).click(); };
    const byHand = create.getByRole('button', { name: 'Or fill it in yourself…' });
    await expect(byHand).toBeVisible();
    // Not for a template whose dates and amounts are samples.
    await choose(/^Quotation/);
    await expect(byHand).toHaveCount(0);
    await choose(/^Executive brief/);
    await byHand.click();
    await expect(create).toHaveCount(0);
    await expect(dialog()).toContainText('Executive brief');
    // The dialog that closed must not take the keyboard back a moment later.
    await page.waitForTimeout(600);
    await expect(dialog().getByRole('textbox', { name: 'Name', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Use with your agent' })).toBeFocused();
  });

  test('with no project, one is named here and made with the document', async () => {
    await writeFile(join(workspace, 'projects.json'), JSON.stringify({ version: 1, projects: [], assignments: {} }));
    // Written behind the app's back, so wait for the service to see it, then load the window again.
    await expect.poll(() => page.evaluate(async () => (await (await fetch('/api/projects')).json()).projects.length), slow).toBe(0);
    await page.reload();
    await openTemplate('executive-brief');
    await page.getByRole('button', { name: 'Fill it in yourself…', exact: true }).click();
    const projectName = dialog().getByRole('textbox', { name: 'Project name' });
    await expect(projectName).toBeVisible(slow);
    await dialog().getByRole('textbox', { name: 'Name', exact: true }).fill('First page');
    await expect(dialog().getByRole('button', { name: 'Create and fill in' })).toBeDisabled();
    await projectName.fill('Studio work');
    await dialog().getByRole('button', { name: 'Create and fill in' }).click();
    await rendered();
    const manifest = await readJson(join(workspace, 'projects.json'));
    expect(manifest.projects.map(project => project.name)).toEqual(['Studio work']);
    expect(manifest.assignments['first-page']).toBe(manifest.projects[0].id);
  });

  test('the browser edition has it too', async () => {
    const other = await newWorkspace('by-hand-browser');
    const service = spawn(process.execPath, [join(runtimeDir, 'node_modules', 'opendoc', 'bin', 'opendoc.mjs'), 'start', '--no-open'], { cwd: other, stdio: 'ignore', detached: true });
    try {
      let origin;
      await waitFor(async () => { try { origin = (await serverRecord(other)).origin; return (await fetch(`${origin}/api/session`)).ok; } catch { return false; } }, { timeout: 120_000, what: 'the browser service' });
      // A window with no preload script is what a browser gives the page: no bridge to the app.
      const opened = app.waitForEvent('window');
      await app.evaluate(({ BrowserWindow }, url) => { void new BrowserWindow({ width: 1100, height: 800 }).loadURL(url); }, origin);
      const browser = await opened;
      await libraryReady(browser);
      await browser.evaluate(() => { location.hash = 'templates/editorial-essay'; });
      await browser.getByRole('button', { name: 'Fill it in yourself…', exact: true }).click();
      await browser.getByRole('textbox', { name: 'Name', exact: true }).fill('In the browser');
      await browser.getByRole('button', { name: 'Create and fill in' }).click();
      await browser.waitForSelector('[data-sheet="1"] [data-text-target]', { state: 'attached', timeout: 180_000 });
      await expect(browser.locator('.fill-in-line')).toBeVisible();
      await browser.getByRole('button', { name: /In the browser/ }).and(browser.locator('[data-text-target]')).press('Enter');
      await expect(browser.getByRole('textbox', { name: 'Text correction' })).toBeFocused();
      await browser.close();
    } finally { try { process.kill(-service.pid, 'SIGKILL'); } catch { /* already gone */ } }
  });
});

test('a read-only workspace does not offer it', async () => {
  const workspace = await newWorkspace('by-hand-read-only');
  const file = join(workspace, 'package.json');
  await writeFile(file, (await readFile(file, 'utf8')).replace(/("opendoc":\s*"[^"]*?)(\d+\.\d+\.)(\d+)/, (_all, head, series, patch) => `${head}${series}${Number(patch) + 8}`));
  const app = await launchApp({ profile: await newProfile('by-hand-read-only-profile', { defaultWorkspace: workspace }) });
  try {
    await stubNative(app, {});
    const page = await app.firstWindow();
    await expect(page.locator('.read-only-banner')).toBeVisible(slow);
    await page.evaluate(() => { location.hash = 'templates/executive-brief'; });
    // The page is whole, and offers neither way of starting a document.
    await expect(page.getByRole('heading', { name: 'The page structure' })).toBeVisible(slow);
    await expect(page.getByRole('button', { name: 'Use with your agent' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /ill it in yourself/ })).toHaveCount(0);
  } finally { await app.close().catch(() => {}); }

});

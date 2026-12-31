// What was typed and not saved or sent survives an end of the app that asks nothing, as a log out, a crash and a power cut are, and the
// comment and the brief that nobody is asked about survive a quit as well; "Leave" still loses the text edits.
import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { cp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { launchApp, newHome, newProfile, newWorkspace, setNative, stubNative } from './support/app.mjs';
import { writeDocument } from './support/documents.mjs';
import { libraryReady, slow, waitFor, waitForExit } from './support/helpers.mjs';
import { unpackedDir } from './support/paths.mjs';
import { waitForNoElectron } from './support/processes.mjs';

const home = newHome('drafts-home');
const kept = async app => {
  const folder = join(app.dataFolder, 'drafts');
  const files = await readdir(folder).catch(() => []);
  return Promise.all(files.filter(name => name.endsWith('.json')).map(name => readFile(join(folder, name), 'utf8')));
};
const openDocument = async page => {
  await libraryReady(page);
  await page.getByText('Welcome to OpenDoc').first().click();
  await page.waitForSelector('canvas', { state: 'attached' });
};

test.describe.serial('unsaved edits across a lost session', () => {
  let app; let page; let profile; let workspace;
  const start = async () => {
    app = await launchApp({ profile, env: { HOME: home } });
    await stubNative(app, { messageChoice: 'Stay' });
    page = await app.firstWindow();
    await openDocument(page);
  };

  test.beforeAll(async () => {
    workspace = await newWorkspace('drafts');
    profile = await newProfile('drafts-profile', { defaultWorkspace: workspace });
    await start();
  });

  test.afterAll(async () => {
    // A draft that is left would be asked about, and nobody would answer.
    if (app) await setNative(app, { messageChoice: 'Leave' }).catch(() => {});
    await app?.close().catch(() => {});
  });

  test('a draft is on disk as it is typed, and is back after the app was killed', async () => {
    await page.locator('button[data-text-target][aria-label^="Paragraph: A local place"]').first().click({ timeout: slow.timeout });
    await page.getByRole('button', { name: 'Edit selected text' }).click();
    const field = page.getByLabel('Text correction');
    await field.fill((await field.inputValue()).replace('A local place', 'A tiny local place'));
    await waitFor(async () => (await kept(app)).some(text => text.includes('A tiny local place')), { what: 'the draft on disk' });

    const child = app.process();
    child.kill('SIGKILL');
    await waitForExit(child, 30_000);
    await waitForNoElectron(30_000);
    await start();
    await expect(page.getByText('1 unsaved change').first()).toBeVisible(slow);
  });

  test('Leave removes it, and it stays gone', async () => {
    const child = app.process();
    await setNative(app, { messageChoice: 'Leave' });
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
    expect(await waitForExit(child, 30_000)).toBe(true);
    expect(await kept(app)).toEqual([]);
    await start();
    await expect(page.getByText('1 unsaved change')).toHaveCount(0);
  });

  const remark = async () => {
    await page.locator('button[data-text-target][aria-label^="Paragraph: Bring your idea"]').first().click(slow);
    await page.getByRole('button', { name: 'Comment on selection' }).click();
    return page.getByRole('textbox', { name: 'Comment' });
  };
  const closeRemark = () => page.getByRole('button', { name: 'Close comment composer' }).click();
  const brief = page => page.locator('#create-brief');
  const newDocument = async () => {
    await app.evaluate(({ Menu }) => { Menu.getApplicationMenu().items.find(item => item.label === 'File').submenu.items.find(item => item.label === 'New Document…').click(); });
    await expect(brief(page)).toBeVisible();
  };
  const closeBrief = async () => { await page.keyboard.press('Escape'); await expect(brief(page)).toHaveCount(0); };
  const typeBoth = async (comment, request) => {
    await (await remark()).fill(comment);
    await closeRemark();
    await newDocument();
    await brief(page).fill(request);
    await closeBrief();
  };
  const bothAre = async (comment, request) => {
    await expect(await remark()).toHaveValue(comment);
    await closeRemark();
    await newDocument();
    await expect(brief(page)).toHaveValue(request);
    await closeBrief();
  };
  const quit = async () => {
    const child = app.process();
    await app.evaluate(({ app: electron }) => { setImmediate(() => electron.quit()); });
    expect(await waitForExit(child, 30_000)).toBe(true);
    await waitForNoElectron(30_000);
  };

  test('a comment and a brief that were closed and not sent are back after a quit, which asks nothing, and after the app was killed', async () => {
    await typeBoth('Say who it is for.', 'ملخص من صفحتين لمجلس الإدارة');
    await quit();
    await start();
    await bothAre('Say who it is for.', 'ملخص من صفحتين لمجلس الإدارة');

    await typeBoth('Say who it is for, first.', 'Two pages for the board');
    await waitFor(async () => (await kept(app)).some(text => text.includes('it is for, first.') && text.includes('Two pages for the board')), { what: 'both on disk' });
    const child = app.process();
    child.kill('SIGKILL');
    await waitForExit(child, 30_000);
    await waitForNoElectron(30_000);
    await start();
    await bothAre('Say who it is for, first.', 'Two pages for the board');
  });

  test('the last words before a quit are kept too, though the copy is still being written', async () => {
    // One copy is on its way, and holds up everything after it for a moment.
    await app.evaluate(() => {
      const fs = process.getBuiltinModule('node:fs/promises'), { syncBuiltinESMExports } = process.getBuiltinModule('node:module');
      const real = fs.rename;
      fs.rename = async (from, to) => { if (String(to).includes('/drafts/')) await new Promise(accept => setTimeout(accept, 1500)); return real(from, to); };
      syncBuiltinESMExports();
    });
    await typeBoth('Said a moment before.', 'A moment before');
    await quit();
    await start();
    await bothAre('Said a moment before.', 'A moment before');
  });

  test('a page that no longer says what it holds keeps a quit waiting for seconds, not for ever, and what is on disk stays', async () => {
    await app.evaluate(({ BrowserWindow }) => {
      const page = BrowserWindow.getAllWindows()[0].webContents;
      const real = page.executeJavaScript.bind(page);
      page.executeJavaScript = (script, ...rest) => (script.includes('opendoc:saved-draft:') ? new Promise(() => {}) : real(script, ...rest));
    });
    await quit();
    await start();
    await bothAre('Said a moment before.', 'A moment before');
  });

  test('Leave loses the text edits it names, and neither the comment nor the brief', async () => {
    await page.locator('button[data-text-target][aria-label^="Paragraph: A local place"]').first().click(slow);
    await page.getByRole('button', { name: 'Edit selected text' }).click();
    await page.getByLabel('Text correction').fill('Other words');
    await page.keyboard.press('Control+Enter');
    await expect(page.getByText('1 unsaved change').first()).toBeVisible(slow);
    await setNative(app, { messageChoice: 'Leave' });
    await quit();
    expect((await kept(app)).join()).not.toContain('Other words');
    await start();
    await expect(page.getByText('1 unsaved change')).toHaveCount(0);
    await bothAre('Said a moment before.', 'A moment before');
  });

  test('what was sent, copied or emptied is not kept', async () => {
    await (await remark()).fill('');
    await closeRemark();
    await newDocument();
    await page.getByRole('dialog').getByRole('button', { name: /Copy prompt/ }).click();
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Copied' })).toBeVisible();
    await waitFor(async () => !(await kept(app)).length, { what: 'the copy on disk to go' });
    // What is typed after the copy is a brief again.
    await brief(page).fill('A moment before, and a chart');
    await closeBrief();
    await newDocument();
    await expect(brief(page)).toHaveValue('A moment before, and a chart');
    await page.getByRole('dialog').getByRole('button', { name: /Copy prompt/ }).click();
    await closeBrief();
    await newDocument();
    await expect(brief(page)).toHaveValue('');
    await closeBrief();
    await page.evaluate(() => { localStorage.removeItem('opendoc:pending-handoffs'); }); // the copied request waits for no document of the tests below
    await quit();
    expect(await kept(app)).toEqual([]);
    await start();
    await bothAre('', '');
  });

  const same = 'يلتزم الطرفان بأحكام هذا العقد';
  const write = (title, ...more) => writeDocument(workspace, 'document', { title, paragraphs: [same, ...more], arabic: true });
  /** As an agent does it, with the command the app ships. Two of them have the same paragraphs. */
  const create = title => promisify(execFile)(join(unpackedDir, 'resources', 'cli', 'opendoc'), ['create', 'document', '--project', 'getting-started', '--starter', 'article', '--title', title], { cwd: workspace, env: { PATH: '/usr/bin:/bin', HOME: home } });
  const library = () => page.evaluate(() => { location.hash = 'library'; });
  const paragraph = (index = 0) => page.locator('button[data-text-target][aria-label^="Paragraph:"]').nth(index);
  const open = async title => {
    await library();
    await page.getByRole('link', { name: new RegExp(title) }).first().click(slow);
    await expect(paragraph()).toBeVisible(slow);
  };
  const edit = async text => {
    await paragraph().click();
    await page.getByRole('button', { name: 'Edit selected text' }).click();
    await page.getByLabel('Text correction').fill(text);
    await expect(page.getByText('1 unsaved change').first()).toBeVisible(slow);
  };
  const comment = async index => {
    await paragraph(index).click();
    await page.locator('button').filter({ hasText: /^Comment$/ }).click();
    return page.getByRole('textbox', { name: 'Comment' });
  };
  /** An edit that is not saved and a comment that is not posted. */
  const type = async (title, words, remark) => {
    await open(title);
    await edit(words);
    await page.keyboard.press('Escape');
    await (await comment()).fill(remark);
    await page.getByRole('button', { name: 'Close comment composer' }).click();
  };
  const bothIn = async (title, remark) => {
    await open(title);
    await expect(page.getByText('1 unsaved change').first()).toBeVisible(slow);
    await expect(await comment()).toHaveValue(remark);
    await page.getByRole('button', { name: 'Close comment composer' }).click();
    await library();
  };
  const nothingIn = async title => {
    await open(title);
    await expect(await comment()).toHaveValue('');
    await expect(page.getByText('1 unsaved change')).toHaveCount(0);
    await page.getByRole('button', { name: 'Close comment composer' }).click();
  };
  const remove = async title => {
    await library();
    await page.getByRole('button', { name: `Options for ${title} (document)` }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete document?' });
    await dialog.getByRole('button', { name: 'Delete document' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('link', { name: new RegExp(title) })).toHaveCount(0);
  };
  /** As an agent may do it, past the Trash. */
  const removeByHand = async () => {
    await library();
    await rm(join(workspace, 'documents', 'document'), { recursive: true, force: true });
    await expect(page.locator('[data-document-menu="document"]')).toHaveCount(0, slow);
  };
  /** The same document in a new folder, as git, a sync program and a copy make it. */
  const makeFolderAgain = async () => {
    const made = () => page.evaluate(async () => (await (await fetch('/api/documents')).json()).find(item => item.id === 'document')?.made);
    const folder = join(workspace, 'documents', 'document'), before = await made();
    // The service may be drawing the page, which puts a file into the folder for a moment (watch.ts leaves the same names out).
    await cp(folder, join(workspace, 'again'), { recursive: true, filter: source => !/\.forme-render-|\.tmp$/.test(source) });
    await rm(folder, { recursive: true, maxRetries: 5 });
    await rename(join(workspace, 'again'), folder);
    return waitFor(async () => { const now = await made(); return now && now !== before && now; }, { what: 'the new folder' });
  };

  test('a new document with the ID of a deleted one starts with none of its edits or comments, and they come back with it', async () => {
    await write('العقد الأول');
    await type('العقد الأول', 'words of the first contract', 'a remark on the first contract');

    await remove('العقد الأول');
    await write('العقد الثاني');
    await nothingIn('العقد الثاني');

    await remove('العقد الثاني');
    // Back from Trash under its own ID.
    await page.evaluate(() => { location.hash = 'trash'; });
    await page.locator('.trash-content').getByRole('listitem').filter({ hasText: 'العقد الأول' }).getByRole('button', { name: /^Restore .* \(document\)$/ }).click();
    await expect(page.locator('.trash-content').getByRole('listitem').filter({ hasText: 'العقد الأول' })).toHaveCount(0);
    const all = () => bothIn('العقد الأول', 'a remark on the first contract');
    await all();

    // Nothing that was typed is lost from sight when its folder is made again.
    await makeFolderAgain();
    await all();
    await page.reload();
    await libraryReady(page);
    await all();

    // It goes to Trash with its new folder, on disk too, and not to the next document either.
    const made = await makeFolderAgain();
    await waitFor(async () => (await kept(app)).some(text => text.includes(`document%40${made}`)), { what: 'the draft on disk under its new key' });
    await remove('العقد الأول');
    await write('العقد الثالث');
    await nothingIn('العقد الثالث');
  });

  test('typing goes on while the document’s folder is made again', async () => {
    await write('العقد الرابع');
    await open('العقد الرابع');
    await edit('one two');
    await makeFolderAgain();
    // The page has the document from the new folder.
    await expect(page.getByRole('button', { name: 'Refresh draft' })).toBeVisible(slow);
    await page.keyboard.type(' three');
    await expect(page.getByLabel('Text correction')).toHaveValue('one two three');
  });

  test('a save whose answer names the new folder before the list does is not offered again, and no typed comment is left behind', async () => {
    await remove('العقد الرابع');
    await write('العقد الخامس', 'الفقرة الثانية');
    await open('العقد الخامس');
    await (await comment(1)).fill('about the second paragraph');
    await page.getByRole('button', { name: 'Close comment composer' }).click();
    await edit('saved words');
    await page.keyboard.press('Escape');
    const remark = await comment();
    await remark.fill('a remark');
    await page.evaluate(() => {
      const real = window.fetch, held = {};
      const release = name => new Promise(accept => { held[name] = accept; });
      const answer = release('answer'), list = release('list');
      globalThis.__release = name => held[name]();
      window.fetch = async (input, init) => {
        const { pathname, search } = new URL(input, location.href);
        if (pathname === '/api/documents/document/edits') {
          const saved = await real(input, init);
          await answer; // What the service answers when it has looked at the folder in between.
          return new Response(await (await real('/api/documents/document')).text(), saved);
        }
        if (search || pathname === '/api/documents/document') await list;
        return real(input, init);
      };
    });
    await page.getByRole('button', { name: 'Save all' }).click();
    await waitFor(async () => (await readFile(join(workspace, 'documents', 'document', 'index.tsx'), 'utf8')).includes('saved words'), { what: 'the saved words' });
    await makeFolderAgain();
    await page.evaluate(() => globalThis.__release('answer'));
    await expect(page.getByText('1 unsaved change')).toHaveCount(0, slow);
    await expect(remark).toHaveValue('a remark');
    await remark.pressSequentially(' and more');
    await page.evaluate(() => globalThis.__release('list'));
    await expect(remark).toHaveValue('a remark and more');
    await open('العقد الخامس');
    await expect(page.locator('button[data-text-target][aria-label^="Paragraph: saved words"]')).toBeVisible(slow);
    await expect(page.getByText('1 unsaved change')).toHaveCount(0);
    await expect(await comment(1)).toHaveValue('about the second paragraph');
    await expect(await comment()).toHaveValue('a remark and more');
  });

  test('a document that was removed by hand leaves nothing to the next one that is created', async () => {
    await removeByHand();
    await create('العقد السادس');
    await type('العقد السادس', 'words of the sixth contract', 'a remark on the sixth contract');
    await removeByHand();
    await create('العقد السابع');
    // Nor its pages, while the next one is being opened.
    await page.evaluate(() => {
      const real = window.fetch, asked = new Promise(accept => { globalThis.__answer = accept; });
      window.fetch = async (input, init) => {
        if (new URL(input, location.href).pathname === '/api/documents/document') await asked;
        return real(input, init);
      };
    });
    await page.getByRole('link', { name: /العقد السابع/ }).first().click(slow);
    await expect(page.getByRole('heading', { name: 'العقد السابع', level: 1 })).toBeVisible(slow);
    await page.waitForTimeout(1000);
    await expect(paragraph()).toHaveCount(0);
    await page.evaluate(() => globalThis.__answer());
    await nothingIn('العقد السابع');
    // Nor later, when git or a copy makes its folder again. The reader looks for earlier words each time it is opened.
    await library();
    await makeFolderAgain();
    await nothingIn('العقد السابع');
    await library();
    await nothingIn('العقد السابع');
  });

  test('a document that is restored as a second copy has what was typed for it, and the one with its ID does not', async () => {
    await removeByHand();
    await create('العقد الثامن');
    await type('العقد الثامن', 'words of the eighth contract', 'a remark on the eighth contract');
    await remove('العقد الثامن');
    await create('العقد التاسع');
    await nothingIn('العقد التاسع');
    await page.evaluate(() => { location.hash = 'trash'; });
    const row = page.locator('.trash-content').getByRole('listitem').filter({ hasText: 'العقد الثامن' });
    await row.getByRole('button', { name: /^Restore / }).click();
    await page.getByRole('dialog', { name: 'Restore as a second copy?' }).getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(row).toHaveCount(0, slow);
    await bothIn('العقد الثامن', 'a remark on the eighth contract');
    await nothingIn('العقد التاسع');
    // Nor is it given away later, when it is no longer in Trash.
    await library();
    await page.reload();
    await libraryReady(page);
    await nothingIn('العقد التاسع');
    await bothIn('العقد الثامن', 'a remark on the eighth contract');
    // And it can be saved there, though the files lie in another folder and an agent has changed another paragraph since.
    const file = id => join(workspace, 'documents', id, 'index.tsx'), text = id => readFile(file(id), 'utf8');
    await writeFile(file('document-2'), (await text('document-2')).replace('Add the evidence', 'Bring the evidence'));
    await waitFor(() => page.evaluate(async () => {
      const { status, artifact } = await (await fetch('/api/documents/document-2')).json();
      return status === 'ready' && JSON.stringify(artifact.blocks).includes('Bring the evidence');
    }), { what: 'the copy, rendered again' });
    await open('العقد الثامن');
    await page.getByRole('button', { name: 'Refresh draft' }).click(slow);
    const save = page.getByRole('button', { name: 'Save all' });
    await expect(save).toBeEnabled(slow);
    await save.click();
    await waitFor(async () => (await text('document-2')).includes('words of the eighth contract'), { what: 'the words saved in the copy' });
    expect(await text('document')).not.toContain('words of the eighth contract');
    await expect(page.getByText('1 unsaved change')).toHaveCount(0, slow);
  });
});

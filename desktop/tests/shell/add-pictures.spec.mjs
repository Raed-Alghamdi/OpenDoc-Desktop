// "Add pictures…" and dropped files: from the Media page and the reader into one document's library, and on to the agent.
// The drops are real ones (the browser's own drag events with files on disk), so that nothing can leave the app unnoticed.
// Screenshots go to $OPENDOC_PICTURE_SHOTS when it is set. The agents are shell-script stand-ins.
import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeAgent, fakeOpendoc, fakeTerminal, received } from './support/agent-standins.mjs';
import { launchApp, newProfile, newWorkspace, stubNative } from './support/app.mjs';
import { libraryReady, readJson, serverRecord, slow, waitFor } from './support/helpers.mjs';
import { integrationsWorld } from './support/integrations.mjs';
import { runtimeDir } from './support/paths.mjs';

const shots = process.env.OPENDOC_PICTURE_SHOTS;
const resize = (app, width, height) => app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
async function shoot(app, page, name) {
  if (!shots) return;
  for (const [size, width, height] of [['wide', 1280, 860], ['small', 640, 480]]) {
    await resize(app, width, height);
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(350);
      await page.screenshot({ path: join(shots, `${name}-${size}-${scheme}.png`) });
    }
  }
  await resize(app, 1280, 860);
  await page.emulateMedia({ colorScheme: 'light' });
}

/** Nothing in the page came, went or was replaced for a moment. */
const still = page => page.evaluate(() => new Promise(accept => {
  const end = () => { observer.disconnect(); clearTimeout(timer); clearTimeout(limit); accept(); };
  const observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(end, 300); });
  let timer = setTimeout(end, 300);
  const limit = setTimeout(end, 10_000);
  observer.observe(document.body, { childList: true, subtree: true });
}));

/**
 * A drag from outside the window: `paths` are files or folders on disk. A drop goes to the element the last move was over, and
 * is lost when the page replaces that one in between (a list of pictures that comes in): the page has to be still.
 */
async function drag(page, paths, target, { drop = true } = {}) {
  await still(page);
  const box = await page.locator(target).first().boundingBox();
  const session = await page.context().newCDPSession(page);
  const data = { items: [], files: paths, dragOperationsMask: 1 };
  for (const type of drop ? ['dragEnter', 'dragOver', 'drop'] : ['dragEnter', 'dragOver']) {
    await session.send('Input.dispatchDragEvent', { type, x: box.x + box.width / 2, y: box.y + box.height / 2, data });
  }
  await session.detach();
}

test.describe.serial('add pictures by hand', () => {
  let app; let page; let world; let workspace; let folder; const files = {};
  const dialog = () => page.getByRole('dialog', { name: /Add pictures|added/ });
  const rows = () => dialog().locator('.add-pictures-rows > li');
  const goHash = hash => page.evaluate(value => { location.hash = value; }, hash);
  const listed = async (root, document) => (await readdir(join(root, 'documents', document, 'media')).catch(() => [])).sort();
  const seeded = {};
  /** The media folders added since the workspace was made: the welcome document arrives with some. */
  const media = async (document = 'welcome') => (await listed(workspace, document)).filter(name => !seeded[document].includes(name));
  const meta = (id, document = 'welcome') => readJson(join(workspace, 'documents', document, 'media', id, 'meta.json'));
  const describe = async texts => { for (const [index, text] of texts.entries()) await dialog().getByRole('textbox', { name: 'Short description' }).nth(index).fill(text); };
  const choose = async option => { await dialog().getByRole('combobox', { name: 'Document' }).click(); await page.getByRole('option', { name: option }).click(); };
  const openReader = async () => { await goHash('document/welcome'); await page.waitForSelector('[data-sheet="1"]', { state: 'attached', timeout: 180_000 }); };

  test.beforeAll(async () => {
    world = await integrationsWorld({ commands: [] });
    await fakeAgent(world, 'claude');
    await fakeTerminal(world);
    await fakeOpendoc(world.bin);
    workspace = await newWorkspace('pictures');
    for (const document of ['welcome', 'welcome-presentation']) seeded[document] = await listed(workspace, document);
    app = await launchApp({ profile: await newProfile('pictures-profile', { defaultWorkspace: workspace }), env: world.appEnvironment });
    await stubNative(app, {});
    page = await app.firstWindow();
    await libraryReady(page);
    await resize(app, 1280, 860);
    folder = await mkdtemp(join(tmpdir(), 'pictures-'));
    const png = await page.screenshot();
    const jpeg = await page.screenshot({ type: 'jpeg' });
    for (const [key, name, bytes] of [['harbour', 'harbour_at-dawn.png', png], ['office', 'our-office.jpg', jpeg], ['heic', 'IMG_0042.HEIC', png], ['broken', 'broken.png', Buffer.from('not a picture')], ['notes', 'notes.txt', Buffer.from('text')], ['arabic', 'صورة المبنى الرئيسي للمركز.png', png], ['pack', 'kit.opendoc.zip', Buffer.from('PK')]]) {
      files[key] = join(folder, name);
      await writeFile(files[key], bytes);
    }
    files.folder = join(folder, 'holiday');
    await mkdir(files.folder);
    await writeFile(join(files.folder, 'inside.png'), png);
  });

  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('the Media page adds several at once: a title from each name, refusals by name, one that fails does not stop the rest', async () => {
    await goHash('assets/media');
    const open = page.getByRole('button', { name: 'Add pictures…' });
    await open.click();
    await expect(dialog()).toBeVisible();
    await expect(dialog().getByText('Or drop them here.')).toBeVisible();
    await expect(dialog().getByRole('button', { name: 'Choose files…' })).toBeFocused();
    await expect(dialog().getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
    await shoot(app, page, 'empty');
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();

    await page.keyboard.press('Enter');
    await dialog().getByLabel('Picture files').setInputFiles([files.harbour, files.heic, files.broken, files.notes]);
    await expect(rows()).toHaveCount(4);
    // With several documents, choosing one is the next step, and the keyboard is on it.
    await expect(dialog().getByRole('combobox', { name: 'Document' })).toBeFocused();
    await expect(dialog().getByRole('textbox', { name: 'Title' }).first()).toHaveValue('Harbour at dawn');
    await expect(dialog().getByText('HEIC pictures cannot be used yet. Save it as JPEG first.')).toBeVisible();
    await expect(dialog().getByText('Only PNG and JPEG pictures can be added.')).toBeVisible();
    await describe(['Boats in the harbour']);
    // With more than one document the library asks which.
    await dialog().getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog().getByText('Choose the document these pictures belong to.')).toBeVisible();
    await expect(dialog().getByRole('combobox', { name: 'Document' })).toBeFocused();
    await choose(/· Document/);
    await dialog().getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog().getByText('Give each picture a title and a short description.')).toBeVisible();
    await expect(dialog().getByRole('textbox', { name: 'Short description' }).nth(1)).toBeFocused();
    await dialog().getByRole('textbox', { name: 'Short description' }).nth(1).fill('This one is damaged');
    await dialog().getByRole('textbox', { name: /Alternative text/ }).first().fill('Two boats at sunrise');
    await shoot(app, page, 'rows');
    await dialog().getByRole('button', { name: 'Add', exact: true }).click();
    await expect(rows().filter({ hasText: 'harbour_at-dawn.png' })).toContainText('Added', slow);
    await expect(rows().filter({ hasText: 'broken.png' }).getByRole('alert')).toContainText('broken.png: Not added.', slow);
    expect(await media()).toEqual(['harbour-at-dawn']);
    expect(await meta('harbour-at-dawn')).toMatchObject({ title: 'Harbour at dawn', description: 'Boats in the harbour', alt: 'Two boats at sunrise', kind: 'image' });
    // Only the failed one is left to add, so going on is the likely step and Add says what it would do.
    await expect(dialog().getByRole('button', { name: 'Continue with 1 picture' })).toBeFocused();
    await expect(dialog().getByRole('button', { name: 'Try again' })).toBeEnabled();
    await expect(dialog().getByRole('button', { name: 'Remove harbour_at-dawn.png' })).toHaveCount(0);
    await expect(rows().filter({ hasText: 'broken.png' }).getByRole('alert')).toBeInViewport();
    await shoot(app, page, 'one-failed');

    await dialog().getByRole('button', { name: 'Remove broken.png' }).click();
    await expect(dialog().getByRole('button', { name: 'Choose more files…' })).toBeFocused();
    await dialog().getByRole('button', { name: 'Continue with 1 picture' }).click();
    await expect(dialog()).toContainText('not on a page yet');
    await expect(dialog().getByRole('textbox', { name: /Where should it go/ })).toBeFocused();
  });

  test('the next step is the agent: Copy and Send carry the document, the picture’s ID and the wish', async () => {
    await dialog().getByRole('textbox', { name: /Where should it go/ }).fill('بعد المقدمة مباشرة');
    await expect(dialog().getByRole('textbox', { name: /Where should it go/ })).toHaveAttribute('lang', 'ar');
    await shoot(app, page, 'added');
    await dialog().getByRole('button', { name: 'Copy prompt' }).click();
    await expect(dialog().getByRole('button', { name: 'Copied' })).toBeVisible();
    const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
    for (const part of ['(welcome)', '- harbour-at-dawn: Harbour at dawn', 'بعد المقدمة', 'opendoc-assets-media']) expect(copied).toContain(part);
    await dialog().getByRole('button', { name: 'Send to Claude Code' }).click();
    const got = await received(world, 'claude');
    expect(got.prompt).toContain('- harbour-at-dawn: Harbour at dawn');
    await expect(dialog()).toHaveCount(0);
    await expect(page.locator('.media-card').filter({ hasText: 'Harbour at dawn' })).toBeVisible(slow);
  });

  test('pictures dropped in the reader go to the open document; a folder is refused and the window stays', async () => {
    await openReader();
    const url = page.url();
    await drag(page, [files.office], '.reader-stage, [data-sheet="1"]', { drop: false });
    await expect(page.locator('.pack-drop')).toContainText('Drop pictures to add them to this document');
    await drag(page, [files.office, files.folder, files.arabic], '[data-sheet="1"]');
    await expect(rows()).toHaveCount(3);
    await expect(page.locator('.pack-drop')).toHaveCount(0);
    await expect(dialog()).toContainText('To Welcome to OpenDoc.');
    await expect(dialog().getByRole('combobox', { name: 'Document' })).toHaveCount(0);
    await expect(rows().filter({ hasText: 'holiday' })).toContainText('Folders cannot be added.');
    await expect(dialog().getByRole('textbox', { name: 'Title' }).nth(1)).toHaveAttribute('lang', 'ar');
    // The document is known, so the first description is next. Each group of fields carries its file's name.
    await expect(dialog().getByRole('textbox', { name: 'Short description' }).first()).toBeFocused();
    await expect(dialog().getByRole('group', { name: 'our-office.jpg' })).toBeVisible();
    expect(page.url()).toBe(url);
    await describe(['The office', 'مبنى المركز من الخارج']);
    await shoot(app, page, 'reader-drop');
    // Enter in a field adds, and the keyboard stays in the dialog.
    await dialog().getByRole('textbox', { name: 'Short description' }).first().press('Enter');
    await expect(dialog()).toContainText('2 pictures added', slow);
    expect(await media()).toHaveLength(3);
    expect(await media()).toContain('our-office');
    await dialog().getByRole('button', { name: 'Done', exact: true }).click();
  });

  test('the reader’s menu has it too, and Escape gives the keyboard back', async () => {
    const options = page.getByRole('button', { name: 'Document options' });
    await options.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: 'Add pictures…' }).press('Enter');
    await expect(dialog()).toContainText('To Welcome to OpenDoc.');
    await page.keyboard.press('Escape');
    await expect(dialog()).toHaveCount(0);
    await expect(options).toBeFocused();
  });

  test('a pack goes to Import, and any other file dropped elsewhere changes nothing', async () => {
    await openReader();
    await drag(page, [files.pack], '[data-sheet="1"]');
    const importing = page.locator('.pack-import-dialog');
    await expect(importing).toBeVisible();
    await expect(dialog()).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(importing).toHaveCount(0);
    await goHash('templates');
    await expect(page.getByRole('heading', { name: 'Templates', level: 1 })).toBeVisible();
    const url = page.url();
    await drag(page, [files.notes, files.harbour], 'main');
    await page.waitForTimeout(500);
    expect(page.url()).toBe(url);
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    // The app's window never follows a dropped file; a browser would, unless the page says no. A file field keeps its own.
    const prevented = await page.evaluate(() => {
      const drop = target => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File(['x'], 'notes.txt', { type: 'text/plain' }));
        const event = new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      };
      const field = document.body.appendChild(Object.assign(document.createElement('input'), { type: 'file' }));
      const result = [drop(document.querySelector('main')), drop(field)];
      field.remove();
      return result;
    });
    expect(prevented).toEqual([true, false]);
  });

  test('the library adds to the document picked, and a drop on a picture chooses its owner', async () => {
    // Its own bytes: identical pictures share one card, which then has no single owner to drop onto.
    const slide = join(folder, 'slide-photo.jpg');
    await writeFile(slide, await page.screenshot({ type: 'jpeg', quality: 40 }));
    await goHash('assets/media');
    await page.getByRole('button', { name: 'Add pictures…' }).click();
    await dialog().getByLabel('Picture files').setInputFiles(slide);
    await describe(['Again']);
    await choose(/Presentation/);
    await dialog().getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog()).toContainText('1 picture added', slow);
    expect(await media('welcome-presentation')).toContain('slide-photo');
    await dialog().getByRole('button', { name: 'Done', exact: true }).click();
    await goHash('assets/media');
    const card = page.locator('.media-card[data-picture-owner="welcome-presentation"]').filter({ hasText: 'Slide photo' });
    await expect(card).toBeVisible(slow);
    await drag(page, [files.harbour], '.media-card[data-picture-owner="welcome-presentation"]');
    await expect(dialog().getByRole('combobox', { name: 'Document' })).toContainText('Presentation');
    await page.keyboard.press('Escape');
  });

  /** A JPEG as a phone saves it held upright: the pixels lie on their side and an EXIF note says to turn them. */
  const turned = jpeg => Buffer.concat([jpeg.subarray(0, 2),
    Buffer.from([0xff, 0xe1, 0, 34, ...Buffer.from('Exif\0\0MM'), 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]),
    jpeg.subarray(2)]);
  const size = bytes => {
    for (let at = 2; at < bytes.length; at += 2 + bytes.readUInt16BE(at + 2)) if ([0xc0, 0xc2].includes(bytes[at + 1])) return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)];
  };

  test('a turned photo is stored the way it is shown', async () => {
    const jpeg = await page.screenshot({ type: 'jpeg', quality: 60 });
    const [width, height] = size(jpeg);
    const file = join(folder, 'turned.jpg');
    await writeFile(file, turned(jpeg));
    await goHash('assets/media');
    await page.getByRole('button', { name: 'Add pictures…' }).click();
    await dialog().getByLabel('Picture files').setInputFiles(file);
    await describe(['Held upright']);
    await choose(/· Document/);
    await dialog().getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog()).toContainText('1 picture added', slow);
    const stored = await readFile(join(workspace, 'documents', 'welcome', 'media', 'turned', 'image.jpg'));
    expect(size(stored)).toEqual([height, width]);
    await dialog().getByRole('button', { name: 'Done', exact: true }).click();
  });

  test('a file that is gone when Add is pressed is named, not blamed on the connection', async () => {
    const file = join(folder, 'short-lived.png');
    await writeFile(file, await page.screenshot());
    await goHash('assets/media');
    await page.getByRole('button', { name: 'Add pictures…' }).click();
    await dialog().getByLabel('Picture files').setInputFiles(file);
    await describe(['Soon gone']);
    await choose(/· Document/);
    await rm(file);
    await dialog().getByRole('button', { name: 'Add', exact: true }).click();
    await expect(rows().getByRole('alert')).toContainText('short-lived.png: Not added. The file could not be read.', slow);
    await page.keyboard.press('Escape');
  });

  test('pictures dropped while a batch is being added stay in the list', async () => {
    const first = join(folder, 'first-in.png'), second = join(folder, 'came-late.png');
    await writeFile(first, await page.screenshot());
    await writeFile(second, await page.screenshot());
    await openReader();
    // Hold the upload so that the drop lands in the middle of the batch.
    await page.evaluate(() => {
      const real = window.fetch;
      window.fetch = async (input, init) => {
        if (String(input).endsWith('/import')) {
          window.fetch = real;
          await new Promise(release => { window.releaseImport = release; });
        }
        return real(input, init);
      };
    });
    await drag(page, [first], '[data-sheet="1"]');
    await describe(['The first']);
    await dialog().getByRole('button', { name: 'Add', exact: true }).click();
    await expect.poll(() => page.evaluate(() => typeof window.releaseImport)).toBe('function');
    await drag(page, [second], '.add-pictures-dialog');
    await expect(rows()).toHaveCount(2);
    await page.evaluate(() => window.releaseImport());
    await expect(rows().filter({ hasText: 'first-in.png' })).toContainText('Added', slow);
    await expect(rows().filter({ hasText: 'came-late.png' }).getByRole('textbox', { name: 'Short description' })).toBeEditable();
    await expect(dialog().getByRole('button', { name: 'Continue with 1 picture' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog()).toHaveCount(0);
    await goHash('assets/media');
  });

  test('a lost connection keeps what was typed and offers nothing', async () => {
    const hostState = state => app.evaluate(({ BrowserWindow }, value) => BrowserWindow.getAllWindows()[0].webContents.send('opendoc:host-state', value), state);
    await page.getByRole('button', { name: 'Add pictures…' }).click();
    await dialog().getByLabel('Picture files').setInputFiles(files.office);
    await describe(['Kept']);
    await hostState('restarting');
    await expect(dialog().getByText('Connection lost. What you entered is kept here.')).toBeVisible();
    await expect(dialog().getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Add pictures…' })).toBeDisabled();
    await hostState('running');
    await expect(page.getByRole('button', { name: 'Add pictures…' })).toBeEnabled();
  });

  test('the browser edition adds pictures too', async () => {
    const other = await newWorkspace('pictures-browser');
    const service = spawn(process.execPath, [join(runtimeDir, 'node_modules', 'opendoc', 'bin', 'opendoc.mjs'), 'start', '--no-open'], { cwd: other, stdio: 'ignore', detached: true });
    try {
      let origin;
      await waitFor(async () => { try { origin = (await serverRecord(other)).origin; return (await fetch(`${origin}/api/session`)).ok; } catch { return false; } }, { timeout: 120_000, what: 'the browser service' });
      const opened = app.waitForEvent('window');
      await app.evaluate(({ BrowserWindow }, url) => { void new BrowserWindow({ width: 1100, height: 800 }).loadURL(url); }, origin);
      const browser = await opened;
      await libraryReady(browser);
      await browser.evaluate(() => { location.hash = 'assets/media'; });
      await expect(browser.getByRole('button', { name: 'Add pictures…' })).toBeEnabled();
      await drag(browser, [files.harbour], 'main');
      await browser.getByRole('textbox', { name: 'Short description' }).fill('From a browser');
      await browser.getByRole('combobox', { name: 'Document' }).click();
      await browser.getByRole('option', { name: /· Document/ }).click();
      await browser.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(browser.getByRole('dialog')).toContainText('1 picture added', slow);
      await expect(browser.getByRole('button', { name: 'Copy prompt for your agent' })).toBeVisible();
      await expect(browser.getByRole('button', { name: /^Send to/ })).toHaveCount(0);
      expect(await listed(other, 'welcome')).toContain('harbour-at-dawn');
      await browser.close();
    } finally { try { process.kill(-service.pid, 'SIGKILL'); } catch { /* already gone */ } }
  });
});

test('a read-only workspace takes no pictures', async () => {
  const workspace = await newWorkspace('pictures-read-only');
  const file = join(workspace, 'package.json');
  await writeFile(file, (await readFile(file, 'utf8')).replace(/("opendoc":\s*"[^"]*?)(\d+\.\d+\.)(\d+)/, (_all, head, series, patch) => `${head}${series}${Number(patch) + 8}`));
  const app = await launchApp({ profile: await newProfile('pictures-read-only-profile', { defaultWorkspace: workspace }) });
  try {
    await stubNative(app, {});
    const page = await app.firstWindow();
    await expect(page.locator('.read-only-banner')).toBeVisible(slow);
    const picture = join(await mkdtemp(join(tmpdir(), 'pictures-')), 'a.png');
    await writeFile(picture, await page.screenshot());
    await page.evaluate(() => { location.hash = 'assets/media'; });
    await expect(page.getByRole('heading', { name: 'Media & Assets' })).toBeVisible(slow);
    await expect(page.getByRole('button', { name: 'Add pictures…' })).toHaveCount(0);
    await page.evaluate(() => { location.hash = 'document/welcome'; });
    await page.getByRole('button', { name: 'Document options' }).click(slow);
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Add pictures…' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.evaluate(() => { location.hash = 'assets/media'; });
    const url = page.url();
    await drag(page, [picture], 'main');
    await page.waitForTimeout(500);
    expect(page.url()).toBe(url);
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  } finally { await app.close().catch(() => {}); }
});

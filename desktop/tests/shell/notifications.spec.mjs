// "Report is ready", "1 comment resolved in …", "… was updated": said by the system only while the window is not looked
// at, clicked to open the document. The waiting card turns at the same moment. The agent is played by the bundled command and by editing a source file. Electron's
// Notification is replaced by a recorder; the virtual display has no notification service.
import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { launchApp, newProfile, newWorkspace, readConfig, stubNative } from './support/app.mjs';
import { slow, waitForOpen } from './support/helpers.mjs';
import { unpackedDir } from './support/paths.mjs';

const shots = process.env.OPENDOC_AGENT_SHOTS;
const name = 'تقرير الربع Q2';
const shown = `\u200e\u2068${name}\u2069`;

test.describe.serial('say when the work is back', () => {
  let app; let page; let workspace; let profile;
  const opendoc = async (...args) => (await promisify(execFile)(join(unpackedDir, 'resources', 'cli', 'opendoc'), [...args, '--json'], { cwd: workspace, env: { PATH: '/usr/bin:/bin', HOME: profile, LANG: 'C.UTF-8' }, timeout: 240_000 })).stdout;
  const notes = () => app.evaluate(() => globalThis.__notes.map(note => ({ title: note.title, body: note.body })));
  const clickNote = title => app.evaluate((_electron, wanted) => { globalThis.__notes.findLast(note => note.title === wanted).emit('click'); }, title);
  const windowDoes = action => app.evaluate(({ BrowserWindow }, name) => BrowserWindow.getAllWindows()[0][name](), action);
  const focused = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused());
  // The virtual display has no window manager: hiding takes the focus from the window as main sees it, but no focus or
  // blur reaches the page, so the page's two events are played here.
  const pageHears = name => page.evaluate(event => { window.dispatchEvent(new Event(event)); }, name);
  /** The user turns to something else: the window is out of sight, without the focus. */
  const leave = async () => {
    await windowDoes('hide');
    await expect.poll(focused).toBe(false);
    await pageHears('blur');
  };
  const comeBack = async () => {
    await windowDoes('show');
    await windowDoes('focus');
    await expect.poll(focused).toBe(true);
    await pageHears('focus');
  };

  /** True all the time for longer than the service needs to see that a file is gone and tell the page. */
  const stays = async check => { for (const end = Date.now() + 3000; Date.now() < end; await page.waitForTimeout(150)) await check(); };

  test.beforeAll(async () => {
    workspace = await newWorkspace('notifications');
    profile = await newProfile('notifications-profile', { defaultWorkspace: workspace });
    app = await launchApp({ profile });
    await stubNative(app, {});
    await app.evaluate(({ Notification }) => {
      globalThis.__notes = [];
      Notification.isSupported = () => true;
      Notification.prototype.show = function show() { globalThis.__notes.push(this); };
    });
    page = await app.firstWindow();
    await waitForOpen(workspace);
    await expect(page.getByText('Welcome to OpenDoc').first()).toBeVisible(slow);
    await comeBack();
  });
  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('a document asked for is said when it is marked final, not when its folder appears, and the click opens it', async () => {
    await page.locator('[data-create-trigger]').first().click();
    await page.getByRole('dialog').getByRole('button', { name: /^Copy prompt/ }).click();
    await page.keyboard.press('Escape');
    const card = page.locator('.handoff-card');
    await expect(card).toContainText('Waiting for your agent');
    await leave();
    await opendoc('create', 'quarter-report', '--project', 'getting-started', '--title', name);
    await opendoc('tags', 'status', 'quarter-report', 'draft');
    await expect(card).toContainText(`Your agent is writing ${name}`, slow);
    await expect(card).toContainText('Started');
    await page.waitForTimeout(3000);
    expect(await notes()).toEqual([]);
    const announced = page.getByText('Your document is ready in Getting started');
    await expect(announced).toHaveCount(0);
    if (shots) await page.screenshot({ path: join(shots, 'card-writing.png') });
    // Looking at the draft leaves the card where it is.
    await page.evaluate(() => { location.hash = '#document/quarter-report'; });
    await expect(page.locator('button[data-text-target]').first()).toBeAttached(slow);
    await page.evaluate(() => { location.hash = '#library'; });
    await expect(card).toContainText('Your agent is writing');
    await opendoc('tags', 'status', 'quarter-report', 'final');
    await expect.poll(notes, slow).toEqual([{ title: `${shown} is ready`, body: 'Click to open it.' }]);
    await expect(card).toContainText(`Ready: ${name}`);
    await expect(card).toContainText('Finished now');
    await expect(announced.first()).toBeVisible();
    if (shots) await page.screenshot({ path: join(shots, 'card-ready.png') });
    // The page is loaded again while nobody looks, with the card still there: it has been said already.
    // With no window manager the new page would think it has the focus; on a desktop a window left behind does not.
    await page.addInitScript(() => { if (sessionStorage.getItem('away')) document.hasFocus = () => false; });
    await page.evaluate(() => sessionStorage.setItem('away', '1'));
    await page.reload();
    await expect(card).toContainText(`Ready: ${name}`, slow);
    await page.waitForTimeout(4000);
    expect(await notes()).toHaveLength(1);
    await expect(announced).toHaveCount(0);
    await page.evaluate(() => sessionStorage.removeItem('away'));
    await clickNote(`${shown} is ready`);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#document/quarter-report');
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
    await comeBack();
    if (shots) await page.screenshot({ path: join(shots, 'notification-opened.png') });
    // Its document has been opened, so the card has done its job.
    await page.evaluate(() => { location.hash = '#library'; });
    await expect(page.locator('.document-card-link', { hasText: name })).toBeVisible(slow);
    await expect(card).toHaveCount(0);
  });

  // Codex rewrites a file by deleting it and adding it again once it has the new text, which takes it a while.
  test('a document whose file is away for a while keeps its card and is said when it is done', async () => {
    await page.evaluate(() => { location.hash = '#library'; });
    await page.locator('[data-create-trigger]').first().click();
    await page.getByRole('dialog').getByRole('button', { name: /^Copy prompt/ }).click();
    await page.keyboard.press('Escape');
    const card = page.locator('.handoff-card');
    await expect(card).toContainText('Waiting for your agent');
    await leave();
    const before = (await notes()).length;
    await opendoc('create', 'staff-guide', '--project', 'getting-started', '--title', 'Staff guide');
    await expect(card).toContainText('Your agent is writing Staff guide', slow);
    const file = join(workspace, 'documents', 'staff-guide', 'index.tsx');
    const source = await readFile(file, 'utf8');
    await rm(file);
    await stays(async () => {
      expect(await card.innerText()).toContain('Your agent is writing Staff guide');
      expect(await page.locator('.document-card-link', { hasText: 'Staff guide' }).count()).toBe(1);
    });
    await writeFile(file, source);
    await opendoc('tags', 'status', 'staff-guide', 'final');
    await expect.poll(async () => (await notes()).slice(before), slow).toEqual([{ title: 'Staff guide is ready', body: 'Click to open it.' }]);
    await expect(card).toContainText('Ready: Staff guide');
    await comeBack();
    await card.getByRole('button', { name: 'Open' }).or(card.getByRole('link', { name: 'Open' })).click();
    await expect(page.locator('button[data-text-target]').first()).toBeAttached(slow);
  });

  test('a reader keeps the page and an unsent comment while the file is away', async () => {
    await page.evaluate(() => { location.hash = '#document/welcome'; });
    await page.getByRole('button', { name: 'Go to page 3' }).click(slow);
    const number = page.getByRole('textbox', { name: 'Page number' });
    await expect(number).toHaveValue('3');
    await page.locator('[aria-label^="Page 3 of"] button[data-text-target][aria-label^="Paragraph"]').first().click(slow);
    await page.getByRole('button', { name: 'Comment on selection' }).click();
    const box = page.getByLabel('Comment', { exact: true });
    await box.fill('Say this in one sentence.');
    const file = join(workspace, 'documents', 'welcome', 'index.tsx');
    const source = await readFile(file, 'utf8');
    await rm(file);
    await stays(async () => {
      expect(await page.getByText('Document not found').count()).toBe(0);
      expect(await box.inputValue()).toBe('Say this in one sentence.');
      expect(await number.inputValue()).toBe('3');
    });
    if (shots) await page.screenshot({ path: join(shots, 'reader-file-away.png') });
    await writeFile(file, source);
    await expect(page.getByRole('button', { name: 'Add comment' })).toBeEnabled(slow);
    await expect(box).toHaveValue('Say this in one sentence.');
    await expect(number).toHaveValue('3');
    await page.getByRole('button', { name: 'Add comment' }).click();
    await expect(page.getByRole('button', { name: /^Comments, 1 open/ })).toBeVisible(slow);
    const saved = JSON.parse(await readFile(join(workspace, 'documents', 'welcome', 'comments.json'), 'utf8'));
    const [comment] = Array.isArray(saved) ? saved : saved.comments;
    expect(comment.text).toBe('Say this in one sentence.');
    await opendoc('comments', 'resolve', 'welcome', comment.id);
    await expect(page.getByRole('button', { name: /^Comments, 1 open/ })).toHaveCount(0, slow);
  });

  test('a round of comments is said when all of them are resolved', async () => {
    await page.evaluate(() => { location.hash = '#document/welcome'; });
    await page.locator('button[data-text-target][aria-label^="Paragraph: Bring your idea"]').first().click(slow);
    await page.getByRole('button', { name: 'Comment on selection' }).click();
    await page.getByLabel('Comment', { exact: true }).fill('Make it shorter.');
    await page.getByRole('button', { name: 'Add comment' }).click();
    await expect(page.getByRole('button', { name: /^Comments, 1 open/ })).toBeVisible(slow);
    await opendoc('comments', 'add', 'welcome', 'welcome-introduction', 'And warmer.');
    await expect(page.getByRole('button', { name: /^Comments, 2 open/ })).toBeVisible(slow);
    const panel = page.locator('.comment-dock-panel');
    if (!await panel.isVisible()) await page.getByRole('button', { name: /^Comments, 2 open/ }).click();
    await panel.getByRole('button', { name: /^Copy prompt/ }).click();
    const ids = JSON.parse(await readFile(join(workspace, 'documents', 'welcome', 'comments.json'), 'utf8'));
    const open = (Array.isArray(ids) ? ids : ids.comments).filter(comment => comment.status === 'open').map(comment => comment.id);
    expect(open).toHaveLength(2);
    const before = (await notes()).length;
    await leave();
    await opendoc('comments', 'resolve', 'welcome', open[0]);
    await expect(page.getByRole('button', { name: /^Comments, 1 open/ })).toBeVisible(slow);
    await page.waitForTimeout(1500);
    expect((await notes()).length).toBe(before);
    await opendoc('comments', 'resolve', 'welcome', open[1]);
    await expect.poll(async () => (await notes()).slice(before), slow).toEqual([{ title: '2 comments resolved in Welcome to OpenDoc', body: 'Click to see the changes.' }]);
    await comeBack();
  });

  test('a document the agent left with an error needs attention on its card, until it is opened', async () => {
    // The ten quiet minutes before this are in tests/work-watch.test.ts; the card starts at their end here.
    const file = join(workspace, 'documents', 'quarter-report', 'index.tsx');
    const source = await readFile(file, 'utf8');
    await writeFile(file, `${source}\n<`);
    await page.evaluate(() => {
      const now = Date.now();
      localStorage.setItem('opendoc:pending-handoffs', JSON.stringify([{ id: 'left', copiedAt: now - 700_000, format: 'document', projectId: 'getting-started', projectName: 'Getting started', themeName: 'Neutral', brief: '', prompt: 'Create a document', knownIds: ['welcome'], documentId: 'quarter-report', resolvedAt: now - 690_000, settledAt: now, sentTo: 'claude', sentAt: now - 700_000 }]));
      location.hash = '#library';
    });
    await page.reload();
    const card = page.locator('.handoff-card');
    await expect(card).toContainText(`${name} needs attention`, slow);
    await expect(card).toContainText('Its latest version has an error. Ask your agent to fix it.');
    for (const look of shots ? ['light', 'dark'] : []) {
      await page.emulateMedia({ colorScheme: look });
      await page.screenshot({ path: join(shots, `card-attention-${look}.png`) });
    }
    await page.emulateMedia({ colorScheme: null });
    await card.getByRole('button', { name: 'Open' }).or(card.getByRole('link', { name: 'Open' })).click();
    await expect(page.getByText('This draft needs attention.')).toBeVisible(slow);
    await page.evaluate(() => { location.hash = '#library'; });
    await expect(page.locator('.document-card-link', { hasText: name })).toBeVisible(slow);
    await expect(card).toHaveCount(0);
    await writeFile(file, source);
    await expect(page.locator('.document-card', { hasText: name })).not.toContainText('Needs attention', slow);
  });

  test('a change made while the window is hidden is said once, two quiet minutes later, on time', async () => {
    test.setTimeout(420_000);
    await page.evaluate(() => { location.hash = '#library'; });
    await comeBack();
    await leave();
    // The page's timers are not slowed down for a window nobody sees: it still counts itself visible.
    expect(await page.evaluate(() => document.visibilityState)).toBe('visible');
    const before = (await notes()).length;
    const file = join(workspace, 'documents', 'welcome', 'index.tsx');
    const source = await readFile(file, 'utf8');
    expect(source).toContain('Bring your idea');
    const changed = Date.now();
    await writeFile(file, source.replace('Bring your idea', 'Bring your best idea'));
    await expect.poll(async () => (await notes()).slice(before), { timeout: 240_000, intervals: [2000] }).toEqual([{ title: 'Welcome to OpenDoc was updated', body: 'Click to open it.' }]);
    const took = Date.now() - changed;
    expect(took).toBeGreaterThan(118_000);
    expect(took).toBeLessThan(160_000);
    console.log(`updated: said after ${Math.round(took / 1000)} s with the window hidden`);
    await comeBack();
  });

  test('nothing is said while the window has the focus, or with notifications off', async () => {
    const before = (await notes()).length;
    const say = () => page.evaluate(() => window.opendocDesktop.notify({ title: 'Report is ready', body: 'Click to open it.', documentId: 'welcome' }));
    await say();
    expect((await notes()).length).toBe(before);
    await leave();
    await writeFile(join(profile, 'config.json'), JSON.stringify({ ...await readConfig(profile), notifications: false }));
    await say();
    expect((await notes()).length).toBe(before);
    await writeFile(join(profile, 'config.json'), JSON.stringify({ ...await readConfig(profile), notifications: true }));
    await say();
    expect((await notes()).length).toBe(before + 1);
    expect(app.output.join('')).not.toMatch(/Uncaught|Unhandled/);
  });

  test('a second start that cannot take the focus adds no notice of the app’s own', async () => {
    await leave();
    // As under Wayland: the window is asked forward and the desktop keeps it behind. GNOME says that itself, so a second
    // notice from the app only doubled it, and in the AppImage a click on the app's one did not raise the window.
    await app.evaluate(({ BrowserWindow }) => {
      const prototype = BrowserWindow.prototype;
      globalThis.__window = { show: prototype.show, focus: prototype.focus };
      prototype.show = function show() {};
      prototype.focus = function focus() {};
    });
    const before = (await notes()).length;
    await app.evaluate(({ app: electron }) => { electron.emit('second-instance', {}, ['opendoc-desktop'], '/'); });
    await page.waitForTimeout(2000);
    await app.evaluate(({ BrowserWindow }) => Object.assign(BrowserWindow.prototype, globalThis.__window));
    expect((await notes()).length).toBe(before);
  });
});

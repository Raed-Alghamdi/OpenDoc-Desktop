// "Report is ready", "1 comment resolved in …", "… was updated": said by the system only while the window is not looked
// at, clicked to open the document. The agent is played by the bundled command and by editing a source file. Electron's
// Notification is replaced by a recorder; the virtual display has no notification service.
import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { launchApp, newProfile, newWorkspace, readConfig, stubNative } from './support/app.mjs';
import { slow, waitForOpen } from './support/helpers.mjs';
import { unpackedDir } from './support/paths.mjs';

const shots = process.env.OPENDOC_AGENT_SHOTS;
const name = 'تقرير الربع Q2';
const shown = `\u2068${name}\u2069`;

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
    await expect(page.locator('.handoff-card')).toContainText('Waiting for your agent');
    await leave();
    await opendoc('create', 'quarter-report', '--project', 'getting-started', '--title', name);
    await opendoc('tags', 'status', 'quarter-report', 'draft');
    await expect(page.locator('.handoff-card')).toContainText('Ready:', slow);
    await page.waitForTimeout(3000);
    expect(await notes()).toEqual([]);
    await opendoc('tags', 'status', 'quarter-report', 'final');
    await expect.poll(notes, slow).toEqual([{ title: `${shown} is ready`, body: 'Click to open it.' }]);
    await clickNote(`${shown} is ready`);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#document/quarter-report');
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
    await comeBack();
    if (shots) await page.screenshot({ path: join(shots, 'notification-opened.png') });
    // The card is still stored, and the page is loaded again while nobody looks: it has been said already.
    await leave();
    // With no window manager the new page would think it has the focus; on a desktop a window left behind does not.
    await page.addInitScript(() => { if (sessionStorage.getItem('away')) document.hasFocus = () => false; });
    await page.evaluate(() => sessionStorage.setItem('away', '1'));
    await page.reload();
    await expect(page.locator('button[data-text-target]').first()).toBeAttached(slow);
    await page.waitForTimeout(4000);
    expect(await notes()).toHaveLength(1);
    await page.evaluate(() => sessionStorage.removeItem('away'));
    await comeBack();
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
});

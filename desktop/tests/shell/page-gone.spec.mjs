// A workspace page that hangs or whose process dies. Close and quit still work, a dead page is loaded again, and unsaved
// text edits are there afterwards. Playwright loses a page whose process died, so that page is read from the main process.
import { expect, test } from '@playwright/test';
import { access, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { createBackup } from '../../src/main/workspace/backup.mjs';
import { launchApp, nativeCalls, newHome, newProfile, newWorkspace, setNative, stubNative } from './support/app.mjs';
import { hostPid, libraryReady, slow, waitFor, waitForExit, waitForOpen } from './support/helpers.mjs';
import { newHold } from './support/hold.mjs';
import { waitForNoElectron } from './support/processes.mjs';

const change = '1 unsaved change';
const inWindow = (app, script) => app.evaluate(async ({ BrowserWindow }, code) => {
  const window = BrowserWindow.getAllWindows().find(window => !window.getParentWindow());
  if (!window || window.webContents.isLoadingMainFrame()) return null;
  return { url: window.webContents.getURL(), value: await window.webContents.executeJavaScript(code) };
}, script).catch(() => null);
const shows = (app, text) => waitFor(async () => (await inWindow(app, `document.body.innerText.includes(${JSON.stringify(text)})`))?.value, { timeout: 120_000, what: `"${text}" in the window` });
const crash = app => app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find(window => !window.getParentWindow()).webContents.forcefullyCrashRenderer(); });
/** Keep the page busy. Resolves once it is, so that what comes next finds it so. */
const busy = async (page, milliseconds) => {
  await page.evaluate(time => { setTimeout(() => { const until = Date.now() + time; while (Date.now() < until); }, 0); }, milliseconds);
  await new Promise(accept => setTimeout(accept, 300));
};
const closeWindow = app => app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
const quit = app => app.evaluate(({ app: electron }) => { setImmediate(() => electron.quit()); });
const fileMenu = (app, label) => app.evaluate(({ Menu }, name) => { Menu.getApplicationMenu().items.find(item => item.label === 'File').submenu.items.find(item => item.label === name).click(); }, label);

const home = newHome('page-gone-home'); // one home, so that the next start finds what was kept
/** Workspace Backups, with a backup of `workspace` that differs from it: its window, and the button that restores it. */
async function withBackup(app, workspace) {
  const { name } = await createBackup({ root: workspace, dataDir: app.dataFolder, from: '0.6.1', to: '0.6.1' });
  await writeFile(join(workspace, 'assets', 'later.txt'), 'later');
  await fileMenu(app, 'Workspace Backups…');
  const list = await waitFor(() => app.windows().find(window => window.url() === 'app://shell/backups.html'), { what: 'the backups window' });
  const restore = list.locator(`li[data-backup="${name}"]`).getByRole('button', { name: /^Restore/ });
  await expect(restore).toBeVisible();
  return { list, restore };
}
const closeWorkspaceWindow = app => app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('app://opendoc')).close(); });

/** The end of a test: whatever is unsaved goes, so that no question keeps the app open. */
async function leave(app) {
  await stubNative(app, { messageChoice: 'Leave' }).catch(() => {});
  await app.close().catch(() => {});
}

async function start(profile) {
  const app = await launchApp({ profile, env: { HOME: home } });
  await stubNative(app, { messageChoice: 'Stay' });
  const page = await app.firstWindow();
  await libraryReady(page);
  return { app, page };
}
const openDocument = async page => {
  await page.getByText('Welcome to OpenDoc').first().click();
  await page.waitForSelector('canvas', { state: 'attached' });
};
async function editText(page) {
  await openDocument(page);
  await page.locator('button[data-text-target][aria-label^="Paragraph: A local place"]').first().click({ timeout: slow.timeout });
  await page.getByRole('button', { name: 'Edit selected text' }).click();
  const field = page.getByLabel('Text correction');
  await field.fill((await field.inputValue()).replace('A local place', 'A tiny local place'));
  await page.keyboard.press('Control+Enter');
  await expect(page.getByText(change).first()).toBeVisible(slow);
}

test('a page that hangs does not hold close or quit, and its unsaved edits come back', async () => {
  test.setTimeout(240_000);
  const workspace = await newWorkspace('hang');
  const profile = await newProfile('hang-profile', { defaultWorkspace: workspace });
  let { app, page } = await start(profile);
  try {
    await editText(page);
    // Slow is not hung: a page busy for a few seconds is still asked about.
    await busy(page, 2500);
    await closeWindow(app);
    await waitFor(async () => (await nativeCalls(app)).messages.length === 1, { what: 'the question' });
    await expect(page.getByText(change).first()).toBeVisible(slow);

    await busy(page, 60_000); // far longer than the app waits for an answer
    const child = app.process();
    await quit(app);
    expect(await waitForExit(child, 30_000), app.output.join('').slice(-2000)).toBe(true);
    expect(await waitForNoElectron(30_000)).toEqual([]);
    await expect(access(join(workspace, '.opendoc', 'desktop.json'))).rejects.toThrow(); // the service was stopped first

    ({ app, page } = await start(profile));
    await openDocument(page);
    await expect(page.getByText(change).first()).toBeVisible(slow);
  } finally { await leave(app); }
});

test('a quit while Close Workspace still waits for a page that hangs ends the app', async () => {
  const { app, page } = await start(await newProfile('hang-close-profile', { defaultWorkspace: await newWorkspace('hang-close') }));
  const child = app.process();
  try {
    await busy(page, 60_000);
    await fileMenu(app, 'Close Workspace');
    await quit(app);
    expect(await waitForExit(child, 30_000), app.output.join('').slice(-2000)).toBe(true);
  } finally { await leave(app); }
});

test('Open Recent on the workspace that Close Workspace still waits for leads to the picker, not out of the app', async () => {
  const { app, page } = await start(await newProfile('hang-again-profile', { defaultWorkspace: await newWorkspace('hang-again') }));
  try {
    await busy(page, 60_000);
    await fileMenu(app, 'Close Workspace');
    await app.evaluate(({ Menu }) => { Menu.getApplicationMenu().items.find(item => item.label === 'File').submenu.items.find(item => item.label === 'Open Recent').submenu.items[0].click(); });
    const picker = await waitFor(() => app.windows().find(window => window.url().startsWith('app://shell/picker.html')), { what: 'the picker' });
    await expect(picker.getByRole('button', { name: /Open existing workspace/ })).toBeVisible();
    await waitFor(() => app.windows().length === 1, { what: 'the window that hangs to go' });
  } finally { await leave(app); }
});

test('closing the window that a restore waits for ends the app', async () => {
  const workspace = await newWorkspace('hang-restore');
  const { app, page } = await start(await newProfile('hang-restore-profile', { defaultWorkspace: workspace }));
  const child = app.process();
  try {
    await setNative(app, { messageChoice: 'Restore' });
    const { restore } = await withBackup(app, workspace);
    await busy(page, 60_000);
    await restore.click({ noWaitAfter: true });
    await waitFor(async () => (await nativeCalls(app)).messages.length === 1, { what: 'the question' });
    await new Promise(accept => setTimeout(accept, 1000));
    await closeWorkspaceWindow(app);
    const ended = await waitForExit(child, 30_000);
    if (!ended) child.kill('SIGKILL'); // it takes no quit any more
    expect(ended, app.output.join('').slice(-2000)).toBe(true);
  } finally { await leave(app); }
});

test('the window closed while a backup of another workspace is being put back: that one opens then, as after any restore', async () => {
  const hold = newHold(), other = await newWorkspace('restored-meanwhile');
  const app = await launchApp({ profile: await newProfile('restored-meanwhile-profile', { defaultWorkspace: await newWorkspace('closed-meanwhile') }), args: hold.args, env: { HOME: home, ...hold.env } });
  try {
    await stubNative(app, { messageChoice: { 'Restore this backup?': 'Restore' } });
    await libraryReady(await app.firstWindow());
    const { list, restore } = await withBackup(app, other);
    hold.hold('copy', other);
    await restore.click({ noWaitAfter: true });
    await expect(list.getByText('Keeping a copy of the files as they are').first()).toBeVisible(slow);
    await closeWorkspaceWindow(app);
    await waitFor(() => app.windows().length === 1, { what: 'the window to close' });
    hold.let('copy');
    await waitForOpen(other);
  } finally { hold.let('copy'); await leave(app); }
});

test('a page that died is loaded again, the second time within a minute it is said, and the edits are there', async () => {
  const profile = await newProfile('gone-profile', { defaultWorkspace: await newWorkspace('gone') });
  const { app, page } = await start(profile);
  try {
    await editText(page);
    const service = hostPid(app);
    await crash(app);
    await shows(app, change);
    await crash(app);
    await shows(app, 'stopped twice within a minute');
    expect((await inWindow(app, '1')).url).toBe('app://shell/crash.html');
    // "Try again" goes to the library, not back to the page that died; the document still has the edit.
    await inWindow(app, "document.getElementById('retry').click()");
    await shows(app, 'Welcome to OpenDoc');
    await inWindow(app, "location.hash = 'document/welcome'");
    await shows(app, change);
    expect(hostPid(app)).toBe(service); // only the page was loaded again
    // And the window still closes, with its question.
    await closeWindow(app);
    await waitFor(async () => (await nativeCalls(app)).messages.length === 1, { what: 'the question' });
  } finally { await leave(app); }
});

test('the crash screen says nothing about what was typed: the window is closed there, and a comment that was not sent is back', async () => {
  const profile = await newProfile('gone-comment-profile', { defaultWorkspace: await newWorkspace('gone-comment') });
  let { app, page } = await start(profile);
  const comment = async () => {
    await openDocument(page);
    await page.locator('button[data-text-target][aria-label^="Paragraph: Bring your idea"]').first().click({ timeout: slow.timeout });
    await page.getByRole('button', { name: 'Comment on selection' }).click();
    return page.getByRole('textbox', { name: 'Comment' });
  };
  try {
    await (await comment()).fill('Say who it is for.');
    await page.getByRole('button', { name: 'Close comment composer' }).click();
    await crash(app);
    await shows(app, 'Welcome to OpenDoc');
    await crash(app);
    await shows(app, 'stopped twice within a minute');
    const child = app.process();
    await quit(app);
    expect(await waitForExit(child, 30_000), app.output.join('').slice(-2000)).toBe(true);
    expect(await waitForNoElectron(30_000)).toEqual([]);
    ({ app, page } = await start(profile));
    await expect(await comment()).toHaveValue('Say who it is for.');
  } finally { await leave(app); }
});

test('a page that dies before it has said what it holds does not keep later words from the disk', async () => {
  const { app, page } = await start(await newProfile('gone-asked-profile', { defaultWorkspace: await newWorkspace('gone-asked') }));
  const kept = async () => {
    const folder = join(app.dataFolder, 'drafts');
    return (await Promise.all((await readdir(folder).catch(() => [])).map(name => readFile(join(folder, name), 'utf8').catch(() => '')))).join();
  };
  try {
    // The app hears of a change and asks a page that is busy from then on, and then gone.
    await page.evaluate(() => { setTimeout(() => { void window.opendocDesktop.draftsChanged(); for (;;); }, 0); });
    await new Promise(accept => setTimeout(accept, 1000));
    await crash(app);
    await shows(app, 'Welcome to OpenDoc');
    await inWindow(app, `sessionStorage.setItem('opendoc:create-brief', 'later words'); void window.opendocDesktop.draftsChanged()`);
    await waitFor(async () => (await kept()).includes('later words'), { what: 'the later words on disk' });
  } finally { await leave(app); }
});

/** Open `workspace` and start the making of a new one from the menu, which stops in the middle until `hold.let('make')`. */
async function whileMaking(workspace, run) {
  const made = `${workspace}-made`;
  const hold = newHold();
  const app = await launchApp({ profile: await newProfile('making-profile', { defaultWorkspace: workspace }), args: hold.args, env: { HOME: home, ...hold.env } });
  const progress = () => app.windows().find(window => window.url().startsWith('app://shell/status.html'));
  const begin = async () => {
    hold.hold('make', made);
    await fileMenu(app, 'New Workspace…');
    await waitFor(progress, { what: 'the progress window' });
  };
  try {
    await stubNative(app, { openDialog: { canceled: false, filePaths: [made] }, messageChoice: 'Stay' });
    const page = await app.firstWindow();
    await libraryReady(page);
    await waitForOpen(workspace);
    await run({ app, page, made, hold, begin, progress });
  } finally { hold.let('make'); await leave(app); }
}

test('"Choose another workspace" on the crash screen does not end the making of a new one', async () => {
  await whileMaking(await newWorkspace('making-crashed'), async ({ app, made, hold, begin }) => {
    await begin();
    await crash(app);
    await shows(app, 'Welcome to OpenDoc');
    await crash(app);
    await shows(app, 'stopped twice within a minute');
    await inWindow(app, "document.getElementById('other').click()");
    await shows(app, 'A workspace is being created. Wait a moment.');
    hold.let('make');
    await waitForOpen(made);
  });
});

test('Quit answered with "Stay" does not end the making of a new workspace', async () => {
  await whileMaking(await newWorkspace('making-stay'), async ({ app, page, made, hold, begin, progress }) => {
    await editText(page);
    await begin();
    await quit(app);
    await waitFor(async () => (await nativeCalls(app)).messages.length === 1, { what: 'the question' });
    await new Promise(accept => setTimeout(accept, 1000));
    expect(progress()).toBeTruthy();
    hold.let('make');
    await waitFor(async () => (await readdir(dirname(made))).includes(basename(made)), { timeout: 60_000, what: 'the new workspace' });
  });
});

for (const answer of ['Stay', 'Leave']) test(`the new workspace is ready while "Leave OpenDoc?" is still up: the progress window goes, and "${answer}" is an answer to the quit`, async () => {
  await whileMaking(await newWorkspace(`making-asked-${answer.toLowerCase()}`), async ({ app, page, made, hold, begin, progress }) => {
    const child = app.process();
    await editText(page);
    await begin();
    await setNative(app, { messageChoice: answer });
    await app.evaluate(({ dialog }) => {
      const ask = dialog.showMessageBox;
      dialog.showMessageBox = (...args) => new Promise(accept => { globalThis.__answer = () => { dialog.showMessageBox = ask; accept(ask(...args)); }; });
    });
    await quit(app);
    await waitFor(() => app.evaluate(() => Boolean(globalThis.__answer)), { what: 'the question' });
    hold.let('make');
    await waitFor(() => !progress(), { timeout: 60_000, what: 'the progress window to go' });
    await app.evaluate(() => { setImmediate(globalThis.__answer); });
    if (answer === 'Stay') await expect(page.getByText(change).first()).toBeVisible(slow);
    else expect(await waitForExit(child, 30_000), app.output.join('').slice(-2000)).toBe(true);
    expect(await readdir(made)).toContain('documents');
  });
});

test('a page that hangs does not hold a quit while a new workspace is being made', async () => {
  await whileMaking(await newWorkspace('making-hung'), async ({ app, page, made, hold, begin }) => {
    await begin();
    await busy(page, 60_000);
    const child = app.process();
    await quit(app);
    await waitFor(() => !app.windows().length, { what: 'both windows to go' });
    hold.let('make'); // it is given up, which the app waits for
    expect(await waitForExit(child, 30_000), app.output.join('').slice(-2000)).toBe(true);
    await expect(access(made)).rejects.toThrow();
  });
});

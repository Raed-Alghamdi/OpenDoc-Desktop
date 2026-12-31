// File > Close Workspace: back to the picker without quitting, what the next launch opens then, and the question
// about unsaved text edits on the way.
import { expect, test } from '@playwright/test';
import { access, mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, nativeCalls, newProfile, newWorkspace, readConfig, setNative, spawnApp, stubNative } from './support/app.mjs';
import { desktopRecord, hostPid, isWorkspaceUrl, libraryReady, waitFor, waitForExit, waitForOpen } from './support/helpers.mjs';
import { workDir } from './support/paths.mjs';
import { processAlive, waitForNoElectron } from './support/processes.mjs';

const item = (app, label) => app.evaluate(({ Menu }, name) => {
  const found = Menu.getApplicationMenu().items.find(entry => entry.label === 'File').submenu.items.find(entry => entry.label === name);
  return { enabled: found.enabled, accelerator: found.accelerator };
}, label);
const close = (app, times = 1) => app.evaluate(({ Menu }, count) => {
  const found = Menu.getApplicationMenu().items.find(entry => entry.label === 'File').submenu.items.find(entry => entry.label === 'Close Workspace');
  for (let index = 0; index < count; index++) found.click();
}, times);
const windowCount = app => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
const picker = async app => {
  const page = await waitFor(() => app.windows().find(window => window.url().startsWith('app://shell/picker.html')), { what: 'the picker' });
  await expect(page.getByRole('heading', { name: 'Choose a workspace' })).toBeVisible();
  await waitFor(async () => (await windowCount(app)) === 1, { what: 'one window' });
  return page;
};
const workspacePage = async app => {
  const page = await waitFor(() => app.windows().find(window => isWorkspaceUrl(window.url())), { timeout: 120_000, what: 'the workspace window' });
  await libraryReady(page);
  return page;
};
const absent = file => expect(access(file)).rejects.toThrow();

/** The workspace is let go of: no service, no desktop.json, no lock. */
async function released(workspace, service) {
  await waitFor(() => !processAlive(service), { what: 'the service to stop' });
  await absent(join(workspace, '.opendoc', 'desktop.json'));
  await absent(join(workspace, '.opendoc', 'update.lock'));
}

async function editText(page) {
  await page.getByText('Welcome to OpenDoc').first().click();
  await page.waitForSelector('canvas', { state: 'attached' });
  await page.locator('button[data-text-target][aria-label^="Paragraph: A local place"]').first().click({ timeout: 180_000 });
  await page.getByRole('button', { name: 'Edit selected text' }).click();
  const field = page.getByLabel('Text correction');
  await field.fill((await field.inputValue()).replace('A local place', 'A tiny local place'));
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => Object.keys(sessionStorage).some(key => key.startsWith('opendoc:text-draft:')))).toBe(true);
}

test('closing shows the picker, keeps the app running and the default, and the next launch shows the picker too', async () => {
  const workspace = await newWorkspace('close');
  const profile = await newProfile('close-profile', { defaultWorkspace: workspace });
  let app = await launchApp({ profile });
  try {
    await workspacePage(app);
    await waitForOpen(workspace);
    expect((await readConfig(profile)).lastWorkspace).toBe(workspace);
    expect(await item(app, 'Close Workspace')).toEqual({ enabled: true, accelerator: 'CmdOrCtrl+Shift+W' });
    const service = hostPid(app);
    await stubNative(app);
    await close(app);
    const page = await picker(app);
    await released(workspace, service);
    expect((await nativeCalls(app)).messages).toEqual([]); // nothing was unsaved, so nothing was asked
    expect(await readConfig(profile)).toMatchObject({ lastWorkspace: null, defaultWorkspace: workspace, recentWorkspaces: [workspace] });
    await expect.poll(async () => (await item(app, 'Close Workspace')).enabled).toBe(false);
    // The closed workspace's row has the focus.
    await expect(page.locator('ul.recent .open').first()).toBeFocused();

    // A second launch while the picker is up shows this one and starts nothing.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
    const second = spawnApp({ profile });
    second.stdout.resume(); second.stderr.resume();
    expect(await waitForExit(second, 60_000)).toBe(true);
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized())).toBe(false);
    expect(await windowCount(app)).toBe(1);
    expect(hostPid(app)).toBeNull();
  } finally { await app.close(); }
  expect(await waitForNoElectron(5000)).toEqual([]);

  app = await launchApp({ profile });
  try {
    const page = await picker(app);
    expect(hostPid(app)).toBeNull();
    await absent(join(workspace, '.opendoc', 'desktop.json'));
    await page.locator('ul.recent .open').first().click();
    await workspacePage(app);
    await waitForOpen(workspace);
    expect((await readConfig(profile)).lastWorkspace).toBe(workspace);
  } finally { await app.close(); }

  // Quitting with it open changes nothing: it opens again.
  app = await launchApp({ profile });
  try { await workspacePage(app); }
  finally { await app.close(); }
});

test('Enter opens the closed workspace again, also when it is not the first in the list; another can be opened instead', async () => {
  const first = await newWorkspace('close-first');
  const second = await newWorkspace('close-second');
  // A workspace with an Arabic name, as a person's own often has.
  const arabic = join(workDir, 'تقارير الربع الأول 2026');
  await mkdir(workDir, { recursive: true });
  await rename(await newWorkspace('close-arabic'), arabic);
  const profile = await newProfile('close-switch-profile', { defaultWorkspace: first, recentWorkspaces: [first, second, arabic] });
  const app = await launchApp({ profile });
  try {
    await workspacePage(app);
    await waitForOpen(first);
    await stubNative(app, { openDialog: { canceled: false, filePaths: [second] } });
    await close(app);
    let page = await picker(app);
    await expect(page.locator('ul.recent .open').first()).toBeFocused();
    await page.keyboard.press('Enter');
    await workspacePage(app);
    await waitForOpen(first);

    await close(app);
    page = await picker(app);
    await page.getByRole('button', { name: /Open existing workspace/ }).click();
    await workspacePage(app);
    await waitForOpen(second);
    expect((await readConfig(profile)).lastWorkspace).toBe(second);
    await absent(join(first, '.opendoc', 'desktop.json'));
    expect((await desktopRecord(second)).pid).toBe(app.process().pid);

    // The list the picker shows again: the workspace closed now is the one focused, wherever it is in the list.
    await close(app);
    page = await picker(app);
    await expect(page.locator('ul.recent .open').first()).toBeFocused();
    await expect(page.locator('ul.recent .name').last()).toHaveText('تقارير الربع الأول 2026');
    await page.goto(`app://shell/picker.html?closed=${encodeURIComponent(arabic)}`);
    await expect(page.locator('ul.recent .open').last()).toBeFocused();
    await page.screenshot({ path: test.info().outputPath('picker-closed.png') });
  } finally { await app.close(); }
});

// Close Workspace, then the next thing while the service is still being stopped: Quit as soon as the window has gone,
// or a workspace from Open Recent a moment later.
const closeThen = (app, then) => app.evaluate(({ Menu, BrowserWindow, app: electron }, what) => {
  const file = Menu.getApplicationMenu().items.find(entry => entry.label === 'File').submenu.items;
  BrowserWindow.getAllWindows()[0].once('closed', () => {
    if (what === 'quit') electron.quit();
    else setTimeout(() => file.find(entry => entry.label === 'Open Recent').submenu.items.find(entry => entry.label.includes(what)).click(), 300);
  });
  file.find(entry => entry.label === 'Close Workspace').click();
}, then);

test('quitting right behind Close Workspace still closes it', async () => {
  const workspace = await newWorkspace('close-quit');
  const profile = await newProfile('close-quit-profile', { defaultWorkspace: workspace });
  const app = await launchApp({ profile });
  await workspacePage(app);
  await waitForOpen(workspace);
  const service = hostPid(app);
  const child = app.process();
  await closeThen(app, 'quit').catch(() => {}); // the app may be gone before it answers
  expect(await waitForExit(child, 60_000)).toBe(true);
  expect((await readConfig(profile)).lastWorkspace).toBeNull();
  await absent(join(workspace, '.opendoc', 'desktop.json'));
  expect(processAlive(service)).toBe(false);
});

for (const same of [true, false]) {
  test(`${same ? 'the same' : 'another'} workspace opened while a stuck service is still being stopped is the only window, and opens next time`, async () => {
    const first = await newWorkspace(same ? 'close-reopen' : 'close-stuck');
    const second = await newWorkspace(same ? 'close-reopen-other' : 'close-stuck-other');
    const wanted = same ? first : second;
    const profile = await newProfile(same ? 'close-reopen-profile' : 'close-stuck-profile', { defaultWorkspace: first, recentWorkspaces: [first, second] });
    const app = await launchApp({ profile });
    try {
      await workspacePage(app);
      await waitForOpen(first);
      await stubNative(app);
      const service = hostPid(app);
      process.kill(service, 'SIGSTOP'); // it answers nothing until the app gives up on it and ends it
      await closeThen(app, wanted);
      await waitFor(() => !processAlive(service), { timeout: 30_000, what: 'the stuck service to be ended' });
      await workspacePage(app);
      await waitForOpen(wanted);
      await waitFor(async () => (await windowCount(app)) === 1, { what: 'one window' });
      expect((await nativeCalls(app)).messages).toEqual([]);
      expect((await readConfig(profile)).lastWorkspace).toBe(wanted);
      expect((await desktopRecord(wanted)).pid).toBe(app.process().pid);
    } finally { await app.close(); }
  });
}

test('with an unsaved edit it asks first: Stay keeps everything, Leave closes', async () => {
  const workspace = await newWorkspace('close-draft');
  const profile = await newProfile('close-draft-profile', { defaultWorkspace: workspace });
  const app = await launchApp({ profile });
  try {
    const page = await workspacePage(app);
    await waitForOpen(workspace);
    await stubNative(app, { messageChoice: 'Stay' });
    await editText(page);
    const service = hostPid(app);
    const asked = async () => (await nativeCalls(app)).messages.filter(options => options.title === 'Leave OpenDoc?').length;
    await close(app, 2); // a second press while the question is up asks once
    await waitFor(async () => (await asked()) >= 1, { what: 'the Leave/Stay dialog' });
    await new Promise(accept => setTimeout(accept, 500));
    expect(await asked()).toBe(1);
    expect(await windowCount(app)).toBe(1);
    expect(isWorkspaceUrl(page.url())).toBe(true);
    expect(await page.evaluate(() => fetch('/api/session').then(response => response.ok))).toBe(true);
    expect((await readConfig(profile)).lastWorkspace).toBe(workspace);
    expect((await desktopRecord(workspace)).pid).toBe(app.process().pid);

    await setNative(app, { messageChoice: 'Leave' });
    await close(app);
    await picker(app);
    expect(await asked()).toBe(2);
    await released(workspace, service);
    expect((await readConfig(profile)).lastWorkspace).toBeNull();
  } finally {
    await setNative(app, { messageChoice: 'Leave' }).catch(() => {}); // a failure above must not leave a draft that holds the app open
    await app.close();
  }
});

test('a comment and a brief that were closed and not sent wait for their workspace, and no other one shows them', async () => {
  const [first, second] = [await newWorkspace('close-words'), await newWorkspace('close-words-other')];
  const app = await launchApp({ profile: await newProfile('close-words-profile', { defaultWorkspace: first, recentWorkspaces: [first, second] }) });
  const open = async root => {
    const page = await workspacePage(app);
    await waitForOpen(root);
    await page.getByText('Welcome to OpenDoc').first().click();
    await page.locator('button[data-text-target][aria-label^="Paragraph: Bring your idea"]').first().click({ timeout: 180_000 });
    await page.getByRole('button', { name: 'Comment on selection' }).click();
    const comment = page.getByRole('textbox', { name: 'Comment' }), brief = page.locator('#create-brief');
    const newDocument = async () => {
      await page.getByRole('button', { name: 'Close comment composer' }).click();
      await app.evaluate(({ Menu }) => { Menu.getApplicationMenu().items.find(entry => entry.label === 'File').submenu.items.find(entry => entry.label === 'New Document…').click(); });
      await expect(brief).toBeVisible();
    };
    return { page, comment, brief, newDocument };
  };
  const next = async index => { await close(app); await (await picker(app)).locator('ul.recent .open').nth(index).click(); };
  try {
    await stubNative(app);
    const { page, comment, brief, newDocument } = await open(first);
    await comment.fill('Say who it is for.');
    await newDocument();
    await brief.fill('Two pages for the board');
    await page.keyboard.press('Escape');

    await next(1);
    const other = await open(second);
    await expect(other.comment).toHaveValue('');
    await other.newDocument();
    await expect(other.brief).toHaveValue('');
    await other.page.keyboard.press('Escape');

    await next(1); // the one that was open last comes first in the list
    const back = await open(first);
    await expect(back.comment).toHaveValue('Say who it is for.');
    await back.newDocument();
    await expect(back.brief).toHaveValue('Two pages for the board');
    expect((await nativeCalls(app)).messages).toEqual([]);
  } finally { await app.close(); }
});

test('the page\u2019s own question, for an edit that it could not store, answered with Leave after a while: the picker comes all the same', async () => {
  const workspace = await newWorkspace('close-prompt');
  const app = await launchApp({ profile: await newProfile('close-prompt-profile', { defaultWorkspace: workspace }) });
  try {
    const page = await workspacePage(app);
    await waitForOpen(workspace);
    await page.locator('body').click({ position: { x: 2, y: 2 } }); // Chromium lets a page ask only after a click
    await page.evaluate(() => window.addEventListener('beforeunload', event => event.preventDefault()));
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => { for (const until = Date.now() + 2500; Date.now() < until;); return 0; }; });
    await close(app);
    await picker(app);
  } finally { await app.close(); }
});

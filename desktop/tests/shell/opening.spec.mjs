// What is on screen while the app starts and its workspace is not there yet: the workspace's own window, which says what takes the
// time, and the workspace in that same window after. What takes long is held back here until the test lets go of it (support/hold.mjs).
import { expect, test } from '@playwright/test';
import { lstat, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { launchApp, nativeCalls, newHome, newProfile, newWorkspace, readConfig, setNative, stubNative } from './support/app.mjs';
import { isWorkspaceUrl, libraryReady, readJson, slow, waitFor, waitForExit, waitForOpen } from './support/helpers.mjs';
import { newHold } from './support/hold.mjs';
import { runtimeDir } from './support/paths.mjs';
import { waitForNoElectron } from './support/processes.mjs';

const exists = path => lstat(path).then(() => true, () => false);
const isOpening = page => page.url().startsWith('app://shell/opening.html');
const windowAt = (app, name) => app.windows().find(page => page.url().startsWith(`app://shell/${name}`));
/** The windows that are on screen, by number: the same number is the same window. */
const onScreen = app => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(window => window.isVisible()).map(window => window.id));
const heading = (page, words) => expect(page.getByRole('heading', { name: words })).toBeVisible(slow);

/** The app with `workspace` as the one of last time. An AppImage: it copies its runtime first. */
async function launch(workspace, held, { appImage = false, ...config } = {}) {
  const home = newHome('opening-home');
  const profile = await newProfile('opening-profile', { ...(workspace ? { defaultWorkspace: workspace, recentWorkspaces: [workspace] } : {}), ...config });
  const app = await launchApp({ profile, args: held.args, env: { HOME: home, ...held.env, ...(appImage ? { APPIMAGE: join(home, 'no-such.AppImage') } : {}) } });
  app.opened = new Set(app.windows().map(page => page.url()));
  app.on('window', page => { app.opened.add(page.url()); page.on('framenavigated', () => app.opened.add(page.url())); });
  return app;
}

test('an AppImage after an update: the window is there at once and says what it waits for, and the workspace goes on in it', async () => {
  const workspace = await newWorkspace('قسم-opening');
  const held = newHold();
  held.hold('copy', runtimeDir);
  const app = await launch(workspace, held, { appImage: true });
  try {
    const page = await app.firstWindow();
    await waitFor(() => isOpening(page), { what: 'the window before its workspace' });
    await heading(page, new RegExp(`^Opening .*${basename(workspace)}.*…$`));
    await expect(page.getByText('Setting up this version of OpenDoc. This happens once after an update.')).toBeVisible();
    await expect(page.getByRole('button')).toHaveCount(0); // nothing to choose while it says what it does
    const window = await onScreen(app);
    expect(window).toHaveLength(1);
    expect(await exists(join(workspace, '.opendoc', 'update.lock'))).toBe(false); // the workspace waits, untouched

    held.let('copy');
    await libraryReady(page);
    expect(isWorkspaceUrl(page.url())).toBe(true);
    await waitForOpen(workspace);
    expect(await onScreen(app)).toEqual(window);
    // The page that was there before is not a step back from the workspace (a mouse's Back button).
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.navigationHistory.canGoBack())).toBe(false);
    expect(app.consoleProblems).toEqual([]);
  } finally { await app.close(); }
});

test('an ordinary start: the window comes without a word, and the workspace is in it', async () => {
  const workspace = await newWorkspace('opening-plain');
  const app = await launch(workspace, newHold());
  try {
    const page = await app.firstWindow();
    await libraryReady(page);
    expect(app.windows()).toHaveLength(1);
    expect([...app.opened].filter(url => !isWorkspaceUrl(url) && !url.startsWith('app://shell/opening.html') && url !== 'about:blank' && url !== '')).toEqual([]);
  } finally { await app.close(); }
});

test('a workspace saved under a link: it still goes on in the first window', async () => {
  const workspace = await newWorkspace('opening-real');
  const link = join(newHome('opening-links'), 'moved');
  await symlink(workspace, link);
  const held = newHold();
  held.hold('copy', runtimeDir);
  const app = await launch(link, held, { appImage: true });
  try {
    const page = await app.firstWindow();
    await heading(page, new RegExp(basename(workspace)));
    const window = await onScreen(app);
    held.let('copy');
    await libraryReady(page);
    await waitForOpen(workspace);
    expect(await onScreen(app)).toEqual(window);
    expect(await readConfig(app.profile)).toMatchObject({ lastWorkspace: workspace });
  } finally { held.let('copy'); await app.close(); }
});

test('a disk that does not answer: after a while there is a way out to the other workspaces', async () => {
  const workspace = await newWorkspace('opening-gone');
  const other = await newWorkspace('opening-other');
  const held = newHold();
  held.hold('look', workspace);
  const app = await launch(workspace, held, { recentWorkspaces: [workspace, other] });
  try {
    const page = await app.firstWindow();
    await heading(page, new RegExp(basename(workspace)));
    await expect(page.getByText('This is taking longer than usual.')).toBeVisible({ timeout: 25_000 });
    await page.getByRole('button', { name: 'Choose another workspace' }).click();

    const picker = await waitFor(() => windowAt(app, 'picker.html'), { what: 'the picker' });
    await waitFor(() => !windowAt(app, 'opening.html'), { what: 'the first window to go' });
    await expect(picker.getByText(`${workspace} (not answering)`)).toBeVisible();
    await expect(picker.locator('#message')).toBeEmpty(); // the user's own choice is not an error
    await picker.getByRole('button', { name: new RegExp(`^${basename(other)}`) }).click();
    await waitForOpen(other);
    held.let('look'); // the disk is back: what was given up stays given up
    await libraryReady(await waitFor(() => app.windows().find(item => isWorkspaceUrl(item.url())), { what: 'the other workspace' }));
    expect(await exists(join(workspace, '.opendoc', 'desktop.json'))).toBe(false);
    expect(app.windows()).toHaveLength(1);
  } finally { await app.close(); }
});

test('another workspace chosen in the menu meanwhile stays, also when the disk answers after all', async () => {
  const workspace = await newWorkspace('opening-late');
  const other = await newWorkspace('opening-chosen');
  const held = newHold();
  held.hold('look', workspace);
  const app = await launch(workspace, held, { recentWorkspaces: [workspace, other] });
  try {
    await heading(await app.firstWindow(), new RegExp(basename(workspace)));
    await app.evaluate(({ Menu }, name) => {
      const file = Menu.getApplicationMenu().items.find(item => item.label === 'File').submenu;
      file.items.find(item => item.label === 'Open Recent').submenu.items.find(item => item.label.includes(name)).click();
    }, basename(other));
    await waitForOpen(other);
    await libraryReady(await waitFor(() => app.windows().find(item => isWorkspaceUrl(item.url())), { what: 'the chosen workspace' }));
    await waitFor(() => app.windows().length === 1, { what: 'the first window to go' });
    const window = await onScreen(app);
    held.let('look');
    await new Promise(accept => setTimeout(accept, 2500));
    expect(await onScreen(app)).toEqual(window);
    expect(app.windows()).toHaveLength(1);
    expect(await exists(join(other, '.opendoc', 'desktop.json'))).toBe(true);
    expect(await exists(join(workspace, '.opendoc', 'desktop.json'))).toBe(false);
  } finally { await app.close(); }
});

/** File > New Workspace, with `target` as the folder the user picks. */
async function newFromMenu(app, target) {
  await setNative(app, { openDialog: { canceled: false, filePaths: [target] } });
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find(item => item.label === 'File').submenu.items.find(item => item.label === 'New Workspace…').click());
}

test('a new workspace made in the menu meanwhile stays, also when the disk answers before it is ready', async () => {
  const workspace = await newWorkspace('opening-behind');
  const target = join(newHome('opening-new'), 'made');
  const held = newHold();
  held.hold('look', workspace);
  const app = await launch(workspace, held);
  try {
    await stubNative(app);
    const page = await app.firstWindow();
    await heading(page, new RegExp(basename(workspace)));
    await newFromMenu(app, target);
    await expect(page.getByText(`Creating the workspace in`)).toBeVisible(slow);
    held.let('look');
    await waitForOpen(target);
    await libraryReady(await waitFor(() => app.windows().find(item => isWorkspaceUrl(item.url())), { what: 'the new workspace' }));
    await waitFor(() => app.windows().length === 1, { what: 'the first window to go' });
    expect(await readConfig(app.profile)).toMatchObject({ lastWorkspace: target });
    expect(await exists(join(workspace, '.opendoc', 'desktop.json'))).toBe(false);
  } finally { held.let('look'); await app.close(); }
});

test('a new workspace is refused while another one is being opened, before its folder is made', async () => {
  const workspace = await newWorkspace('opening-busy');
  const target = join(newHome('opening-refused'), 'made');
  const held = newHold();
  held.hold('copy', runtimeDir);
  const app = await launch(workspace, held, { appImage: true });
  try {
    await stubNative(app);
    const page = await app.firstWindow();
    await expect(page.getByText('Setting up this version of OpenDoc.')).toBeVisible(slow);
    await newFromMenu(app, target);
    const said = async () => (await nativeCalls(app)).messages.find(options => options.title === 'Could not create the workspace');
    await waitFor(async () => Boolean(await said()), { what: 'the refusal' });
    expect((await said()).message).toBe('Another workspace is opening. Wait a moment.');
    held.let('copy');
    await libraryReady(page);
    expect(await exists(target)).toBe(false);
  } finally { held.let('copy'); await app.close(); }
});

test('closing the window while the workspace is being opened ends the app and leaves nothing behind', async () => {
  const workspace = await newWorkspace('opening-closed');
  const held = newHold();
  held.hold('copy', runtimeDir);
  const app = await launch(workspace, held, { appImage: true });
  const child = app.process();
  try {
    await heading(await app.firstWindow(), new RegExp(basename(workspace)));
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); }).catch(() => {});
    expect(await waitForExit(child, 15_000)).toBe(true);
    expect(await waitForNoElectron(5000)).toEqual([]);
    for (const name of ['update.lock', 'desktop.json']) expect(await exists(join(workspace, '.opendoc', name))).toBe(false);
    expect([...app.opened].some(url => url.includes('picker.html'))).toBe(false);
    expect(await readConfig(app.profile)).toMatchObject({ defaultWorkspace: workspace }); // the next start opens it
  } finally { held.let('copy'); await app.close().catch(() => {}); }
});

test('an upgrade at launch: the question belongs to the window that is on screen, and that window tells the steps', async () => {
  const workspace = await newWorkspace('opening-old');
  const manifest = join(workspace, 'package.json');
  await writeFile(manifest, (await readFile(manifest, 'utf8')).replace(/(npm:@ryanyahya\/opendoc@)[\d.]+/, '$10.5.0'));
  const held = newHold();
  held.hold('copy', runtimeDir);
  const app = await launch(workspace, held, { appImage: true });
  try {
    const page = await app.firstWindow();
    await heading(page, new RegExp(basename(workspace)));
    const window = await onScreen(app);
    await stubNative(app);
    // The question stays open until the test answers it.
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (...args) => new Promise(accept => { globalThis.__asked = { title: args.at(-1).title, over: args.length > 1 ? args[0].id : null, onScreen: args.length > 1 && args[0].isVisible() }; globalThis.__answer = accept; });
    });
    held.let('copy');
    const question = await waitFor(() => app.evaluate(() => globalThis.__asked ?? null), { timeout: 60_000, what: 'the question' });
    expect(question).toEqual({ title: 'Upgrade this workspace?', over: window[0], onScreen: true });
    await expect(page.getByText('Waiting for your answer.')).toBeVisible();

    held.hold('copy', workspace); // the backup waits
    await app.evaluate(() => { globalThis.__answer({ response: 0, checkboxChecked: false }); });
    await heading(page, `Upgrading ${basename(workspace)}`);
    await expect(page.getByText('Backing up the workspace…')).toBeVisible();
    held.let('copy');
    await libraryReady(page);
    await waitForOpen(workspace);
    expect(await onScreen(app)).toEqual(window);
    expect([...app.opened].some(url => url.includes('status.html'))).toBe(false); // no second window for the steps
    expect((await readJson(manifest)).dependencies.opendoc).toContain('@0.6.1');
    expect(await readdir(join(app.dataFolder, 'backups'))).toHaveLength(1);
  } finally { await app.close(); }
});

test('an AppImage\'s first start: the picker is there at once, and what is chosen waits for the runtime', async () => {
  const workspace = await newWorkspace('opening-first');
  const held = newHold();
  held.hold('copy', runtimeDir);
  const app = await launch(null, held, { appImage: true });
  try {
    const picker = await app.firstWindow();
    expect(picker.url()).toBe('app://shell/picker.html');
    await expect(picker.getByRole('heading', { name: 'Welcome to OpenDoc Desktop' })).toBeVisible();
    await stubNative(app, { openDialog: { canceled: true, filePaths: [] } });
    await picker.getByRole('button', { name: /Open existing workspace/ }).click();
    await expect(picker.locator('#message')).toBeEmpty();
    await setNative(app, { openDialog: { canceled: false, filePaths: [workspace] } });
    await picker.getByRole('button', { name: /Open existing workspace/ }).click();
    await expect(picker.locator('#message')).toContainText('Opening the workspace…');
    expect(await exists(join(workspace, '.opendoc', 'update.lock'))).toBe(false);
    held.let('copy');
    await waitForOpen(workspace);
    await libraryReady(await waitFor(() => app.windows().find(item => isWorkspaceUrl(item.url())), { what: 'the workspace' }));
  } finally { await app.close(); }
});

// A deb, rpm or pacman install end to end in the real app: the update downloads in the background, "Restart to Update" closes the
// workspace and runs one pkexec call (a fake one on PATH, with fake package tools), and the app restarts. While that runs there is one
// small window and nothing else of the app. A cancelled prompt brings the workspace back and keeps the download, a corrupted download is
// refused. Also "what changed", shown once.
import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createBackup } from '../../../src/main/workspace/backup.mjs';
import { newWorkspace, readConfig, spawnApp } from '../support/app.mjs';
import { hostPid, libraryReady, slow, waitFor, waitForExit } from '../support/helpers.mjs';
import { newHold } from '../support/hold.mjs';
import { unpackedDir, workDir } from '../support/paths.mjs';
import { commandLine, processAlive, processTree } from '../support/processes.mjs';
import { fakeTools, testReleaseKey } from '../support/updater.mjs';
import { fakePackage, publish, sha512, startFeed } from './support/feed.mjs';
import { clickItem, menuLabels, updaterApp } from './support/launch.mjs';

// The tests' runtime is build 7 (global-setup.mjs), so the feed offers build 8.
const deb = { name: 'opendoc-desktop_0.6.1-8_amd64.deb', bytes: fakePackage(120_000) };
const ready = 'A new version is ready: 0.6.1, build 8';
const edits = 'You have text edits that are not saved.';
// The release key of these runs: a throwaway one. The stand-in resources folder holds its public half where the app looks for the release
// key, and the feed serves a .sig made with the private half for each file, as a release does.
const key = testReleaseKey();
const resources = { 'package-type': 'deb', 'updater/release-key.pem': key.publicPem };
const exited = (app, milliseconds) => waitForExit(app.process(), milliseconds);
// A runtime that a fake installer may change: the one of the unpacked app that global-setup.mjs makes for this part of the run alone.
const runtime = join(unpackedDir, 'resources', 'runtime');

const statusPage = 'app://shell/status.html';
/** The addresses of all windows of the app. */
const windows = app => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => window.webContents.getURL()));
const pageAt = (app, address) => waitFor(() => app.windows().find(page => page.url().startsWith(address)), { timeout: 120_000, what: `the window with ${address}` });
/** The window that waits for the installer, once it is the only one. */
const waitingWindow = async app => {
  await waitFor(async () => (await windows(app)).join() === statusPage, { what: 'the waiting window, and no other' });
  return pageAt(app, statusPage);
};
/** The workspace's window, once its documents are drawn. */
const workspaceWindow = async app => {
  const page = await pageAt(app, 'app://opendoc/');
  await libraryReady(page);
  return page;
};
const offered = app => waitFor(async () => (await menuLabels(app, ['Help'])).includes('Restart to Update'), { what: 'the Restart to Update menu item' });
const restartToUpdate = async app => { await offered(app); await clickItem(app, ['Help', 'Restart to Update']); };
const openSettings = async app => { await clickItem(app, ['Edit', 'Settings…']); return pageAt(app, 'app://shell/settings.html'); };
const messages = async run => (await run.dialogs()).map(dialog => dialog.message);

/** Change a word of the welcome document. The edit is not saved. */
async function edit(page) {
  await page.getByText('Welcome to OpenDoc').first().click();
  await page.waitForSelector('canvas', { state: 'attached' });
  await page.locator('button[data-text-target][aria-label^="Paragraph: A local place"]').first().click({ timeout: 180_000 });
  await page.getByRole('button', { name: 'Edit selected text' }).click();
  const field = page.getByLabel('Text correction');
  await field.fill((await field.inputValue()).replace('A local place', 'A tiny local place'));
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => Object.keys(sessionStorage).some(name => name.startsWith('opendoc:text-draft:')))).toBe(true);
}

/** The field of a comment on a paragraph of the welcome document, which has to be open. */
async function commentField(page) {
  await page.locator('button[data-text-target][aria-label^="Paragraph: Bring your idea"]').first().click(slow);
  await page.getByRole('button', { name: 'Comment on selection' }).click();
  return page.getByLabel('Comment', { exact: true });
}
/** The brief in New Document. */
async function briefField(app, page) {
  await clickItem(app, ['File', 'New Document…']);
  await expect(page.locator('#create-brief')).toBeVisible();
  return page.locator('#create-brief');
}
/** Type both, and close them without sending. */
async function typeBoth(app, page, comment, brief) {
  await (await commentField(page)).fill(comment);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await (await briefField(app, page)).fill(brief);
  await page.keyboard.press('Escape');
  await expect(page.locator('#create-brief')).toHaveCount(0);
}

test.describe('a package install updates through one pkexec call', () => {
  let feed;
  let tools;

  test.beforeEach(async () => {
    feed = await startFeed(join(workDir, `feed-packages-${Date.now()}`));
    tools = await fakeTools(['pkexec', 'dpkg', 'apt-get']);
  });
  test.afterEach(async () => { await feed?.stop(); });

  test('download, Later, then Restart to Update: one prompt, the checked copy is installed, the app relaunches', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const run = await updaterApp({ config: { updateFeed: feed.url }, resources, path: [tools.bin], answers: [[ready, 'Later']] });
    try {
      await run.app.firstWindow();
      const offer = await run.waitForDialog(ready);
      expect(offer.buttons).toEqual(['Restart to Update', 'Later']);
      await waitFor(async () => (await menuLabels(run.app, ['Help'])).includes('Restart to Update'), { what: 'the Restart to Update menu item' });

      // Nothing was installed while the offer was pending, and the download is in the app's cache folder.
      expect(await tools.calls('pkexec')).toEqual([]);
      expect(await readdir(join(run.updaterCache, 'pending'))).toEqual(expect.arrayContaining([deb.name, `${deb.name}.ed25519.sig`]));

      await clickItem(run.app, ['Help', 'Restart to Update']);
      expect(await exited(run.app, 60_000)).toBe(true);
      expect(await run.relaunched()).toBe(true);
      // The installer and update-info.json are deleted once the install succeeded (a 144 MB package is not left in the cache).
      expect(await readdir(join(run.updaterCache, 'pending')).catch(() => [])).toEqual([]);

      const [call] = await tools.calls('pkexec');
      expect(await tools.calls('pkexec')).toHaveLength(1);
      expect(call.slice(0, 3)).toEqual(['--disable-internal-agent', '/bin/sh', '-c']);
      expect(call.slice(4, 5)).toEqual(['opendoc-desktop-update']);
      expect(call[5]).toBe(join(run.updaterCache, 'pending', deb.name));
      expect(call[6]).toBe(Buffer.from(sha512(deb.bytes), 'base64').toString('hex'));
      expect(call[7]).toBe('deb');
      expect(call[8]).toBe(join(run.updaterCache, 'pending', `${deb.name}.ed25519.sig`));
      expect(call).toHaveLength(9);
      // The script carries the stand-in release key, and the key the checks use is not an argument.
      expect(call[3]).toContain(key.publicPem.trimEnd());
      const [apt] = await tools.calls('apt-get');
      expect(apt[0]).toBe('install');
      expect(apt.at(-1)).toMatch(/\/update\.deb$/);
      expect(apt.at(-1)).not.toBe(call[5]);
      expect(await tools.calls('dpkg')).toEqual([]);

      // Only the metadata and the one file were asked for, and the dialogs were the offer and nothing else.
      const asked = (await feed.requests()).map(request => request.path.split('?')[0]);
      expect(asked).toEqual(['/generic/latest-linux.yml', `/generic/${deb.name}`, `/generic/${deb.name}.sig`]);
      expect((await run.dialogs()).map(dialog => dialog.message)).toEqual([ready]);
    } finally { await run.app.close().catch(() => {}); }
  });

  /** An installer that changes files of the runtime until end(), as a package manager does. started(): it is at it. */
  const slowInstaller = async () => {
    const started = join(tools.folder, 'started'), ended = join(tools.folder, 'ended');
    await writeFile(join(tools.bin, 'apt-get'), `#!/bin/sh
cd '${join(runtime, 'node_modules', 'opendoc')}' || exit 1
: > '${started}'
n=0
while [ ! -e '${ended}' ] && [ $n -lt 400 ]; do
  /usr/bin/touch package.json src/server/service.ts src/server/render.ts src/server/worker.ts
  sleep 0.2
  n=$((n + 1))
done
`);
    return { started: () => waitFor(() => existsSync(started), { what: 'the installer' }), end: () => writeFile(ended, '') };
  };

  /** A pkexec whose question for the password nobody answers. asked(): how many times it ran. running(): whether one still does. */
  const unanswered = async () => {
    const file = join(tools.folder, 'questions');
    await writeFile(join(tools.bin, 'pkexec'), `#!/bin/sh\necho $$ >> '${file}'\nexec sleep 120\n`);
    const pids = async () => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(Number);
    return { asked: async () => (await pids()).length, running: async () => (await pids()).some(processAlive) };
  };

  const quit = app => app.evaluate(({ app }) => { setImmediate(() => app.quit()); });

  test('while the files are replaced nothing runs from them: the workspace is closed, a small window waits, and the app restarts by itself', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const installer = await slowInstaller();
    const workspace = await newWorkspace('updater-closed');
    const run = await updaterApp({ config: { updateFeed: feed.url, lastWorkspace: workspace }, resources, path: [tools.bin], env: { OPENDOC_DESKTOP_RUNTIME: runtime }, answers: [[ready, 'Later']] });
    /** The app's processes that run from the runtime's files: the service, and the workers that draw a document. */
    const running = () => [...processTree(run.app.process().pid)].map(commandLine).filter(line => line.some(argument => argument.includes(runtime)));
    try {
      const page = await run.app.firstWindow();
      await libraryReady(page);
      await page.getByText('Welcome to OpenDoc').first().click();
      await page.waitForSelector('canvas', { state: 'attached' });
      expect(running()).not.toEqual([]);

      await restartToUpdate(run.app);
      await installer.started();
      for (let round = 0; round < 20; round++) {
        expect(running()).toEqual([]);
        await new Promise(accept => setTimeout(accept, 100));
      }
      const waiting = await waitingWindow(run.app);
      await expect(waiting.getByRole('heading')).toHaveText('Installing the update');
      await expect(waiting.locator('#lede')).toHaveText('OpenDoc Desktop restarts by itself when it is done.');
      await expect(waiting.getByRole('status')).toHaveText('Enter your password when your system asks for it.');
      // Nothing opens another one: not the menu, and not a second start.
      expect([await menuLabels(run.app), await menuLabels(run.app, ['File'])]).toEqual([['File'], ['Quit']]);
      const second = spawnApp({ profile: run.profile });
      second.stdout.resume(); second.stderr.resume();
      expect(await waitForExit(second, 60_000)).toBe(true);
      expect(await windows(run.app)).toEqual([statusPage]);

      await installer.end();
      expect(await exited(run.app, 60_000)).toBe(true);
      expect(await run.relaunched()).toBe(true);
      expect(await tools.calls('pkexec')).toHaveLength(1);
      expect(await messages(run)).toEqual([ready]);
      expect((await readConfig(run.profile)).lastWorkspace).toBe(workspace); // which the new version opens
    } finally { await installer.end(); await run.app.close().catch(() => {}); }
  });

  test('once the password is given nothing can be cancelled: Cancel goes, closing and quitting wait, and the app restarts', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const installer = await slowInstaller();
    const run = await updaterApp({ config: { updateFeed: feed.url }, resources, path: [tools.bin], answers: [[ready, 'Later']] });
    try {
      await run.app.firstWindow();
      await restartToUpdate(run.app);
      await installer.started();
      const waiting = await waitingWindow(run.app);
      const cancel = waiting.getByRole('button', { name: 'Cancel' });
      await expect(cancel).toBeVisible();
      // What the system answers for a process that has become root's. The installer here stays the user's.
      await run.app.evaluate(() => { process.getBuiltinModule('node:child_process').ChildProcess.prototype.kill = () => false; });
      await expect(cancel).toBeHidden();
      await expect(waiting.getByRole('status')).toHaveText('This can take a minute.');
      await run.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
      await quit(run.app);
      expect(await exited(run.app, 1500)).toBe(false);
      expect(await windows(run.app)).toEqual([statusPage]);
      await installer.end();
      expect(await exited(run.app, 60_000)).toBe(true);
      expect(await run.relaunched()).toBe(true);
      expect(await messages(run)).toEqual([ready]);
    } finally { await installer.end(); await run.app.close().catch(() => {}); }
  });

  test('a question for the password that nobody answers: Cancel, and closing the window, end it and bring the workspace back', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const pkexec = await unanswered();
    const run = await updaterApp({ config: { updateFeed: feed.url, defaultWorkspace: await newWorkspace('updater-cancel') }, resources, path: [tools.bin], answers: [[ready, 'Later']] });
    try {
      await libraryReady(await run.app.firstWindow());
      const ways = [page => page.getByRole('button', { name: 'Cancel' }).click(), page => page.keyboard.press('Escape'), () => run.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); })];
      for (const [index, giveUp] of ways.entries()) {
        await restartToUpdate(run.app);
        await waitFor(async () => await pkexec.asked() === index + 1, { what: 'the question for the password' });
        await giveUp(await waitingWindow(run.app));
        await waitFor(async () => (await messages(run)).length === index + 2, { timeout: 120_000, what: 'the message' });
        expect((await messages(run)).at(-1)).toBe('Update cancelled');
        expect(await pkexec.running()).toBe(false);
        await workspaceWindow(run.app);
        expect(await windows(run.app)).toHaveLength(1);
      }
      expect(await run.relaunched()).toBe(false);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('closing the small window while the workspace opens again ends the app: it was the only window', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const pkexec = await unanswered();
    const workspace = await newWorkspace('updater-back-closed');
    const hold = newHold();
    const run = await updaterApp({ config: { updateFeed: feed.url, defaultWorkspace: workspace }, resources, path: [tools.bin], args: hold.args, env: hold.env, answers: [[ready, 'Later']] });
    try {
      await libraryReady(await run.app.firstWindow());
      await restartToUpdate(run.app);
      await waitFor(async () => await pkexec.asked() === 1, { what: 'the question for the password' });
      const waiting = await waitingWindow(run.app);
      hold.hold('look', workspace); // the workspace opens for as long as the test lasts
      await waiting.getByRole('button', { name: 'Cancel' }).click();
      await expect(waiting.getByText('Opening the workspace…')).toBeVisible();
      await run.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); }).catch(() => {});
      expect(await exited(run.app, 30_000)).toBe(true);
      expect(await messages(run)).toEqual([ready]);
      for (const name of ['update.lock', 'desktop.json']) expect(existsSync(join(workspace, '.opendoc', name))).toBe(false);
    } finally { hold.let('look'); await run.app.close().catch(() => {}); }
  });

  test('a quit while the password is asked for ends the question and the app', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const pkexec = await unanswered();
    const run = await updaterApp({ config: { updateFeed: feed.url }, resources, path: [tools.bin], answers: [[ready, 'Later']] });
    try {
      await run.app.firstWindow();
      await restartToUpdate(run.app);
      await waitFor(async () => await pkexec.asked() === 1, { what: 'the question for the password' });
      await quit(run.app);
      expect(await exited(run.app, 60_000)).toBe(true);
      expect(await pkexec.running()).toBe(false);
      expect(await run.relaunched()).toBe(false);
      expect(await messages(run)).toEqual([ready]);
    } finally { await run.app.close().catch(() => {}); }
  });

  /** An app with an unsaved text edit and a downloaded update, "Later" answered, and every Leave or Stay answered with `answer`. */
  const unsaved = async answer => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const run = await updaterApp({ config: { updateFeed: feed.url, defaultWorkspace: await newWorkspace('updater-unsaved') }, resources, path: [tools.bin], answers: [[ready, 'Later'], [edits, answer]] });
    const page = await run.app.firstWindow();
    await libraryReady(page);
    await run.waitForDialog(ready);
    await edit(page);
    return { run, page };
  };

  /** Choose Restart to Update, and keep the answer to Leave or Stay back until the function this resolves to is called (or 20 seconds: a failed test ends too). */
  const restartAndAsk = async app => {
    await app.evaluate(({ dialog }) => {
      const answer = dialog.showMessageBox;
      dialog.showMessageBox = async (...args) => { dialog.showMessageBox = answer; const given = await answer(...args); await new Promise(accept => { globalThis.__answer = accept; setTimeout(accept, 20_000); }); return given; };
    });
    await restartToUpdate(app);
    await waitFor(() => app.evaluate(() => Boolean(globalThis.__answer)), { what: 'the question' });
    return () => app.evaluate(() => { globalThis.__answer(); });
  };

  test('unsaved words, then Leave: only then the update is installed, and the app relaunches', async () => {
    const { run } = await unsaved('Leave');
    try {
      const answer = await restartAndAsk(run.app);
      const before = await tools.calls('pkexec');
      await answer();
      expect(before).toEqual([]);
      expect(await exited(run.app, 60_000)).toBe(true);
      expect(await run.relaunched()).toBe(true);
      expect(await tools.calls('pkexec')).toHaveLength(1);
      expect(await messages(run)).toEqual([ready, edits]);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('unsaved words, then Stay: no password is asked and nothing is said, the update stays on offer, and a later quit does not start the app again', async () => {
    const { run, page } = await unsaved('Stay');
    try {
      const service = hostPid(run.app);
      await restartToUpdate(run.app);
      await run.waitForDialog(edits);
      expect(await exited(run.app, 3000)).toBe(false);
      expect(await tools.calls('pkexec')).toEqual([]);
      expect(await messages(run)).toEqual([ready, edits]);
      expect(hostPid(run.app)).toBe(service);
      await expect(page.getByText('1 unsaved change').first()).toBeVisible();
      await offered(run.app);
      await expect((await openSettings(run.app)).getByRole('button', { name: 'Restart to update' })).toBeVisible();
      await run.setAnswers([[edits, 'Leave']]);
      await quit(run.app);
      expect(await exited(run.app, 60_000)).toBe(true);
      expect(await run.relaunched()).toBe(false);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('what is chosen between the click and the waiting window does not run beside the installer', async () => {
    const pkexec = await unanswered();
    const { run } = await unsaved('Leave');
    const other = await newWorkspace('updater-other'), made = `${other}-new`;
    try {
      await createBackup({ root: other, dataDir: join(run.home, '.local', 'share', 'opendoc-desktop'), from: '0.6.1', to: '0.6.1' });
      await clickItem(run.app, ['File', 'Workspace Backups…']);
      const restore = (await pageAt(run.app, 'app://shell/backups.html')).getByRole('button', { name: /^Restore/ });
      await expect(restore).toBeEnabled();
      await rm(join(run.updaterCache, 'pending', `${deb.name}.ed25519.sig`)); // fetched once more after the click, and by then the menu has followed the click
      await run.app.evaluate(({ Menu }) => { globalThis.__file = Menu.getApplicationMenu().items.find(item => item.label === 'File').submenu.items; });
      const answer = await restartAndAsk(run.app);
      expect([await menuLabels(run.app), await menuLabels(run.app, ['File'])]).toEqual([['File'], ['Quit']]);
      // Clicks that were quicker than the menu.
      await run.app.evaluate(async ({ dialog }, folders) => {
        const click = label => globalThis.__file.find(item => item.label === label).click();
        for (const [label, folder] of folders) {
          const chosen = new Promise(accept => { dialog.showOpenDialog = async () => { setImmediate(accept); return { canceled: false, filePaths: [folder] }; }; });
          click(label);
          await chosen;
        }
        click('Close Workspace');
      }, [['Open Workspace…', other], ['New Workspace…', made]]);
      await restore.click();
      await expect((await pageAt(run.app, 'app://shell/backups.html')).getByText('An update is being installed. Wait a moment.')).toBeVisible();
      await answer();
      await waitFor(async () => await pkexec.asked() === 1, { what: 'the question for the password' });
      for (let round = 0; round < 30; round++) {
        expect(await windows(run.app)).toEqual([statusPage]);
        expect(hostPid(run.app)).toBe(null);
        await new Promise(accept => setTimeout(accept, 100));
      }
      expect(existsSync(made)).toBe(false);
      expect(await messages(run)).toEqual([ready, edits]);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('after Cancel the workspace is as it was: its document, the words that were left, and a comment and a brief that were not sent', async () => {
    const { run, page } = await unsaved('Leave');
    try {
      await writeFile(join(tools.bin, 'pkexec'), '#!/bin/sh\nexit 126\n');
      await typeBoth(run.app, page, 'A comment that is not sent yet.', 'Two pages for the board');
      const address = page.url();
      await restartToUpdate(run.app);
      await run.waitForDialog('Update cancelled');
      const back = await pageAt(run.app, 'app://opendoc/');
      expect(back.url()).toBe(address);
      await expect(back.getByText('1 unsaved change').first()).toBeVisible(slow);
      await expect(await commentField(back)).toHaveValue('A comment that is not sent yet.');
      await back.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(await briefField(run.app, back)).toHaveValue('Two pages for the board');
      // Also for a crash or a log out: "Leave" had removed that copy.
      const drafts = join(run.home, '.local', 'share', 'opendoc-desktop', 'drafts');
      await waitFor(async () => (await Promise.all((await readdir(drafts)).map(name => readFile(join(drafts, name), 'utf8')))).some(text => text.includes('A tiny local place')), { what: 'the words on disk' });
    } finally { await run.app.close().catch(() => {}); }
  });

  test('the first start after the update has the comment and the brief that were closed and not sent, the new wording of a saved comment, and a correction that the page could not take in', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const workspace = await newWorkspace('updater-words'), source = join(workspace, 'documents', 'welcome', 'index.tsx'), whole = await readFile(source, 'utf8');
    const at = '2026-01-05T09:00:00.000Z';
    await writeFile(join(workspace, 'documents', 'welcome', 'comments.json'), JSON.stringify([{ id: 'one', blockId: 'welcome-introduction', text: 'Shorten this.', quote: '', status: 'open', createdAt: at, updatedAt: at, version: 1, history: [{ at, action: 'created' }] }]));
    const options = { config: { updateFeed: feed.url, defaultWorkspace: workspace }, resources, path: [tools.bin], answers: [[ready, 'Later']] };
    const run = await updaterApp(options);
    try {
      const page = await workspaceWindow(run.app);
      await page.getByText('Welcome to OpenDoc').first().click();
      await typeBoth(run.app, page, 'A comment that is not sent yet.', 'Two pages for the board');
      await page.getByRole('button', { name: 'Comments, 1 open' }).click();
      await page.getByRole('button', { name: 'Edit comment' }).click();
      await page.getByRole('textbox', { name: 'Edit comment' }).fill('Shorten it to two lines.');
      await page.getByRole('button', { name: 'Comments, 1 open' }).click();
      await writeFile(source, whole.replace('</Paragraph>', '')); // as an agent leaves it for a moment
      await expect(page.locator('.render-banner.error')).toBeVisible(slow);
      await page.locator('button[data-text-target][aria-label^="Paragraph: A local place"]').first().click(slow);
      await page.getByRole('button', { name: 'Edit selected text' }).click();
      await page.getByLabel('Text correction').fill('A tiny local place');
      await expect(page.locator('.correction-error')).toContainText('Your text is kept here');
      await restartToUpdate(run.app);
      expect(await exited(run.app, 60_000)).toBe(true);
      expect(await run.relaunched()).toBe(true);
      expect(await messages(run)).toEqual([ready]);
    } finally { await run.app.close().catch(() => {}); }
    await writeFile(source, whole);
    const next = await updaterApp({ ...options, useProfile: run.profile, home: run.home });
    try {
      const page = await workspaceWindow(next.app);
      await page.getByText('Welcome to OpenDoc').first().click();
      await expect(page.getByLabel('Text correction')).toHaveValue('A tiny local place', slow);
      await page.getByRole('button', { name: 'Discard' }).click();
      await page.getByRole('button', { name: 'Comments, 1 open' }).click();
      await expect(page.getByRole('textbox', { name: 'Edit comment' })).toHaveValue('Shorten it to two lines.');
      await page.getByRole('button', { name: 'Comments, 1 open' }).click();
      await expect(await commentField(page)).toHaveValue('A comment that is not sent yet.');
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(await briefField(next.app, page)).toHaveValue('Two pages for the board');
    } finally { await next.app.close().catch(() => {}); }
  });

  test('a workspace that is open read-only for want of an upgrade is not asked about again after Cancel', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const workspace = await newWorkspace('updater-older'), manifest = join(workspace, 'package.json');
    await writeFile(manifest, (await readFile(manifest, 'utf8')).replace(/(opendoc@)0\.6\.1/, '$10.5.0'));
    const older = 'is on OpenDoc 0\\.5\\.0';
    const run = await updaterApp({ config: { updateFeed: feed.url, defaultWorkspace: workspace }, resources, path: [tools.bin], env: { FAKE_PKEXEC_EXIT: '126' }, answers: [[ready, 'Later'], [older, 'Open read-only']] });
    try {
      await run.waitForDialog(older);
      await workspaceWindow(run.app);
      await run.setAnswers([[ready, 'Later'], [older, 'Cancel']]);
      await restartToUpdate(run.app);
      await run.waitForDialog('Update cancelled');
      await expect((await workspaceWindow(run.app)).locator('.read-only-banner')).toBeVisible();
      expect((await messages(run)).filter(message => new RegExp(older).test(message))).toHaveLength(1);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('a workspace whose folder is back when the installer is cancelled opens by itself, as the picker said', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const pkexec = await unanswered();
    const workspace = await newWorkspace('updater-away');
    const run = await updaterApp({ config: { updateFeed: feed.url, lastWorkspace: workspace }, resources, path: [tools.bin], answers: [[ready, 'Later']] });
    try {
      await workspaceWindow(run.app);
      await offered(run.app);
      await rename(workspace, `${workspace}-away`);
      await waitFor(async () => /^app:\/\/shell\/picker\.html[^,]*$/.test((await windows(run.app)).join()), { what: 'the picker alone' }); // until then the workspace is closing
      await restartToUpdate(run.app);
      await waitFor(async () => await pkexec.asked() === 1, { what: 'the question for the password' });
      await rename(`${workspace}-away`, workspace);
      await new Promise(accept => setTimeout(accept, 3000)); // longer than the app takes to see it
      expect(await windows(run.app)).toEqual([statusPage]);
      await (await waitingWindow(run.app)).getByRole('button', { name: 'Cancel' }).click();
      await run.waitForDialog('Update cancelled');
      await workspaceWindow(run.app);
      expect(await windows(run.app)).toHaveLength(1);
    } finally { await run.app.close().catch(() => {}); }
  });

  /** An app with a downloaded update, "Later" answered, whose page may hold its closing up. */
  const closing = async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const run = await updaterApp({ config: { updateFeed: feed.url, defaultWorkspace: await newWorkspace('updater-prompt') }, resources, path: [tools.bin], answers: [[ready, 'Later']] });
    const page = await run.app.firstWindow();
    await libraryReady(page);
    await page.locator('body').click({ position: { x: 2, y: 2 } }); // Chromium lets a page ask only after a click
    return { run, page };
  };
  /** Answer the page's own prompt (the page has one when it could not store a draft: useTextEditing.ts) after `ms`. The app stands still until then. */
  const answerPrompt = (app, response, ms) => app.evaluate(({ dialog }, given) => {
    dialog.showMessageBoxSync = () => { globalThis.__prompted = true; for (const until = Date.now() + given.ms; Date.now() < until;); return given.response; };
  }, { response, ms });

  test('the page\u2019s own prompt answered with Leave after a while: the update is installed all the same', async () => {
    const { run, page } = await closing();
    try {
      await page.evaluate(() => { window.addEventListener('beforeunload', event => { event.preventDefault(); }); });
      await answerPrompt(run.app, 0, 2500);
      await restartToUpdate(run.app);
      expect(await exited(run.app, 60_000)).toBe(true);
      expect(await tools.calls('pkexec')).toHaveLength(1);
      expect(await run.relaunched()).toBe(true);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('a page that hangs as it closes loses its window after a few seconds, and the update is installed', async () => {
    const { run, page } = await closing();
    try {
      await page.evaluate(() => { window.addEventListener('beforeunload', () => { for (;;); }); });
      await restartToUpdate(run.app);
      expect(await exited(run.app, 60_000)).toBe(true);
      expect(await tools.calls('pkexec')).toHaveLength(1);
      expect(await run.relaunched()).toBe(true);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('the page\u2019s own prompt answered with Stay installs nothing either, however long the answer takes', async () => {
    const { run, page } = await closing();
    try {
      await page.evaluate(() => { window.addEventListener('beforeunload', event => { if (!window.letGo) event.preventDefault(); }); });
      await answerPrompt(run.app, 1, 5500);
      await restartToUpdate(run.app);
      await waitFor(() => run.app.evaluate(() => globalThis.__prompted === true), { what: 'the page\u2019s prompt' });
      expect(await exited(run.app, 3000)).toBe(false);
      expect(await tools.calls('pkexec')).toEqual([]);
      await page.evaluate(() => { window.letGo = true; });
      await quit(run.app);
      expect(await exited(run.app, 60_000)).toBe(true);
      expect(await run.relaunched()).toBe(false);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('while a restore writes nothing is closed or installed: the app says why, and the restore goes on', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const workspace = await newWorkspace('updater-restore');
    const hold = newHold();
    const run = await updaterApp({ config: { updateFeed: feed.url, defaultWorkspace: workspace }, resources, path: [tools.bin], args: hold.args, env: hold.env, answers: [[ready, 'Later']] });
    try {
      await libraryReady(await run.app.firstWindow());
      await offered(run.app);
      await createBackup({ root: workspace, dataDir: join(run.home, '.local', 'share', 'opendoc-desktop'), from: '0.6.1', to: '0.6.1' });
      await writeFile(join(workspace, 'later.txt'), 'made after the backup');
      hold.hold('copy', workspace);
      await clickItem(run.app, ['File', 'Workspace Backups…']);
      const backups = await waitFor(() => run.app.windows().find(page => page.url() === 'app://shell/backups.html'), { what: 'the backups window' });
      await backups.locator('li[data-backup]').getByRole('button', { name: /^Restore/ }).click();
      await expect(backups.getByText('Keeping a copy of the files as they are…')).toBeVisible({ timeout: 60_000 });
      await restartToUpdate(run.app);
      const refusal = await run.waitForDialog('The update was not installed');
      expect(refusal.detail).toBe('A backup is being restored. Choose Restart to Update again when that is done.');
      await offered(run.app);
      hold.let('copy');
      await run.waitForDialog('is as it was on');
      expect(await tools.calls('pkexec')).toEqual([]);
      await quit(run.app);
      expect(await exited(run.app, 60_000)).toBe(true);
      expect(await run.relaunched()).toBe(false);
    } finally { hold.let('copy'); await run.app.close().catch(() => {}); }
  });

  test('while an export runs, or a question of the app or a comment or a form with text is open, nothing is closed or installed either', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const run = await updaterApp({ config: { updateFeed: feed.url, defaultWorkspace: await newWorkspace('updater-busy') }, resources, path: [tools.bin], answers: [[ready, 'Later']] });
    const refused = async why => {
      const before = (await run.dialogs()).length;
      await restartToUpdate(run.app);
      const answer = await waitFor(async () => (await run.dialogs())[before], { what: `the answer "${why}"` });
      expect(answer.detail).toBe(`${why} Choose Restart to Update again when that is done.`);
    };
    /** Words that are in no draft: they would be gone, installed or not. `busy`: for so many milliseconds the page answers nothing. */
    const keeps = async (field, words, busy = 0) => {
      await field.fill(words);
      await field.page().evaluate(time => { setTimeout(() => { for (const end = Date.now() + time; Date.now() < end;); }); }, busy);
      await refused('A comment or a form with text is still open.');
      await expect(field).toHaveValue(words);
    };
    try {
      const page = await run.app.firstWindow();
      await libraryReady(page);
      await page.getByText('Welcome to OpenDoc').first().click();
      await page.getByRole('button', { name: 'Export document' }).click();
      await expect(page.getByRole('button', { name: 'Save PDF' })).toBeEnabled();
      const service = hostPid(run.app);
      process.kill(service, 'SIGSTOP'); // the export takes as long as the test wants
      await page.getByRole('button', { name: 'Save PDF' }).click();
      await expect(page.getByRole('button', { name: 'Saving…' })).toBeVisible();
      await refused('An export is running.');
      process.kill(service, 'SIGCONT');
      await expect(page.getByRole('link', { name: 'Download a copy' })).toBeVisible();

      await page.keyboard.press('Escape');
      await page.locator('button[data-text-target][aria-label^="Paragraph: Bring your idea"]').first().click(slow);
      await page.getByRole('button', { name: 'Comment on selection' }).click();
      await keeps(page.getByLabel('Comment', { exact: true }), 'Half a comment');
      await page.getByLabel('Comment', { exact: true }).fill('');
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      await page.evaluate(() => { location.hash = ''; });
      await page.getByRole('button', { name: 'Create project' }).first().click();
      await keeps(page.locator('#project-name'), 'The board'); // a field of one line
      await page.keyboard.press('Escape');
      // Words that are in no field any more: a tag that was added and not saved, and the name of a logo whose file comes next.
      await page.getByRole('button', { name: /^Options for Welcome/ }).click();
      await page.getByRole('menuitem', { name: 'Details…' }).click();
      await page.locator('#tag-input').fill('Northstar');
      await page.keyboard.press('Enter');
      await expect(page.locator('#tag-input')).toHaveValue('');
      await refused('A comment or a form with text is still open.');
      await expect(page.getByRole('list', { name: 'Current tags' })).toHaveText('Northstar');
      await page.keyboard.press('Escape');
      await page.evaluate(() => { location.hash = '#assets/logos'; });
      await page.getByRole('button', { name: 'Add logo' }).first().click();
      await page.getByRole('dialog').getByLabel('Name').fill('Northstar');
      await page.getByRole('button', { name: 'Next' }).click();
      await refused('A comment or a form with text is still open.');
      await expect(page.getByRole('dialog')).toContainText('Northstar · You can add more variations after this.');
      await page.keyboard.press('Escape');
      await clickItem(run.app, ['File', 'New Document…']);
      await keeps(page.locator('#create-brief'), 'Two pages for the board', 3000);
      await page.keyboard.press('Escape');

      await run.app.evaluate(({ dialog }) => {
        const real = dialog.showMessageBox;
        dialog.showMessageBox = (...args) => args.at(-1).title.startsWith('About') ? new Promise(() => { globalThis.__asked = true; }) : real(...args);
      });
      await clickItem(run.app, ['Help', 'About OpenDoc Desktop']);
      await waitFor(() => run.app.evaluate(() => globalThis.__asked === true), { what: 'the question' });
      await refused('OpenDoc Desktop waits for your answer in another window.');
      expect(await tools.calls('pkexec')).toEqual([]);
      expect(hostPid(run.app)).toBe(service);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('what holds no words is no reason to wait: a form just opened, whose select controls have values of their own, and the page number in a small window', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const run = await updaterApp({ config: { updateFeed: feed.url, defaultWorkspace: await newWorkspace('updater-no-words') }, resources, path: [tools.bin], env: { FAKE_PKEXEC_EXIT: '126' }, answers: [[ready, 'Later']] });
    try {
      let page = await run.app.firstWindow();
      await libraryReady(page);
      await page.evaluate(() => { location.hash = '#templates/executive-brief'; });
      await page.getByRole('button', { name: 'Fill it in yourself…', exact: true }).click(slow);
      await expect(page.locator('#fill-name')).toBeFocused();
      await restartToUpdate(run.app);
      await run.waitForDialog('Update cancelled');
      expect(await tools.calls('pkexec')).toHaveLength(1);

      page = await pageAt(run.app, 'app://opendoc/'); // back on the template's page
      await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(720, 700));
      await page.evaluate(() => { location.hash = ''; });
      await page.getByText('Welcome to OpenDoc').first().click(slow);
      await page.getByRole('button', { name: 'Reading controls' }).click(slow);
      await expect(page.getByRole('dialog').getByLabel('Page number')).toHaveValue('1');
      await restartToUpdate(run.app);
      await waitFor(async () => (await tools.calls('pkexec')).length === 2, { what: 'the question for the password, once more' });
    } finally { await run.app.close().catch(() => {}); }
  });

  test('Restart to update in Settings while the offer still waits on the workspace window is the answer to it', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const run = await updaterApp({ config: { updateFeed: feed.url, checkForUpdates: false, defaultWorkspace: await newWorkspace('updater-offer') }, resources, path: [tools.bin] });
    try {
      await libraryReady(await run.app.firstWindow());
      await run.app.evaluate(({ dialog }) => {
        const real = dialog.showMessageBox;
        dialog.showMessageBox = (...args) => { const { signal, cancelId } = args.at(-1); return signal ? new Promise(accept => { signal.addEventListener('abort', () => accept({ response: cancelId })); }) : real(...args); };
      });
      await clickItem(run.app, ['Help', 'Check for Updates…']);
      await offered(run.app);
      await (await openSettings(run.app)).getByRole('button', { name: 'Restart to update' }).evaluate(button => { button.click(); });
      expect(await exited(run.app, 60_000)).toBe(true);
      expect(await tools.calls('pkexec')).toHaveLength(1);
      expect(await run.relaunched()).toBe(true);
      expect(await run.dialogs()).toEqual([]);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('without the password the workspace is back, its text can be edited and saved, and the update stays on offer', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const workspace = await newWorkspace('updater-back');
    const run = await updaterApp({ config: { updateFeed: feed.url, defaultWorkspace: workspace }, resources, path: [tools.bin], env: { FAKE_PKEXEC_EXIT: '126' }, answers: [[ready, 'Later']] });
    try {
      await libraryReady(await run.app.firstWindow());
      await offered(run.app);
      const before = hostPid(run.app);
      // Asked for in Settings, whose window is gone when its call is answered.
      const settings = await openSettings(run.app);
      await settings.getByRole('button', { name: 'Restart to update' }).evaluate(button => { button.click(); });
      await run.waitForDialog('Update cancelled');
      expect(processAlive(before)).toBe(false);
      const page = await workspaceWindow(run.app);
      expect(await windows(run.app)).toHaveLength(1);
      await edit(page);
      await page.getByRole('button', { name: /^Save all/ }).click();
      await waitFor(async () => (await readFile(join(workspace, 'documents', 'welcome', 'index.tsx'), 'utf8')).includes('A tiny local place'), { what: 'the saved words' });
      await offered(run.app);
      // Settings reads its state again when it gets the focus, which it does as the workspace closes. A call that comes after its window is refused.
      expect(run.app.output.join('').replace(/Error occurred in handler for 'shell:settings(-ai-apps)?': Error: Not allowed\./g, '')).not.toMatch(/\bError\b/);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('when the app cannot put up its waiting window nothing is installed, and the service of the closed workspace has ended', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const run = await updaterApp({ config: { updateFeed: feed.url, defaultWorkspace: await newWorkspace('updater-no-window') }, resources, path: [tools.bin], answers: [[ready, 'Later']] });
    try {
      await libraryReady(await run.app.firstWindow());
      await offered(run.app);
      const service = hostPid(run.app);
      await run.app.evaluate(({ Menu }) => { globalThis.__menu = Menu.setApplicationMenu; Menu.setApplicationMenu = menu => { if (menu.items.length === 1) throw new Error('No menu.'); globalThis.__menu.call(Menu, menu); }; });
      await restartToUpdate(run.app);
      expect((await run.waitForDialog('The update could not be installed')).detail).toContain('No menu.');
      expect(await tools.calls('pkexec')).toEqual([]);
      expect(processAlive(service)).toBe(false);
      await workspaceWindow(run.app);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('a cancelled password prompt says so, keeps the download, and the app carries on', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    const run = await updaterApp({ config: { updateFeed: feed.url }, resources, path: [tools.bin], env: { FAKE_PKEXEC_EXIT: '126' }, answers: [[ready, 'Restart to Update']] });
    try {
      await run.app.firstWindow();
      await run.waitForDialog('Update cancelled');
      expect(await tools.calls('pkexec')).toHaveLength(1);
      expect(await tools.calls('dpkg')).toEqual([]);
      expect(await tools.calls('apt-get')).toEqual([]);
      expect(await run.relaunched()).toBe(false);
      expect(await exited(run.app, 1500)).toBe(false);
      expect(await readdir(join(run.updaterCache, 'pending'))).toContain(deb.name);
      await waitFor(async () => (await menuLabels(run.app, ['Help'])).includes('Restart to Update'), { what: 'the offer to come back' });
      expect(await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBeGreaterThan(0);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('the app stays alive while the password prompt is open', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key });
    await writeFile(join(tools.bin, 'pkexec'), '#!/bin/sh\nsleep 4\nexit 126\n');
    const run = await updaterApp({ config: { updateFeed: feed.url }, resources, path: [tools.bin], answers: [[ready, 'Later']] });
    try {
      await run.app.firstWindow();
      await run.waitForDialog(ready);
      await restartToUpdate(run.app);
      await waitingWindow(run.app);
      // The main process answers at once: nothing is frozen behind the prompt.
      const started = Date.now();
      for (let round = 0; round < 5; round++) await run.app.evaluate(() => process.pid);
      expect(Date.now() - started).toBeLessThan(2000);
      await run.waitForDialog('Update cancelled');
    } finally { await run.app.close().catch(() => {}); }
  });

  test('a release file without a signature is offered, but "Restart to Update" refuses it: no password prompt, nothing installed', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key, unsigned: [deb.name] });
    const run = await updaterApp({ config: { updateFeed: feed.url }, resources, path: [tools.bin], answers: [[ready, 'Restart to Update']] });
    try {
      await run.app.firstWindow();
      const failure = await run.waitForDialog('The update could not be installed');
      expect(failure.detail).toContain('This update has no signature, so it was not installed. Download it from the release page and install it by hand.');
      expect(failure.detail).not.toContain('sudo apt install');
      expect(await tools.calls('pkexec')).toEqual([]);
      expect(await tools.calls('dpkg')).toEqual([]);
      expect(await tools.calls('apt-get')).toEqual([]);
      expect(await run.relaunched()).toBe(false);
      // Asked for when the download finished, and once more when the install was tried.
      const signatureRequests = (await feed.requests()).filter(request => request.path.endsWith('.sig'));
      expect(signatureRequests).toHaveLength(2);
      expect(signatureRequests.every(request => request.status === 404)).toBe(true);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('a signature that does not verify is refused by the install script: the prompt opens, nothing is installed, the app says why', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: key, badSignature: [deb.name] });
    const run = await updaterApp({ config: { updateFeed: feed.url }, resources, path: [tools.bin], answers: [[ready, 'Restart to Update']] });
    try {
      await run.app.firstWindow();
      const failure = await run.waitForDialog('The update could not be installed');
      expect(failure.detail).toContain('not signed with the OpenDoc Desktop release key');
      expect(failure.detail).not.toContain('sudo apt install');
      expect(await tools.calls('pkexec')).toHaveLength(1);
      expect(await tools.calls('dpkg')).toEqual([]);
      expect(await tools.calls('apt-get')).toEqual([]);
      expect(await run.relaunched()).toBe(false);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('a release signed with another key is refused the same way', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], signWith: testReleaseKey() });
    const run = await updaterApp({ config: { updateFeed: feed.url }, resources, path: [tools.bin], answers: [[ready, 'Restart to Update']] });
    try {
      await run.app.firstWindow();
      const failure = await run.waitForDialog('The update could not be installed');
      expect(failure.detail).toContain('not signed with the OpenDoc Desktop release key');
      expect(await tools.calls('dpkg')).toEqual([]);
      expect(await tools.calls('apt-get')).toEqual([]);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('a download that does not match its checksum is refused: nothing is offered, nothing is installed', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [deb], corrupt: deb.name });
    const run = await updaterApp({ config: { updateFeed: feed.url }, resources: { 'package-type': 'deb' }, path: [tools.bin], answers: [['Could not check', 'OK']] });
    try {
      await run.app.firstWindow();
      await waitFor(async () => /checksum mismatch/i.test(await run.updaterLog()), { what: 'the refusal in the updater log' });
      await waitFor(async () => (await feed.requests()).filter(request => request.path.includes(deb.name)).length >= 1, { what: 'the download' });
      expect(await menuLabels(run.app, ['Help'])).not.toContain('Restart to Update');
      expect(await run.dialogs()).toEqual([]);
      expect(await tools.calls('pkexec')).toEqual([]);
      // The refused file does not stay in the cache, and a manual check tells the user.
      expect(await readdir(join(run.updaterCache, 'pending')).catch(() => [])).not.toContain(deb.name);
      await clickItem(run.app, ['Help', 'Check for Updates…']);
      const failure = await run.waitForDialog('Could not check for updates');
      expect(failure.detail).toMatch(/sha512 checksum mismatch/i);
      expect(await tools.calls('pkexec')).toEqual([]);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('a release that lists no file for this install is not offered', async () => {
    await publish(feed, { version: '0.6.1', build: 8, files: [{ name: 'opendoc-desktop-x86_64.AppImage', bytes: fakePackage(1000) }] });
    const run = await updaterApp({ config: { updateFeed: feed.url }, resources: { 'package-type': 'deb' }, path: [tools.bin] });
    try {
      await run.app.firstWindow();
      await waitFor(async () => /is not offered/.test(await run.updaterLog()), { what: 'the reason in the updater log' });
      expect(await run.dialogs()).toEqual([]);
      expect((await feed.requests()).map(request => request.path.split('?')[0])).toEqual(['/generic/latest-linux.yml']);
    } finally { await run.app.close().catch(() => {}); }
  });
});

test.describe('what changed, shown once', () => {
  test('after an update the new version and build are shown with the release page link, and not again at the next launch', async () => {
    const run = await updaterApp({ config: { checkForUpdates: false, lastRun: { version: '0.6.1', build: 3 } }, resources: { 'package-type': 'deb' }, answers: [['was updated', 'What Changed']] });
    try {
      await run.app.firstWindow();
      const shown = await run.waitForDialog('was updated');
      expect(shown.message).toBe('OpenDoc Desktop was updated to 0.6.1, build 7');
      expect(shown.detail).toBe('Before: 0.6.1, build 3.');
      await waitFor(async () => (await run.external()).length > 0, { what: 'the release page link' });
      expect(await run.external()).toEqual(['https://github.com/Raed-Alghamdi/OpenDoc-Desktop/releases/tag/desktop-v0.6.1-7']);
      await waitFor(async () => (await readConfig(run.profile)).lastRun?.build === 7, { what: 'the last run to be recorded' });
    } finally { await run.app.close(); }

    const again = await updaterApp({ useProfile: run.profile, resources: { 'package-type': 'deb' }, answers: [['was updated', 'What Changed']] });
    try {
      await again.app.firstWindow();
      await waitFor(async () => (await readFile(join(run.profile, 'config.json'), 'utf8')).includes('"build": 7'), { what: 'the config' });
      await new Promise(accept => setTimeout(accept, 2500));
      expect(await again.dialogs()).toEqual([]);
    } finally { await again.app.close(); }
  });
});

test.describe('what the updater refuses to follow', () => {
  let feed;
  test.beforeEach(async () => { feed = await startFeed(join(workDir, `feed-refuse-${Date.now()}`)); });
  test.afterEach(async () => { await feed?.stop(); });

  test('a download that is redirected to plain http is refused: the redirect is not followed, nothing is installed', async () => {
    const deb = { name: 'opendoc-desktop_0.6.1-8_amd64.deb', bytes: fakePackage(50_000) };
    await publish(feed, { version: '0.6.1', build: 8, files: [deb] });
    await writeFile(join(feed.root, 'redirects.json'), JSON.stringify({ [`/generic/${deb.name}`]: `http://example.invalid/${deb.name}` }));
    const tools = await fakeTools(['pkexec', 'dpkg', 'apt-get']);
    const run = await updaterApp({ config: { updateFeed: feed.url }, resources: { 'package-type': 'deb' }, path: [tools.bin] });
    try {
      await run.app.firstWindow();
      await waitFor(async () => /refused a redirect/.test(await run.updaterLog()), { what: 'the refused redirect in the updater log' });
      expect(await run.updaterLog()).toMatch(/redirected to http:\/\/example\.invalid.*not https/);
      expect(await menuLabels(run.app, ['Help'])).not.toContain('Restart to Update');
      expect(await run.dialogs()).toEqual([]);
      expect(await tools.calls('pkexec')).toEqual([]);
      const asked = await feed.requests();
      expect(asked.map(request => request.path.split('?')[0])).toEqual(['/generic/latest-linux.yml', `/generic/${deb.name}`]);
      expect(asked.at(-1).status).toBe(302);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('a release whose file is named by an absolute address is not offered, and that address is never requested', async () => {
    const deb = { name: 'opendoc-desktop_0.6.1-8_amd64.deb', bytes: fakePackage(50_000) };
    await publish(feed, { version: '0.6.1', build: 8, files: [deb] });
    const yml = join(feed.root, 'generic', 'latest-linux.yml');
    await writeFile(yml, (await readFile(yml, 'utf8')).replace(`url: ${deb.name}`, `url: http://127.0.0.1:1/${deb.name}`));
    const run = await updaterApp({ config: { updateFeed: feed.url }, resources: { 'package-type': 'deb' } });
    try {
      await run.app.firstWindow();
      await waitFor(async () => /outside the feed/.test(await run.updaterLog()), { what: 'the reason in the updater log' });
      expect(await run.dialogs()).toEqual([]);
      expect((await feed.requests()).map(request => request.path.split('?')[0])).toEqual(['/generic/latest-linux.yml']);
    } finally { await run.app.close().catch(() => {}); }
  });

  test('a release whose file address is a YAML list (new URL turns it into text) is refused as a whole, and nothing is requested', async () => {
    const deb = { name: 'opendoc-desktop_0.6.1-8_amd64.deb', bytes: fakePackage(50_000) };
    await publish(feed, { version: '0.6.1', build: 8, files: [deb] });
    const yml = join(feed.root, 'generic', 'latest-linux.yml');
    await writeFile(yml, (await readFile(yml, 'utf8')).replace(`url: ${deb.name}`, `url: [http://127.0.0.1:1/${deb.name}]`));
    const run = await updaterApp({ config: { updateFeed: feed.url }, resources: { 'package-type': 'deb' } });
    try {
      await run.app.firstWindow();
      await waitFor(async () => /not in the expected form/.test(await run.updaterLog()), { what: 'the reason in the updater log' });
      expect(await run.dialogs()).toEqual([]);
      expect((await feed.requests()).map(request => request.path.split('?')[0])).toEqual(['/generic/latest-linux.yml']);
    } finally { await run.app.close().catch(() => {}); }
  });
});

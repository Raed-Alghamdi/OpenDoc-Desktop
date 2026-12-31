// Restore… in Workspace Backups, in the built app: the open workspace with an unsaved edit (Stay, then Leave), one that is
// not open (from the picker), undoing a restore with its copy, the command line's service running there, a folder that is
// gone, and a workspace restored to an older OpenDoc. File contents are compared, not messages. Screenshots go to
// $OPENDOC_RESTORE_SHOTS when it is set.
import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { lstat, mkdir, readFile, readdir, readlink, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createBackup, listBackups, restoreBackup } from '../../src/main/workspace/backup.mjs';
import { dataFolder, launchApp, nativeCalls, newHome, newProfile, newWorkspace, setNative, stubNative } from './support/app.mjs';
import { isWorkspaceUrl, libraryReady, waitFor, waitForOpen } from './support/helpers.mjs';
import { runtimeDir } from './support/paths.mjs';
import { waitForNoElectron } from './support/processes.mjs';

const shots = process.env.OPENDOC_RESTORE_SHOTS;
const shoot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' }); };
const arabic = 'التقرير السنوي لمركز زراعة الأعضاء';
const exists = path => lstat(path).then(() => true, () => false);
const workspaceWindow = app => app.windows().find(page => isWorkspaceUrl(page.url()));
const backupsWindow = app => app.windows().find(page => page.url() === 'app://shell/backups.html');

/** Every file a restore is about, by content: not node_modules, .opendoc or output, nor the version history the running
 *  service writes while a workspace is open (the unit tests compare that too). */
async function files(root) {
  const found = {};
  const walk = async (path, relative) => {
    const info = await lstat(path);
    if (info.isSymbolicLink()) found[relative] = `link:${await readlink(path)}`;
    else if (info.isDirectory()) { for (const name of (await readdir(path)).sort()) if (name !== '.history' && !name.startsWith('.forme-render-') && (relative || !['node_modules', '.opendoc', 'output'].includes(name))) await walk(join(path, name), relative ? `${relative}/${name}` : name); }
    else found[relative] = (await readFile(path)).toString('base64');
  };
  await walk(root, '');
  return found;
}

async function addDocument(root, id, title) {
  await mkdir(join(root, 'documents', id), { recursive: true });
  await writeFile(join(root, 'documents', id, 'index.tsx'), `export const meta = { title: ${JSON.stringify(title)} };\nexport default () => null;\n`);
}

async function start(messageChoice = {}) {
  const home = newHome();
  // At its start the app takes its data folder away when that is empty, maybe at the very moment a test puts a backup there.
  await mkdir(dataFolder(home));
  await writeFile(join(dataFolder(home), 'in-use'), '');
  const app = await launchApp({ profile: await newProfile('restore-profile'), env: { HOME: home } });
  await stubNative(app, { messageChoice });
  const picker = await app.firstWindow();
  expect(picker.url()).toBe('app://shell/picker.html');
  return { app, picker };
}

async function open(app, picker, workspace) {
  await setNative(app, { openDialog: { canceled: false, filePaths: [workspace] } });
  await picker.getByRole('button', { name: /Open existing workspace/ }).click();
  await waitForOpen(workspace);
  await waitFor(() => workspaceWindow(app), { what: 'the workspace window' });
  await libraryReady(workspaceWindow(app));
}

async function openBackups(app) {
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find(item => item.label === 'File').submenu.items.find(item => item.label === 'Workspace Backups…').click());
  const page = await waitFor(() => backupsWindow(app), { what: 'the backups window' });
  await expect(page.locator('li[data-backup]').first()).toBeVisible();
  return page;
}

const backUp = (app, root, at, versions = { from: '0.6.1', to: '0.6.1' }) => createBackup({ root, dataDir: app.dataFolder, now: at, ...versions });
const restoreButton = (page, name) => page.locator(`li[data-backup="${name}"]`).getByRole('button', { name: /^Restore/ });
const asked = async (app, title) => (await nativeCalls(app)).messages.filter(message => message.title === title);
const plain = text => text.replace(/[\u2068\u2069]/g, '');
const restoreCopy = async app => (await listBackups(app.dataFolder)).find(item => item.manifest.kind === 'before-restore');

test.describe('Restore…', () => {
  test.describe.configure({ timeout: 600_000 });
  let app;
  test.afterEach(async () => {
    if (app) await setNative(app, { messageChoice: { 'Leave OpenDoc?': 'Leave' } }).catch(() => {}); // a failed test must not leave the app asking
    await app?.close().catch(() => {});
    app = null;
    expect(await waitForNoElectron(5000)).toEqual([]);
  });

  test('the open workspace with an unsaved edit: Stay writes nothing, Leave restores and opens it, and the copy undoes it', async () => {
    const root = await newWorkspace('Reports');
    let picker;
    ({ app, picker } = await start({ 'Restore this backup?': 'Restore', 'Leave OpenDoc?': 'Stay' }));
    await addDocument(root, 'annual', arabic);
    const backup = await backUp(app, root, new Date(2026, 10, 12, 14, 2));
    const then = await files(root);
    await addDocument(root, 'budget', 'Budget 2027');
    await addDocument(root, 'annual', `${arabic} ٢`);
    await rm(join(root, 'documents', 'welcome-presentation'), { recursive: true });
    const now = await files(root);
    await open(app, picker, root);
    await workspaceWindow(app).evaluate(() => sessionStorage.setItem('opendoc:text-draft:test', 'unsaved'));

    let list = await openBackups(app);
    await restoreButton(list, backup.name).focus();
    await list.keyboard.press('Enter');
    await waitFor(async () => (await asked(app, 'Leave OpenDoc?')).length === 1, { what: 'the question about the unsaved edit' });
    const [question] = await asked(app, 'Restore this backup?');
    expect(plain(question.message)).toContain('back as it was on 12 November');
    expect(question.message).toContain('(OpenDoc 0.6)?');
    expect(plain(question.detail)).toContain(`1 document changes: ${arabic} ٢.`);
    expect(plain(question.detail)).toContain('1 document leaves the workspace: Budget 2027.');
    expect(plain(question.detail)).toMatch(/1 document comes back: Welcome/);
    await expect(restoreButton(list, backup.name)).toBeFocused();
    expect(await files(root)).toEqual(now);
    expect(await listBackups(app.dataFolder)).toHaveLength(1);
    expect(workspaceWindow(app)).toBeDefined();
    expect(await exists(join(root, '.opendoc', 'update.lock'))).toBe(false);

    await setNative(app, { messageChoice: { 'Restore this backup?': 'Restore', 'Leave OpenDoc?': 'Leave' } });
    await restoreButton(list, backup.name).click().catch(() => {}); // the window closes when the workspace is open again
    const [note] = await waitFor(async () => { const found = await asked(app, 'Backup restored'); return found.length ? found : null; }, { what: 'the note' });
    await waitForOpen(root);
    expect(await files(root)).toEqual(then);
    const copy = await restoreCopy(app);
    expect(note.detail).toContain(copy.directory);
    expect(note.buttons).toEqual(['OK', 'Show']);
    await libraryReady(workspaceWindow(app));
    await waitFor(() => !backupsWindow(app), { what: 'the backups window to close' });
    await expect(workspaceWindow(app).locator('.read-only-banner')).toHaveCount(0);

    // The copy is a backup in the list: restoring it undoes the restore, every file.
    await setNative(app, { messageChoice: { 'Restore this backup?': 'Restore', 'Backup restored': 'Show' } });
    list = await openBackups(app);
    await expect(list.locator('li[data-backup]')).toHaveCount(2);
    await shoot(list, 'real-list-after-restore');
    await restoreButton(list, copy.name).click().catch(() => {});
    await waitFor(async () => (await asked(app, 'Backup restored')).length === 2, { what: 'the second note' });
    await waitForOpen(root);
    expect(await files(root)).toEqual(now);
    await waitFor(async () => (await nativeCalls(app)).folders.length === 1, { what: 'Show' });
  });

  test('a workspace that is not open, from the picker, while the command line\'s service runs there', async () => {
    const root = await newWorkspace('Served');
    let picker;
    ({ app, picker } = await start({ 'Restore this backup?': 'Restore', 'OpenDoc is running in a browser': 'Cancel' }));
    await addDocument(root, 'annual', 'Annual report');
    const backup = await backUp(app, root, new Date(2026, 10, 12, 14, 2));
    const then = await files(root);
    await rm(join(root, 'documents', 'annual'), { recursive: true });
    const now = await files(root);
    // The browser edition, as an agent starts it: `opendoc start` in the workspace.
    const env = { ...process.env, HOME: app.home, XDG_CONFIG_HOME: join(app.home, '.config'), XDG_DATA_HOME: join(app.home, '.local', 'share'), XDG_CACHE_HOME: join(app.home, '.cache') };
    delete env.ELECTRON_RUN_AS_NODE;
    const cli = join(runtimeDir, 'node_modules', 'opendoc', 'bin', 'opendoc.mjs');
    const service = execFile(process.execPath, [cli, 'start', '--no-open'], { cwd: root, env });
    try {
      await waitFor(() => exists(join(root, '.opendoc', 'server.json')), { timeout: 120_000, what: 'the service' });
      const list = await openBackups(app);
      await restoreButton(list, backup.name).click();
      const [running] = await waitFor(async () => { const found = await asked(app, 'OpenDoc is running in a browser'); return found.length ? found : null; }, { timeout: 60_000, what: 'the refusal' });
      expect(running.message).toContain('already running for this workspace');
      expect(running.buttons).toEqual(['Stop it with opendoc stop', 'Cancel']);
      await expect(restoreButton(list, backup.name)).toBeEnabled();
      expect(await files(root)).toEqual(now);
      expect(await listBackups(app.dataFolder)).toHaveLength(1);

      await setNative(app, { messageChoice: { 'Restore this backup?': 'Restore', 'OpenDoc is running in a browser': 'Stop it with opendoc stop' } });
      await restoreButton(list, backup.name).click().catch(() => {});
      await waitForOpen(root);
      expect(await files(root)).toEqual(then);
      await libraryReady(await waitFor(() => workspaceWindow(app), { what: 'the workspace' }));
      expect((await asked(app, 'Restore this backup?')).length).toBe(2);
    } finally { service.kill(); }
  });

  test('a folder that is gone is made again, and a workspace from before an upgrade is read-only and asked about at the next start', async () => {
    const root = await newWorkspace('Old');
    const profile = await newProfile('restore-old', { upgradeWithoutAsking: true });
    app = await launchApp({ profile });
    const home = app.home;
    await stubNative(app, { messageChoice: { 'Restore this backup?': 'Create it there again' } });
    const manifest = join(root, 'package.json');
    await writeFile(manifest, (await readFile(manifest, 'utf8')).replace('@0.6.1', '@0.5.0'));
    const backup = await backUp(app, root, new Date(2026, 10, 12, 14, 2), { from: '0.5.0', to: '0.6.1' });
    const then = await files(root);
    await rm(root, { recursive: true });
    const list = await openBackups(app);
    await expect(list.locator('.folder-note')).toContainText('not there any more');
    await shoot(list, 'real-list-folder-gone');
    await restoreButton(list, backup.name).click().catch(() => {});
    await waitForOpen(root);
    expect(await files(root)).toEqual(then);
    expect((await asked(app, 'Upgrade this workspace?')).length).toBe(0);
    const page = await waitFor(() => workspaceWindow(app), { what: 'the workspace' });
    await expect(page.locator('.read-only-banner')).toContainText('restored from a backup and is on OpenDoc 0.5.0 again');
    await libraryReady(page);
    await shoot(page, 'real-read-only-after-restore');
    expect(await readlink(join(root, 'node_modules'))).toBe(join(runtimeDir, 'node_modules'));
    await app.close();

    // The next start, with "upgrade without asking" on: asked all the same. (The workspace is opened from the picker, so the
    // question cannot come before the test can answer it.)
    const config = JSON.parse(await readFile(join(profile, 'config.json'), 'utf8'));
    expect(config.upgradeWithoutAsking).toBe(true);
    delete config.defaultWorkspace;
    delete config.lastWorkspace;
    await writeFile(join(profile, 'config.json'), JSON.stringify(config));
    app = await launchApp({ profile, env: { HOME: home } });
    await stubNative(app, { messageChoice: { 'Upgrade this workspace?': 'Open read-only' } });
    await setNative(app, { openDialog: { canceled: false, filePaths: [root] } });
    await (await app.firstWindow()).getByRole('button', { name: /Open existing workspace/ }).click();
    await waitForOpen(root);
    await waitFor(() => workspaceWindow(app), { what: 'the workspace' });
    expect((await asked(app, 'Upgrade this workspace?')).length).toBe(1);
    expect(await files(root)).toEqual(then);
    expect((await listBackups(app.dataFolder)).map(item => item.manifest.kind)).toEqual(['upgrade']);
  });

  test('Delete asks in the list\'s words, says what it did, and leaves the keyboard on the next backup', async () => {
    const root = await newWorkspace('Deleted');
    ({ app } = await start({ 'Delete this backup?': 'Move to trash' }));
    const older = await backUp(app, root, new Date(2026, 9, 1, 8, 0));
    const newer = await backUp(app, root, new Date(2026, 10, 12, 14, 2));
    const list = await openBackups(app);
    await list.locator(`li[data-backup="${newer.name}"] button[data-action="delete"]`).focus();
    await list.keyboard.press('Enter');
    await expect(list.getByRole('status').filter({ hasText: 'moved to the trash' })).toBeVisible();
    const [question] = await asked(app, 'Delete this backup?');
    const year = new Date().getFullYear() === 2026 ? '' : ' 2026'; // said once the year is over
    expect(plain(question.message)).toMatch(new RegExp(`^Move the backup of "Deleted-\\d+" from 12 November${year} at 14:02 to the trash\\?$`));
    await expect(restoreButton(list, older.name)).toBeFocused();
  });

  test('files edited after a restore was killed: the list undoes it, keeps them as a backup, and restoring that brings them back', async () => {
    const root = await newWorkspace('Stopped');
    ({ app } = await start({ 'Restore this backup?': 'Restore' }));
    await addDocument(root, 'annual', 'Annual report');
    const backup = await backUp(app, root, new Date(2026, 10, 12, 14, 2));
    await addDocument(root, 'annual', arabic);
    const before = await files(root);
    const step = async ({ stage }) => { if (stage === 'finish' || stage.startsWith('rollback')) throw new Error('killed'); };
    await expect(restoreBackup({ root, dataDir: app.dataFolder, name: backup.name, step })).rejects.toThrow();
    await addDocument(root, 'annual', 'Written after the app stopped');
    const edited = await files(root);
    let list = await openBackups(app);
    await expect(list.locator('.notice')).toContainText('changed after it stopped');
    expect(await files(root)).toEqual(before);
    const row = list.locator('li[data-backup]', { hasText: 'Files changed after a restore was interrupted' });
    await expect(row).toHaveCount(1);
    await shoot(list, 'real-list-kept-after-kill');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('backups')).setContentSize(640, 480));
    await shoot(list, 'real-list-kept-after-kill-small');
    await row.getByRole('button', { name: /^Restore/ }).click().catch(() => {});
    await waitForOpen(root);
    expect(await files(root)).toEqual(edited);
  });
});

test.describe('records that came with a folder', () => {
  test.describe.configure({ timeout: 600_000 });
  const title = 'An interrupted restore could not be undone';
  let app;
  test.afterEach(async () => {
    await app?.close().catch(() => {});
    app = null;
    expect(await waitForNoElectron(5000)).toEqual([]);
  });

  /** A restore of `root` in a process of its own that is killed at the first file it replaces. */
  function interruptRestore(root, dataDir, name) {
    const script = `const { restoreBackup } = await import(${JSON.stringify(new URL('../../src/main/workspace/backup.mjs', import.meta.url).href)});
      await restoreBackup({ ...JSON.parse(process.argv[1]), step: ({ stage }) => { if (stage === 'add') process.kill(process.pid, 'SIGKILL'); } });`;
    return new Promise(done => execFile(process.execPath, ['--input-type=module', '-e', script, JSON.stringify({ root, dataDir, name })], (error, _out, stderr) => done({ signal: error?.signal, stderr })));
  }

  test('a journal that names another folder: nothing outside is touched, with Cancel and with Open anyway', async () => {
    const workspace = await newWorkspace('received');
    const outside = join(workspace, '..', 'received-outside');
    await mkdir(join(outside, 'workspace'), { recursive: true });
    await writeFile(join(outside, 'keep.txt'), 'mine');
    const journal = join(workspace, '.opendoc', 'restore-journal.json');
    await writeFile(journal, JSON.stringify({ backup: 'b', before: '../x', beforeDirectory: outside, plan: { mkdirs: [], replace: [], add: [], remove: [], rmdirs: [] } }));
    const started = await start({ [title]: 'Cancel' });
    app = started.app;
    await setNative(app, { openDialog: { canceled: false, filePaths: [workspace] } });
    await started.picker.getByRole('button', { name: /Open existing workspace/ }).click();
    await waitFor(async () => (await asked(app, title)).length === 1, { what: 'the question' });
    await expect(started.picker.locator('#message')).toContainText('cannot be undone automatically', { timeout: 60_000 });
    expect((await asked(app, title))[0].detail).not.toContain('safety copy named above');
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('mine');
    expect(await exists(journal)).toBe(true);

    await setNative(app, { messageChoice: { [title]: 'Open anyway' } });
    await open(app, started.picker, workspace);
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('mine');
    expect(await exists(journal)).toBe(false);
    expect((await readdir(join(workspace, '.opendoc'))).filter(name => name.startsWith('restore-journal.abandoned-'))).toHaveLength(1);
  });

  test('a restore that was killed is undone when the workspace is opened, also after its folder was renamed and put back', async () => {
    const workspace = await newWorkspace('killed');
    await addDocument(workspace, 'report', arabic);
    await addDocument(workspace, 'appendix', arabic);
    const started = await start({ [title]: 'Cancel' });
    app = started.app;
    const backup = await backUp(app, workspace, new Date(2026, 0, 1));
    await addDocument(workspace, 'report', 'Later words');
    await rm(join(workspace, 'documents', 'appendix'), { recursive: true });
    const before = await files(workspace);
    const killed = await interruptRestore(workspace, app.dataFolder, backup.name);
    expect(killed.signal, killed.stderr).toBe('SIGKILL');
    expect(await files(workspace)).not.toEqual(before);

    const renamed = `${workspace}-renamed`;
    await rename(workspace, renamed);
    await setNative(app, { openDialog: { canceled: false, filePaths: [renamed] } });
    await started.picker.getByRole('button', { name: /Open existing workspace/ }).click();
    await waitFor(async () => (await asked(app, title)).length === 1, { what: 'the question' });
    expect((await asked(app, title))[0].detail).toContain('put it back as it was');
    await expect(started.picker.locator('#message')).toContainText('cannot be undone automatically', { timeout: 60_000 });

    await rename(renamed, workspace);
    await open(app, started.picker, workspace);
    expect(await files(workspace)).toEqual(before);
    expect(await exists(join(workspace, '.opendoc', 'restore-journal.json'))).toBe(false);
  });

  test('unsettled upgrade checks without a backup of this folder: the result screen offers no Restore', async () => {
    const workspace = await newWorkspace('pending');
    await mkdir(join(workspace, 'documents', 'broken'), { recursive: true });
    await writeFile(join(workspace, 'documents', 'broken', 'index.tsx'), 'export default (\n');
    await writeFile(join(workspace, '.opendoc', 'upgrade-pending.json'), JSON.stringify({ from: '0.6.0', to: '0.6.1', backup: { name: '../../x', directory: '/nowhere' } }));
    const started = await start();
    app = started.app;
    await setNative(app, { openDialog: { canceled: false, filePaths: [workspace] } });
    await started.picker.getByRole('button', { name: /Open existing workspace/ }).click();
    const page = await waitFor(() => app.windows().find(window => window.url() === 'app://shell/result.html'), { timeout: 240_000, what: 'the result screen' });
    await expect(page.getByText('no backup of this folder')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Restore backup' })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Open anyway' })).toBeVisible();
    expect(await page.locator('body').innerText()).not.toContain('/nowhere');
    await shoot(page, 'result-no-backup');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 640, height: 480 });
    await shoot(page, 'result-no-backup-dark-small');
    await page.getByRole('button', { name: 'Close' }).click().catch(() => {}); // the click closes the window it is in
  });
});

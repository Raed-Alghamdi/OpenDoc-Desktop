// What can be wrong with the folder itself: it cannot be written, or the open one is renamed or moved away while the app has it (a removed drive, a sync client): the picker says
// so, nothing is made at the old path, and the workspace opens again, with its unsaved edit, when the folder is back.
import { expect, test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { access, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, newProfile, newWorkspace, stubNative, nativeCalls } from './support/app.mjs';
import { hostPid, isWorkspaceUrl, libraryReady, waitFor, waitForExit, waitForOpen } from './support/helpers.mjs';
import { newHold } from './support/hold.mjs';
import { waitForNoElectron } from './support/processes.mjs';

const workspacePage = async app => {
  const page = await waitFor(() => app.windows().find(window => isWorkspaceUrl(window.url())), { timeout: 120_000, what: 'the workspace window' });
  await libraryReady(page);
  return page;
};
const picker = app => waitFor(() => app.windows().find(window => window.url().startsWith('app://shell/picker.html')), { timeout: 60_000, what: 'the picker' });
const exists = path => access(path).then(() => true, () => false);
const record = root => join(root, '.opendoc', 'desktop.json');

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

test('a folder that moves away is said, gets no stand-in, and opens again when it is back', async () => {
  const workspace = await newWorkspace('gone');
  const moved = `${workspace}-moved`;
  const profile = await newProfile('gone-profile', { defaultWorkspace: workspace });
  const app = await launchApp({ profile });
  try {
    const page = await workspacePage(app);
    await waitForOpen(workspace);
    await editText(page);
    await stubNative(app);
    await rename(workspace, moved);
    const chooser = await picker(app);
    await expect(chooser.getByText('The workspace folder is no longer there')).toBeVisible();
    await expect(chooser.getByRole('button', { name: 'Try again' })).toBeFocused();
    await expect(chooser.getByRole('button', { name: 'Open existing workspace…' })).toBeVisible();
    expect((await nativeCalls(app)).messages).toEqual([]);
    // Nothing is made where the folder was, also after a try that finds nothing.
    await chooser.getByRole('button', { name: 'Try again' }).click();
    await expect(chooser.getByText('was not found.')).toBeVisible();
    await new Promise(done => setTimeout(done, 3000));
    expect(await exists(workspace)).toBe(false);
    expect(await readdir(moved)).toContain('documents');

    await rename(moved, workspace);
    const back = await workspacePage(app);
    await expect.poll(() => back.evaluate(() => Object.keys(sessionStorage).some(key => key.startsWith('opendoc:text-draft:'))), { timeout: 60_000 }).toBe(true);
  } finally { await app.close(); }
  expect(await waitForNoElectron(5000)).toEqual([]);
});

test('a folder that is back while a new workspace is being made does not take its place', async () => {
  const workspace = await newWorkspace('gone-creating');
  const made = `${workspace}-made-meanwhile`;
  const hold = newHold();
  const app = await launchApp({ profile: await newProfile('gone-creating-profile', { defaultWorkspace: workspace }), args: hold.args, env: hold.env });
  try {
    await workspacePage(app);
    await waitForOpen(workspace);
    await stubNative(app, { openDialog: { canceled: false, filePaths: [made] } });
    await rename(workspace, `${workspace}-moved`);
    const chooser = await picker(app);
    await expect(chooser.getByText('The workspace folder is no longer there')).toBeVisible();
    hold.hold('make', made);
    await chooser.getByRole('button', { name: 'Create new workspace…' }).click();
    const making = chooser.getByRole('heading', { name: 'Creating your workspace' });
    await expect(making).toBeVisible();
    await rename(`${workspace}-moved`, workspace);
    await new Promise(done => setTimeout(done, 5000)); // it is seen after three seconds at most
    await expect(making).toBeVisible();
    hold.let('make');
    await waitForOpen(made);
  } finally { hold.let('make'); await app.close(); }
  expect(await waitForNoElectron(5000)).toEqual([]);
});

test('a folder that moves away while a new workspace is being made does not end the making', async () => {
  const workspace = await newWorkspace('gone-meanwhile');
  const made = `${workspace}-made`;
  const hold = newHold();
  const app = await launchApp({ profile: await newProfile('gone-meanwhile-profile', { defaultWorkspace: workspace }), args: hold.args, env: hold.env });
  try {
    await workspacePage(app);
    await waitForOpen(workspace);
    await stubNative(app, { openDialog: { canceled: false, filePaths: [made] } });
    hold.hold('make', made);
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find(item => item.label === 'File').submenu.items.find(item => item.label === 'New Workspace…').click());
    await waitFor(() => app.windows().find(window => window.url().startsWith('app://shell/status.html')), { what: 'the progress window' });
    await rename(workspace, `${workspace}-moved`);
    await new Promise(done => setTimeout(done, 5000)); // it is seen after three seconds at most
    expect(app.windows().filter(window => window.url().startsWith('app://shell/picker.html'))).toEqual([]);
    hold.let('make');
    await waitForOpen(made);
  } finally { hold.let('make'); await app.close(); }
  expect(await waitForNoElectron(5000)).toEqual([]);
});

test('a folder that goes away together with the service is said too, and the workspace opens again when it is back', async () => {
  const workspace = await newWorkspace('gone-service');
  const app = await launchApp({ profile: await newProfile('gone-service-profile', { defaultWorkspace: workspace }) });
  try {
    await workspacePage(app);
    await waitForOpen(workspace);
    await rename(workspace, `${workspace}-moved`);
    process.kill(hostPid(app), 'SIGKILL'); // it is started again at once, in a folder that is not there
    const chooser = await picker(app);
    await expect(chooser.getByText('The workspace folder is no longer there')).toBeVisible();
    await rename(`${workspace}-moved`, workspace);
    await workspacePage(app);
  } finally { await app.close(); }
  expect(await waitForNoElectron(5000)).toEqual([]);
});

test('a quit while the app lets go of a folder that went away ends the app', async () => {
  const workspace = await newWorkspace('gone-quit');
  const app = await launchApp({ profile: await newProfile('gone-quit-profile', { defaultWorkspace: workspace }) });
  const child = app.process();
  try {
    await workspacePage(app);
    await waitForOpen(workspace);
    process.kill(hostPid(app), 'SIGSTOP'); // such a service is given eight seconds to stop
    await rename(workspace, `${workspace}-moved`);
    await new Promise(done => setTimeout(done, 5000)); // it is seen after three seconds at most
    await app.evaluate(({ app: electron }) => { setImmediate(() => electron.quit()); });
    expect(await waitForExit(child, 30_000)).toBe(true);
  } finally { if (!(await waitForExit(child, 0))) await app.close(); }
  expect(await waitForNoElectron(5000)).toEqual([]);
});

test('a folder that is back after another workspace was opened stays closed, and does not say that the app has it open', async () => {
  const workspace = await newWorkspace('gone-first');
  const other = await newWorkspace('gone-other');
  const app = await launchApp({ profile: await newProfile('gone-other-profile', { defaultWorkspace: workspace }) });
  try {
    await workspacePage(app);
    await waitForOpen(workspace);
    await stubNative(app, { openDialog: { canceled: false, filePaths: [other] } });
    await rename(workspace, `${workspace}-moved`);
    await (await picker(app)).getByRole('button', { name: 'Open existing workspace…' }).click();
    await waitForOpen(other);
    expect(await exists(record(`${workspace}-moved`))).toBe(true);
    await rename(`${workspace}-moved`, workspace);
    await waitFor(async () => !(await exists(record(workspace))), { what: 'the record to go' });
    expect(await exists(record(other))).toBe(true);
  } finally { await app.close(); }
  expect(await waitForNoElectron(5000)).toEqual([]);
});

test('a folder that was moved right before Close Workspace does not say that the app has it open when it is back', async () => {
  const workspace = await newWorkspace('gone-closed');
  const app = await launchApp({ profile: await newProfile('gone-closed-profile', { defaultWorkspace: workspace }) });
  try {
    await workspacePage(app);
    await waitForOpen(workspace);
    await rename(workspace, `${workspace}-moved`);
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find(item => item.label === 'File').submenu.items.find(item => item.label === 'Close Workspace').click());
    await picker(app);
    await rename(`${workspace}-moved`, workspace);
    expect(await exists(record(workspace))).toBe(true);
    await waitFor(async () => !(await exists(record(workspace))), { what: 'the record to go' });
  } finally { await app.close(); }
  expect(await waitForNoElectron(5000)).toEqual([]);
});

test('a folder that goes away at the moment its service starts is said, not the program that did not start', async () => {
  const workspace = await newWorkspace('gone-start');
  const app = await launchApp({ profile: await newProfile('gone-start-profile') });
  try {
    await stubNative(app, { openDialog: { canceled: false, filePaths: [workspace] } });
    const chooser = await picker(app);
    await app.evaluate((_electron, folder) => {
      const processes = process.getBuiltinModule('node:child_process');
      const { spawn } = processes;
      processes.spawn = (...args) => {
        if (args[1]?.includes('opendoc-service-host')) process.getBuiltinModule('node:fs').renameSync(folder, `${folder}-moved`);
        return spawn(...args);
      };
      process.getBuiltinModule('node:module').syncBuiltinESMExports();
    }, workspace);
    await chooser.getByRole('button', { name: /Open existing workspace/ }).click();
    await expect(chooser.getByText('was not found.')).toBeVisible();
    await expect(chooser.getByText(/spawn|service/)).toHaveCount(0);
    expect(await exists(workspace)).toBe(false);
  } finally { await app.close(); }
  expect(await waitForNoElectron(5000)).toEqual([]);
});

test('a folder that cannot be written is refused in a sentence that says what to do', async () => {
  const workspace = await newWorkspace('unwritable');
  const app = await launchApp({ profile: await newProfile('unwritable-profile') });
  try {
    spawnSync('chmod', ['-R', 'a-w', workspace]);
    await stubNative(app, { openDialog: { canceled: false, filePaths: [workspace] } });
    const chooser = await picker(app);
    await chooser.getByRole('button', { name: /Open existing workspace/ }).click();
    await expect(chooser.getByText('copy the workspace to a folder you can write in')).toBeVisible();
    await expect(chooser.getByText(/EACCES|\.part/)).toHaveCount(0);
  } finally {
    spawnSync('chmod', ['-R', 'u+w', workspace]);
    await app.close();
  }
  expect(await waitForNoElectron(5000)).toEqual([]);
});

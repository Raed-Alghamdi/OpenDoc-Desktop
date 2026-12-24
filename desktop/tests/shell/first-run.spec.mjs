// The first start, as someone who has never seen the app: the welcome with the folder it offers, the creation that can be
// given up, the AI app as the second step, and the card that leads to the first document. Scratch HOMEs, stand-in agents.
import { expect, test } from '@playwright/test';
import { access, chmod, mkdir, readdir, rename, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { launchApp, nativeCalls, newHome, newProfile, newWorkspace, readConfig, setNative, stubNative } from './support/app.mjs';
import { integrationsWorld } from './support/integrations.mjs';
import { fakeTerminal } from './support/agent-standins.mjs';
import { newHold } from './support/hold.mjs';
import { isWorkspaceUrl, libraryReady, slow, waitFor, waitForOpen } from './support/helpers.mjs';
import { waitForNoElectron } from './support/processes.mjs';

const shots = process.env.OPENDOC_FIRST_SHOTS;
const shoot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
const exists = file => access(file).then(() => true, () => false);
const aiWindow = app => app.windows().find(page => page.url().startsWith('app://shell/ai-apps.html'));
const waitForScreen = app => waitFor(() => aiWindow(app), { timeout: 240_000, what: 'the AI apps window' });
const workspacePage = app => waitFor(() => app.windows().find(page => isWorkspaceUrl(page.url())), { timeout: 240_000, what: 'the workspace window' });
const helpItem = (app, label) => app.evaluate(({ Menu }, name) => Menu.getApplicationMenu().items.find(item => item.role === 'help').submenu.items.find(item => item.label === name).click(), label);
const running = text => spawnSync('pgrep', ['-f', text], { encoding: 'utf8' }).stdout.trim();

/** A computer nobody has used the app on: an empty HOME (its Documents folder named `documents`), a fresh profile. */
async function newComputer({ documents, commands = ['claude', 'codex'], hold } = {}) {
  const world = await integrationsWorld({ commands });
  const home = newHome('first-home');
  if (documents) await writeFile(join(home, '.config', 'user-dirs.dirs'), `XDG_DOCUMENTS_DIR="$HOME/${documents}"\n`);
  const folder = join(home, documents ?? 'Documents', 'My OpenDoc');
  const profile = await newProfile('first-profile', undefined, { offerAiApps: true });
  const launch = async () => {
    const app = await launchApp({ profile, args: hold?.args, env: { HOME: home, ...world.appEnvironment, ...hold?.env } });
    await stubNative(app, {});
    return { app, picker: await app.firstWindow() };
  };
  return { world, home, folder, profile, launch };
}

test.describe.configure({ timeout: 600_000 });

test('a first start welcomes, offers a folder in Documents under its local name, and a creation given up leaves nothing', async () => {
  const computer = await newComputer({ documents: 'مستنداتي' });
  const { app, picker } = await computer.launch();
  try {
    await expect(picker.getByRole('heading', { name: 'Welcome to OpenDoc Desktop' })).toBeVisible();
    await expect(picker.locator('#folder')).toHaveText(computer.folder);
    // The buttons that act on the folder say which folder it is to someone who does not see it.
    for (const name of ['Change the folder', 'Create workspace']) {
      await expect(picker.getByRole('button', { name })).toHaveAccessibleDescription(`Your documents will be kept in this folder: ${computer.folder}`);
    }
    await expect(picker.getByRole('button', { name: 'Open existing workspace…' })).toBeVisible();
    await expect(picker.getByRole('heading', { name: 'Recent' })).toBeHidden();
    await shoot(picker, 'welcome-arabic');

    // Another place: a folder that has files in it gets a new one inside; an empty one is used itself.
    const taken = join(computer.home, 'taken');
    await mkdir(taken);
    await writeFile(join(taken, 'letter.txt'), 'x');
    await setNative(app, { openDialog: { canceled: false, filePaths: [taken] } });
    await picker.getByRole('button', { name: 'Change the folder' }).click();
    await expect(picker.locator('#folder')).toHaveText(join(taken, 'My OpenDoc'));
    expect((await nativeCalls(app)).opens.at(-1).defaultPath).toBe(join(computer.home, 'مستنداتي'));

    await picker.getByRole('button', { name: 'Create workspace' }).click();
    await expect(picker.getByRole('heading', { name: 'Creating your workspace' })).toBeFocused();
    await expect(picker.locator('#stage')).toContainText('checking that they work', slow);
    await shoot(picker, 'creating');
    await picker.keyboard.press('Escape');
    await expect(picker.getByText('Cancelled. Nothing was created.')).toBeVisible(slow);
    await expect(picker.getByRole('button', { name: 'Create workspace' })).toBeFocused();
    expect(await readdir(taken)).toEqual(['letter.txt']);
    await waitFor(() => !running(join(taken, 'My OpenDoc')), { what: 'init and what it started to stop' });
    expect(app.windows()).toHaveLength(1);
  } finally { await app.close(); }
});

test('quitting while a workspace is being made leaves no folder behind', async () => {
  const computer = await newComputer();
  const { app, picker } = await computer.launch();
  await picker.getByRole('button', { name: 'Create workspace' }).click();
  await expect(picker.locator('#stage')).toContainText('checking that they work', slow);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()).catch(() => {});
  expect(await waitForNoElectron(30_000)).toEqual([]);
  expect(await exists(join(computer.home, 'Documents'))).toBe(false);
  expect(running(computer.folder)).toBe('');
});

test('a creation the menu started is given up from the welcome, and from its own window when a workspace is open', async () => {
  const computer = await newComputer();
  const { app, picker } = await computer.launch();
  const fileItem = label => app.evaluate(({ Menu }, name) => Menu.getApplicationMenu().items.find(item => item.label === 'File').submenu.items.find(item => item.label === name).click(), label);
  const target = join(computer.home, 'from-menu');
  try {
    await expect(picker.getByRole('button', { name: 'Create workspace' })).toBeVisible();
    await setNative(app, { openDialog: { canceled: false, filePaths: [target] } });
    await fileItem('New Workspace…');
    await expect(picker.locator('#stage')).toContainText('checking that they work', slow);
    await picker.getByRole('button', { name: 'Cancel' }).click();
    await expect(picker.getByText('Cancelled. Nothing was created.')).toBeVisible(slow);
    expect(await exists(target)).toBe(false);

    await setNative(app, { openDialog: { canceled: false, filePaths: [await newWorkspace('first-menu-open')] } });
    await picker.getByRole('button', { name: 'Open existing workspace…' }).click();
    await libraryReady(await workspacePage(app));
    await setNative(app, { openDialog: { canceled: false, filePaths: [target] } });
    await fileItem('New Workspace…');
    const status = await waitFor(() => app.windows().find(page => page.url().startsWith('app://shell/status.html')), { timeout: 120_000, what: 'the progress window' });
    await expect(status.getByRole('heading', { name: 'Creating a workspace' })).toBeVisible();
    await expect(status.locator('#lede')).toContainText('leaves nothing behind');
    await expect(status.locator('#text')).toContainText('from-menu');
    await shoot(status, 'creating-from-menu');
    await status.getByRole('button', { name: 'Cancel' }).click({ noWaitAfter: true }).catch(() => {});
    await waitFor(() => !running(target), { what: 'init to stop' });
    await waitFor(async () => !(await exists(target)), { what: 'the folder to go' });
    expect((await readConfig(computer.profile)).defaultWorkspace).not.toBe(target);
  } finally { await app.close(); }
});

test('one button makes the workspace, one connects the AI app, and the card leads to a first document and goes', async () => {
  const computer = await newComputer();
  await fakeTerminal(computer.world); // with a terminal to start it in, the AI app can be sent to
  const { app, picker } = await computer.launch();
  try {
    await picker.getByRole('button', { name: 'Create workspace' }).click();
    const ai = await waitForScreen(app);
    expect(ai.url()).toBe('app://shell/ai-apps.html?first=1&new=1');
    await expect(ai.getByText('Step 2 of 3')).toBeVisible();
    await expect(ai.getByRole('button', { name: 'Skip' })).toBeVisible();
    await shoot(ai, 'ai-step');
    await ai.getByRole('button', { name: 'Connect Claude Code' }).click();
    await expect(ai.locator('section.result[data-code="connected"]')).toHaveCount(1, { timeout: 60_000 });
    await expect(ai.getByRole('button', { name: 'Connect Claude Code' })).toHaveCount(0);
    await expect(ai.getByRole('button', { name: 'Connect Codex' })).toBeVisible();
    await shoot(ai, 'ai-connected');
    await ai.getByRole('button', { name: 'Continue' }).click({ noWaitAfter: true }).catch(() => {});
    await waitFor(() => !aiWindow(app), { what: 'the AI apps window to close' });
    expect(await exists(join(computer.folder, '.opendoc', 'workspace.json'))).toBe(true);
    expect((await readdir(computer.folder)).filter(name => name.startsWith('.opendoc-'))).toEqual([]);
    expect((await readConfig(computer.profile)).defaultWorkspace).toBe(computer.folder);

    const page = await workspacePage(app);
    await libraryReady(page);
    // Two libraries look alike: the sidebar says which folder this one is.
    await expect(page.locator('.sidebar .workspace-name')).toHaveText('Workspace: My OpenDoc');
    const card = page.locator('.first-document');
    await expect(card.getByRole('heading', { name: 'Make your first document' })).toBeVisible();
    await expect(card).toContainText('your AI app writes it');
    await expect(card.getByRole('button').first()).toHaveText('Describe a document…');
    await shoot(page, 'card');
    // One blue button to a page: the card's, while it is there.
    const fill = locator => locator.evaluate(node => getComputedStyle(node).backgroundColor);
    const create = page.getByRole('button', { name: 'Create document' });
    expect(await fill(create)).not.toBe(await fill(card.getByRole('button', { name: 'Describe a document…' })));
    await card.getByRole('button', { name: 'Describe a document…' }).click();
    await expect(page.getByRole('dialog').getByRole('textbox', { name: /Brief/ })).toBeVisible();
    // The card says "AI app" and the dialog "agent": the dialog says once that they are one.
    await expect(page.getByRole('dialog')).toContainText('Your agent, the AI app you use');
    await page.keyboard.press('Escape');

    // Closed, it stays closed, and the Help menu brings it back.
    await card.getByRole('button', { name: 'Close' }).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Create document' })).toBeFocused();
    await expect(page.getByRole('status').filter({ hasText: 'Help, Getting Started' })).toHaveCount(1);
    await page.getByRole('searchbox').or(page.getByPlaceholder('Search documents')).fill('nothing by this name');
    await page.getByRole('link', { name: /^Templates/ }).click();
    await helpItem(app, 'Getting Started');
    await expect(card).toBeVisible();
    await expect(card.getByRole('heading', { name: 'Make your first document' })).toBeFocused();

    // Filling in a template by hand is two presses from the dialog, and making one ends the card.
    await card.getByRole('button', { name: 'Fill in a template' }).click();
    await shoot(page, 'card-templates');
    // Only what a person can finish is listed.
    await expect(page.getByRole('menuitem', { name: 'Executive brief' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /Invoice|Image story/ })).toHaveCount(0);
    await page.getByRole('menuitem', { name: 'Executive brief' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox', { name: 'Name' }).fill('تقرير يناير');
    await dialog.getByRole('button', { name: 'Create and fill in' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'تقرير يناير' })).toBeVisible(slow);
    await page.evaluate(() => { location.hash = 'library'; });
    await expect(page.getByText('تقرير يناير').first()).toBeVisible(slow);
    await expect(card).toHaveCount(0);
  } finally { await app.close(); }
});

test('with no AI app the step says what one is and where to get it, and the card starts from a template', async () => {
  const computer = await newComputer({ commands: [] });
  const { app, picker } = await computer.launch();
  try {
    await picker.getByRole('button', { name: 'Create workspace' }).click();
    const ai = await waitForScreen(app);
    await expect(ai.getByRole('heading', { name: 'Get an AI app' })).toBeVisible();
    await expect(ai.getByRole('link', { name: /Get Claude Code/ })).toBeVisible();
    await expect(ai.getByText('by filling in a template yourself')).toBeVisible();
    await shoot(ai, 'ai-none');
    for (const link of await ai.getByRole('link').all()) expect((await link.boundingBox()).height).toBeGreaterThanOrEqual(24);
    await ai.getByRole('link', { name: /Get Codex/ }).click();
    await waitFor(async () => (await nativeCalls(app)).external.includes('https://openai.com/codex'), { what: 'the browser to be asked' });
    await ai.getByRole('button', { name: 'Show all AI apps' }).click();
    await expect(ai.locator('li.app')).toHaveCount(6);
    await ai.getByRole('button', { name: 'Continue without one' }).click({ noWaitAfter: true }).catch(() => {});

    const page = await workspacePage(app);
    await libraryReady(page);
    const card = page.locator('.first-document');
    await expect(card).toContainText('found no AI app');
    await expect(card.getByRole('button').first()).toHaveText('Fill in a template');
    await expect(card.getByRole('button', { name: 'About AI apps…' })).toBeVisible();
    await shoot(page, 'card-no-agent');
    // A copied request has its waiting card, which takes the card's place until it is dismissed.
    await card.getByRole('button', { name: 'Describe a document…' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /Copy prompt/ }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('.handoff-card')).toBeVisible();
    await expect(card).toHaveCount(0);
    // Help brings it back beside the waiting card: this is when a newcomer looks for help.
    await helpItem(app, 'Getting Started');
    await expect(card).toBeVisible();
    await expect(page.locator('.handoff-card')).toBeVisible();
    await page.getByRole('button', { name: 'Dismiss' }).click();
    await expect(card).toBeVisible();
  } finally { await app.close(); }
});

test('someone who already has a workspace in that folder opens it with one press, and is offered another beside it', async () => {
  const computer = await newComputer();
  await mkdir(join(computer.home, 'Documents'), { recursive: true });
  await rename(await newWorkspace('first-found'), computer.folder);
  const { app, picker } = await computer.launch();
  try {
    await expect(picker.locator('#found')).toContainText(`You already have a workspace in ${computer.folder}.`);
    await expect(picker.locator('#folder')).toHaveText(`${computer.folder} 2`);
    await expect(picker.getByRole('button', { name: 'Create another workspace' })).toBeVisible();
    await shoot(picker, 'welcome-found');
    await picker.getByRole('button', { name: 'Open it' }).click();
    await waitForOpen(computer.folder);
    await waitForScreen(app);
    expect(aiWindow(app).url()).toBe('app://shell/ai-apps.html?first=1');
  } finally { await app.close(); }
});

test('a Documents folder on a disk that does not answer still welcomes, and offers the usual folder', async () => {
  const hold = newHold();
  const computer = await newComputer({ hold });
  hold.hold('look', join(computer.home, 'Documents'));
  const { app, picker } = await computer.launch();
  try {
    await expect(picker.getByRole('heading', { name: 'Welcome to OpenDoc Desktop' })).toBeVisible({ timeout: 15_000 });
    await expect(picker.locator('#folder')).toHaveText(computer.folder);
  } finally { hold.let('look'); await app.close(); }
});

test('a Documents folder that takes no files says so on the welcome, and another place works', async () => {
  const computer = await newComputer();
  const documents = join(computer.home, 'Documents');
  await mkdir(documents);
  await chmod(documents, 0o555);
  const { app, picker } = await computer.launch();
  try {
    await picker.getByRole('button', { name: 'Create workspace' }).click();
    await expect(picker.locator('#message')).toContainText('OpenDoc cannot write to the folder that holds that one', slow);
    await expect(picker.getByRole('heading', { name: 'Welcome to OpenDoc Desktop' })).toBeVisible();
    expect(await readdir(documents)).toEqual([]);
    const elsewhere = join(computer.home, 'elsewhere');
    await mkdir(join(elsewhere, '.opendoc-new-abc123'), { recursive: true }); // what a creation that was cut off left there
    await setNative(app, { openDialog: { canceled: false, filePaths: [elsewhere] } });
    await picker.getByRole('button', { name: 'Change the folder' }).click();
    await expect(picker.locator('#folder')).toHaveText(elsewhere);
    await picker.getByRole('button', { name: 'Create workspace' }).click();
    await waitForOpen(elsewhere);
    expect((await readdir(elsewhere)).filter(name => name.startsWith('.opendoc-'))).toEqual([]);
  } finally { await app.close(); await chmod(documents, 0o755); }
});

test('a refusal is still there when the progress reaches a slow window late', async () => {
  const computer = await newComputer();
  const documents = join(computer.home, 'Documents');
  await mkdir(documents);
  await chmod(documents, 0o555);
  const { app, picker } = await computer.launch();
  try {
    const button = picker.getByRole('button', { name: 'Create workspace' });
    await expect(button).toBeVisible();
    // As on a busy computer: what the page is sent arrives after the answers to its calls.
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      const send = contents.send.bind(contents);
      globalThis.__arrived = [];
      contents.send = (channel, value) => { setTimeout(() => { send(channel, value); globalThis.__arrived.push(value?.stage ?? channel); }, 500); };
    });
    await button.click();
    await waitFor(async () => (await app.evaluate(() => globalThis.__arrived)).includes('shell:creating'), { what: 'the end of the progress' });
    await expect(picker.locator('#message')).toContainText('OpenDoc cannot write to the folder that holds that one');
    await expect(button).toBeFocused();
  } finally { await app.close(); await chmod(documents, 0o755); }
});

test('quitting while the new workspace is being opened is not held up for as long as the opening', async () => {
  const hold = newHold();
  const computer = await newComputer({ hold });
  const { app, picker } = await computer.launch();
  try {
    await expect(picker.getByRole('button', { name: 'Create workspace' })).toBeVisible();
    hold.hold('look', computer.folder); // made, and then its disk stops answering
    await picker.getByRole('button', { name: 'Create workspace' }).click();
    await expect(picker.getByRole('heading', { name: 'Opening your workspace' })).toBeVisible(slow);
    await app.evaluate(({ app: electron }) => electron.quit()).catch(() => {});
    expect(await waitForNoElectron(30_000)).toEqual([]);
  } finally { hold.let('look'); await app.close().catch(() => {}); }
});

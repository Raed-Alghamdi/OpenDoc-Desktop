// "Send to Claude Code" in the window: from Create and from Comments, with shell-script stand-ins for the terminal, the
// agents and `opendoc` on a scratch PATH that has no node and no npx. No real terminal or agent is started.
// Screenshots go to $OPENDOC_AGENT_SHOTS when it is set.
import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fakeAgent, fakeOpendoc, fakeTerminal, received, started, terminalArguments } from './support/agent-standins.mjs';
import { launchApp, newProfile, newWorkspace, stubNative } from './support/app.mjs';
import { slow, waitFor, waitForOpen } from './support/helpers.mjs';
import { integrationsWorld } from './support/integrations.mjs';
import { unpackedDir } from './support/paths.mjs';
import { appCommandLine } from '../../../src/app/agentPrompts.ts';

const shots = process.env.OPENDOC_AGENT_SHOTS;
const resize = (app, width, height) => app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
/** Light and dark, at the usual size and at the smallest the window goes. */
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

const forget = (world, name) => rm(join(world.root, `${name}.done`), { force: true });
// The main process takes no send within a second of the last one.
const rest = page => page.waitForTimeout(1100);
const dialogOf = page => page.getByRole('dialog', { name: 'Create with your agent' });
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem('opendoc:pending-handoffs') ?? '[]'));
const brief = 'ملخص لمجلس الإدارة عن "الربع الثاني" with $(echo no) and `no` 😀';

test.describe.serial('send to an agent', () => {
  let app; let page; let world; let workspace;
  const openCreate = async () => {
    await page.evaluate(() => { location.hash = '#library'; });
    await page.locator('[data-create-trigger]').first().click();
    await expect(dialogOf(page)).toBeVisible();
  };

  test.beforeAll(async () => {
    world = await integrationsWorld({ commands: [] });
    await fakeAgent(world, 'claude');
    await fakeAgent(world, 'codex');
    await fakeTerminal(world);
    await fakeOpendoc(world.bin);
    workspace = await newWorkspace('agent-send');
    app = await launchApp({ profile: await newProfile('agent-send-profile', { defaultWorkspace: workspace }), env: world.appEnvironment });
    await stubNative(app, {});
    page = await app.firstWindow();
    await waitForOpen(workspace);
    await expect(page.getByText('Welcome to OpenDoc').first()).toBeVisible(slow);
    await resize(app, 1280, 860);
  });
  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('Create offers Send, keeps Copy beside it, and says the app is not set up in the agent', async () => {
    await openCreate();
    const dialog = dialogOf(page);
    await expect(dialog.getByRole('button', { name: 'Send to Claude Code' })).toBeEnabled();
    await expect(dialog.getByRole('button', { name: 'Copy prompt' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Choose another agent' })).toBeVisible();
    await expect(dialog.getByText('OpenDoc isn’t set up in Claude Code yet. Sending still works.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Connect AI apps…' })).toBeVisible();
    await expect(dialog.getByRole('list').first()).toContainText('Send it');
    await dialog.getByRole('textbox', { name: /^Brief/ }).fill(brief);
    expect(await dialog.getByLabel('Prompt').inputValue()).toContain(appCommandLine);
    await shoot(app, page, 'create-send');
    // In a low window the buttons stay in view while the dialog scrolls under them.
    await resize(app, 900, 600);
    await expect(dialog.getByRole('button', { name: 'Send to Claude Code' })).toBeInViewport({ ratio: 1 });
    await resize(app, 1280, 860);
    // Without a connection the dialog itself says why Send is off.
    const hostState = state => app.evaluate(({ BrowserWindow }, value) => BrowserWindow.getAllWindows()[0].webContents.send('opendoc:host-state', value), state);
    await hostState('restarting');
    await expect(dialog.getByText('Connection lost. You can still copy the prompt.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Send to Claude Code' })).toBeDisabled();
    await expect(dialog.getByText(/Sending still works/)).toHaveCount(0);
    await hostState('running');
    await expect(dialog.getByRole('button', { name: 'Send to Claude Code' })).toBeEnabled();
  });

  test('a prompt the page sends without a click or key press goes nowhere, and only the two agents can be named', async () => {
    // Playwright's evaluate counts as a gesture; it lapses after five seconds.
    const stale = await page.evaluate(async () => {
      await new Promise(accept => setTimeout(accept, 5600));
      return window.opendocDesktop.sendToAgent({ app: 'claude', prompt: 'On its own.' });
    });
    expect(stale.ok).toBe(false);
    expect((await page.evaluate(() => window.opendocDesktop.sendToAgent({ app: 'sh', prompt: 'x' }))).message).toMatch(/not an app/);
    await rest(page);
    expect((await page.evaluate(() => window.opendocDesktop.sendToAgent({ app: 'claude', prompt: '--yolo' }))).ok).toBe(false);
    expect(await started(world, 'claude')).toBe(false);
  });

  test('Send starts the agent in the workspace with the prompt as shown, closes the dialog, and the card says so', async () => {
    const dialog = dialogOf(page);
    const prompt = await dialog.getByLabel('Prompt').inputValue();
    await rest(page);
    await dialog.getByRole('button', { name: 'Send to Claude Code' }).click();
    const got = await received(world, 'claude');
    expect(got.prompt).toBe(prompt);
    expect(got.prompt).toContain(brief);
    expect(got.count).toBe(1);
    expect(await realpath(got.cwd)).toBe(await realpath(workspace));
    expect(got.found).toEqual([join(world.bin, 'opendoc')]);
    await expect(dialog).toBeHidden();
    const card = page.locator('.handoff-card');
    await expect(card).toContainText('Waiting for Claude Code');
    await expect(card).toContainText('Sent to Claude Code');
    await expect(card.getByRole('button', { name: 'Copy prompt' })).toBeVisible();
    await expect(page.getByText('Sent to Claude Code. Follow along in your terminal.').first()).toBeVisible();
    expect((await stored(page))[0]).toMatchObject({ sentTo: 'claude', brief: brief.trim() });
    await shoot(app, page, 'card-sent');
  });

  test('what was said about it goes once it is out of date, also while the window is away', async () => {
    const opendoc = (...args) => promisify(execFile)(join(unpackedDir, 'resources', 'cli', 'opendoc'), args, { cwd: workspace, env: { PATH: '/usr/bin:/bin', HOME: world.home, LANG: 'C.UTF-8' }, timeout: 240_000 });
    const sent = page.getByText('Sent to Claude Code. Follow along in your terminal.');
    const ready = page.getByText('Your document is ready in Getting started');
    // The terminal takes the focus. From here no message goes by itself: they wait for the user to come back.
    await page.evaluate(() => { window.dispatchEvent(new Event('blur')); });
    await expect(sent.first()).toBeVisible();
    await opendoc('create', 'board-summary', '--project', 'getting-started', '--title', 'Board summary');
    await opendoc('tags', 'status', 'board-summary', 'draft');
    const card = page.locator('.handoff-card');
    await expect(card).toContainText('Claude Code is writing Board summary', slow);
    await expect(sent.first()).toBeVisible();
    await opendoc('tags', 'status', 'board-summary', 'final');
    await expect(card).toContainText('Ready: Board summary', slow);
    await expect(ready.first()).toBeVisible();
    await expect(sent).toHaveCount(0);
    await page.evaluate(() => { location.hash = '#document/board-summary'; });
    await expect(ready).toHaveCount(0);
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
  });

  test('the menu offers Codex, by keyboard, and the button names the one used last', async () => {
    await openCreate();
    const dialog = dialogOf(page);
    await rest(page);
    await dialog.getByRole('button', { name: 'Choose another agent' }).focus();
    await page.keyboard.press('Enter');
    const item = page.getByRole('menuitem', { name: 'Send to Codex' });
    await expect(item).toBeVisible();
    await shoot(app, page, 'create-menu');
    await item.focus();
    await page.keyboard.press('Enter');
    expect((await received(world, 'codex')).prompt).toContain(appCommandLine);
    await expect(dialog).toBeHidden();
    await openCreate();
    await expect(dialog.getByRole('button', { name: 'Send to Codex' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('Ctrl+Enter sends', async () => {
    await openCreate();
    await rest(page);
    await forget(world, 'codex');
    await dialogOf(page).getByRole('textbox', { name: /^Brief/ }).fill('From the keyboard.');
    await page.keyboard.press('Control+Enter');
    expect((await received(world, 'codex')).prompt).toContain('From the keyboard.');
    await expect(dialogOf(page)).toBeHidden();
  });

  test('a terminal that cannot start says why, keeps the dialog and the brief, and Copy still works', async () => {
    await fakeTerminal(world, 'exit 4\n');
    await openCreate();
    const dialog = dialogOf(page);
    const before = (await stored(page)).length;
    await rest(page);
    await dialog.getByRole('textbox', { name: /^Brief/ }).fill('Not sent.');
    await dialog.getByRole('button', { name: /^Send to / }).click();
    await expect(dialog.getByRole('alert')).toHaveText('The terminal could not be started. xdg-terminal-exec stopped at once (code 4). Copy the prompt instead.');
    await expect(dialog.getByRole('textbox', { name: /^Brief/ })).toHaveValue('Not sent.');
    // The failure is the one thing said under the buttons.
    await expect(dialog.getByText(/Sending still works/)).toHaveCount(0);
    expect((await stored(page)).length).toBe(before);
    await shoot(app, page, 'create-failed');
    await dialog.getByRole('button', { name: 'Copy prompt' }).click();
    await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible();
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await fakeTerminal(world);
  });

  test('Comments offers the same pair; sending says so and does not send twice', async () => {
    await page.evaluate(() => { location.hash = '#document/welcome'; });
    await page.locator('button[data-text-target][aria-label^="Paragraph: Bring your idea"]').first().click(slow);
    await page.getByRole('button', { name: 'Comment on selection' }).click();
    await page.getByLabel('Comment', { exact: true }).fill('اختصر هذه الفقرة. Make it shorter.');
    await page.getByRole('button', { name: 'Add comment' }).click();
    await expect(page.getByRole('button', { name: /^Comments, 1 open/ })).toBeVisible(slow);
    const panel = page.locator('.comment-dock-panel');
    if (!await panel.isVisible()) await page.getByRole('button', { name: /^Comments, 1 open/ }).click();
    const send = panel.getByRole('button', { name: 'Send to Codex' });
    await expect(send).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Copy prompt' })).toBeVisible();
    // In the narrow panel the two halves stay one control: the name is whole and the second half stays narrow.
    await resize(app, 640, 480);
    expect((await panel.getByRole('button', { name: 'Choose another agent' }).boundingBox()).width).toBeLessThan(40);
    expect(await send.locator('span').evaluate(label => label.scrollWidth <= label.clientWidth)).toBe(true);
    await resize(app, 1280, 860);
    await shoot(app, page, 'comments-send');
    await rest(page);
    await forget(world, 'codex');
    await send.click();
    const got = await received(world, 'codex');
    expect(got.prompt).toMatch(/^Apply the open comments on the document .*welcome/);
    expect(got.prompt).toContain(appCommandLine);
    await expect(page.getByText('Sent the comment to Codex. Follow along in your terminal.').first()).toBeVisible();
    await expect(panel.locator('.comment-handoff-status')).toHaveText('Sent to Codex');
    await expect(send).toBeDisabled();
    await expect(send).toBeFocused();
    await shoot(app, page, 'comments-sent');
    await expect(send).toBeEnabled({ timeout: 8000 });
  });

  test('a changed PATH travels with the command when the app\'s own opendoc has to be added', async () => {
    // The app's command is looked for in ~/.local/bin of the module's home.
    await rm(join(world.bin, 'opendoc'));
    await fakeOpendoc(join(world.home, '.local', 'bin'), '# opendoc-desktop agent command (AppImage)\n');
    await forget(world, 'codex');
    await rest(page);
    await page.locator('.comment-dock-panel').getByRole('button', { name: 'Send to Codex' }).click();
    const got = await received(world, 'codex');
    expect(got.found).toEqual([join(world.home, '.local', 'bin', 'opendoc')]);
    expect((await terminalArguments(world))[2]).toBe('/usr/bin/env');
  });

  test('with no agent to start, both places are as they were', async () => {
    await rm(join(world.bin, 'claude'));
    await rm(join(world.bin, 'codex'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const panel = page.locator('.comment-dock-panel');
    await expect(panel.getByRole('button', { name: 'Copy prompt for your agent' })).toBeVisible();
    await expect(panel.getByRole('button', { name: /^Send to/ })).toHaveCount(0);
    await openCreate();
    const dialog = dialogOf(page);
    await expect(dialog.getByRole('button', { name: /Copy prompt/ })).toHaveClass(/primary/);
    await expect(dialog.getByRole('button', { name: /^Send to/ })).toHaveCount(0);
    // The command is still the app's own: what is copied may be pasted anywhere on this computer.
    expect(await dialog.getByLabel('Prompt').inputValue()).toContain(appCommandLine);
    await page.keyboard.press('Escape');
  });
});

test('a read-only workspace offers no Send', async () => {
  const world = await integrationsWorld({ commands: [] });
  await fakeAgent(world, 'claude');
  await fakeTerminal(world);
  await fakeOpendoc(world.bin);
  const workspace = await newWorkspace('agent-read-only');
  const file = join(workspace, 'package.json');
  await writeFile(file, (await readFile(file, 'utf8')).replace(/("opendoc":\s*"[^"]*?)(\d+\.\d+\.)(\d+)/, (_all, head, series, patch) => `${head}${series}${Number(patch) + 8}`));
  const app = await launchApp({ profile: await newProfile('agent-read-only-profile', { defaultWorkspace: workspace }), env: world.appEnvironment });
  try {
    await stubNative(app, {});
    const page = await app.firstWindow();
    await expect(page.locator('.read-only-banner')).toBeVisible(slow);
    await waitFor(async () => (await page.evaluate(() => window.opendocDesktop.agentApps())).length === 0, { what: 'no agents' });
    expect((await page.evaluate(() => window.opendocDesktop.sendToAgent({ app: 'claude', prompt: 'Write.' }))).message).toMatch(/read-only/);
    expect(await started(world, 'claude')).toBe(false);
  } finally { await app.close().catch(() => {}); }
});

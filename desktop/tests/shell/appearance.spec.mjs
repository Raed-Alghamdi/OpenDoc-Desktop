// The workspace page's own boot script (inline in index.html) applies the saved appearance before the first paint. The desktop
// content security policy names that script by its hash, so it runs, and nothing is reported as a violation. In the app the choice
// is one for every window (config.json), written into the page's storage by the preload script before that boot script reads it.
import { expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, newHome, newProfile, newWorkspace, readConfig, stubNative } from './support/app.mjs';
import { isWorkspaceUrl, libraryReady, waitFor, waitForOpen } from './support/helpers.mjs';

const workspacePage = app => app.windows().find(page => isWorkspaceUrl(page.url()));
const violations = app => app.consoleProblems.filter(line => /Content Security Policy|Refused to|violat/i.test(line));

test.describe.serial('the saved appearance is applied by the page\'s boot script', () => {
  let app; let page;

  test.beforeAll(async () => {
    const workspace = await newWorkspace('appearance');
    const profile = await newProfile('appearance-profile', { defaultWorkspace: workspace });
    app = await launchApp({ profile });
    await stubNative(app, {});
    await waitFor(() => workspacePage(app), { timeout: 120_000, what: 'the workspace page' });
    page = workspacePage(app);
    await waitForOpen(workspace);
    await libraryReady(page);
  });

  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('a page load runs without any policy violation', async () => {
    expect(violations(app)).toEqual([]);
  });

  test('a saved dark appearance is set before the app starts, and without a violation', async () => {
    // Record the first time data-appearance is written, and whether the app (React) had drawn anything yet. Only the inline
    // script in <head> can write it while #root is still empty.
    await page.addInitScript(() => {
      const seen = [];
      window.__appearance = seen;
      new MutationObserver(() => {
        const root = document.getElementById('root');
        seen.push({ value: document.documentElement.dataset.appearance, colorScheme: document.documentElement.style.colorScheme, themeColor: document.querySelector('meta[name="theme-color"]')?.content, drawn: Boolean(root?.childElementCount) });
      }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-appearance'] }); // The root element does not exist yet when this runs.
    });
    await page.evaluate(() => localStorage.setItem('opendoc-appearance', 'dark'));
    app.consoleProblems.length = 0;
    await page.reload();
    await libraryReady(page);
    const seen = await page.evaluate(() => window.__appearance);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toEqual({ value: 'dark', colorScheme: 'dark', themeColor: '#181818', drawn: false });
    expect(await page.evaluate(() => document.documentElement.dataset.appearance)).toBe('dark');
    // Nobody had chosen for the whole app yet, so the workspace's stored choice became the app's.
    await expect.poll(async () => (await readConfig(app.profile)).appearance).toBe('dark');
    expect(violations(app)).toEqual([]);
  });

  test('a saved light appearance is applied the same way', async () => {
    // The app-wide choice (dark, adopted above) wins over the page's storage, so light is chosen the way the page chooses it.
    await page.evaluate(() => window.opendocDesktop.setAppearance('light'));
    app.consoleProblems.length = 0;
    await page.reload();
    await libraryReady(page);
    const seen = await page.evaluate(() => window.__appearance);
    expect(seen[0]).toEqual({ value: 'light', colorScheme: 'light', themeColor: '#f8f8f8', drawn: false });
    expect(violations(app)).toEqual([]);
    await page.evaluate(() => localStorage.removeItem('opendoc-appearance'));
  });

  test('the page still cannot run any other inline script', async () => {
    const ran = await page.evaluate(async () => {
      const script = document.createElement('script');
      script.textContent = 'window.__other = 1';
      document.head.append(script);
      await new Promise(accept => setTimeout(accept, 300));
      return window.__other ?? null;
    });
    expect(ran).toBeNull();
  });
});

// One choice of light or dark for the whole app: made in the workspace, seen in every window, kept across a restart and
// carried into a second workspace, whose own storage never had it.
test.describe.serial('light or dark is one choice for every window', () => {
  let app; let page; let first; let second; let profile; let home;

  const dark = target => target.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const background = target => target.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const nativeState = () => app.evaluate(({ BrowserWindow, nativeTheme }) => ({ source: nativeTheme.themeSource, windows: BrowserWindow.getAllWindows().map(window => window.getBackgroundColor().toLowerCase()) }));
  const shellWindow = name => app.windows().find(window => window.url().startsWith(`app://shell/${name}`));
  const menu = label => app.evaluate(({ Menu }, name) => {
    const find = items => items.flatMap(item => item.label === name ? [item] : find(item.submenu?.items ?? []));
    find(Menu.getApplicationMenu().items)[0].click();
  }, label);
  const start = async () => {
    app = await launchApp({ profile, env: { HOME: home }, colorScheme: null });
    await stubNative(app, {});
    await waitFor(() => workspacePage(app), { timeout: 120_000, what: 'the workspace page' });
    page = workspacePage(app);
  };
  const choose = async name => {
    await page.getByRole('combobox', { name: /^Appearance:/ }).click();
    await page.getByRole('option', { name }).click();
  };

  test.beforeAll(async () => {
    first = await newWorkspace('appearance-first');
    second = await newWorkspace('appearance-second');
    profile = await newProfile('appearance-shared', { defaultWorkspace: first });
    home = newHome('appearance-home');
    await start();
    await waitForOpen(first);
    await libraryReady(page);
  });

  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('choosing Dark in the workspace turns the backups window dark, and the windows\' own background with it', async () => {
    await menu('Workspace Backups…');
    await waitFor(() => shellWindow('backups.html'), { what: 'the backups window' });
    const backups = shellWindow('backups.html');
    await expect(backups.getByRole('heading', { name: 'Workspace backups' })).toBeVisible();
    await choose('Light');
    await expect.poll(async () => (await readConfig(profile)).appearance).toBe('light');
    await expect.poll(() => background(backups)).toBe('rgb(248, 248, 248)');
    await choose('Dark');
    await expect.poll(() => dark(backups)).toBe(true);
    await expect.poll(() => background(backups)).toBe('rgb(24, 24, 24)');
    await expect.poll(async () => (await readConfig(profile)).appearance).toBe('dark');
    await expect.poll(nativeState).toEqual({ source: 'dark', windows: ['#181818', '#181818'] });
  });

  test('a restart keeps it, and a second workspace opens dark before anything is drawn', async () => {
    await app.close();
    await writeFile(join(profile, 'config.json'), JSON.stringify({ ...(await readConfig(profile)), lastWorkspace: second }));
    await start();
    await waitForOpen(second);
    await libraryReady(page);
    expect(await page.evaluate(() => [localStorage.getItem('opendoc-appearance'), document.documentElement.dataset.appearance])).toEqual(['dark', 'dark']);
    expect((await nativeState()).source).toBe('dark');
    // The first write of data-appearance, seen on a reload: dark, with nothing drawn yet.
    await page.addInitScript(() => {
      window.__first = [];
      new MutationObserver(() => window.__first.push({ value: document.documentElement.dataset.appearance, drawn: Boolean(document.getElementById('root')?.childElementCount) })).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-appearance'] });
    });
    await page.evaluate(() => localStorage.setItem('opendoc-appearance', 'light')); // a stale value of this workspace's own
    await page.reload();
    await libraryReady(page);
    expect(await page.evaluate(() => window.__first[0])).toEqual({ value: 'dark', drawn: false });
    expect(await page.evaluate(() => window.__first.every(entry => entry.value === 'dark'))).toBe(true);
  });

  test('a choice made elsewhere in the app reaches the open page', async () => {
    // What DesktopShell.setAppearance (the Settings window's call) sends to the page.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.mainFrame.send('opendoc:appearance', 'light'));
    await expect.poll(() => page.evaluate(() => [localStorage.getItem('opendoc-appearance'), document.documentElement.dataset.appearance])).toEqual(['light', 'light']);
    await expect(page.getByRole('combobox', { name: 'Appearance: Light' })).toBeVisible();
  });

  test('a saved dark choice opens the chooser dark, window background included', async () => {
    await app.close();
    profile = await newProfile('appearance-picker', { appearance: 'dark' });
    app = await launchApp({ profile, colorScheme: null });
    const picker = await app.firstWindow();
    await expect(picker.getByRole('heading', { name: 'Welcome to OpenDoc Desktop' })).toBeVisible();
    expect(await dark(picker)).toBe(true);
    expect(await background(picker)).toBe('rgb(24, 24, 24)');
    expect(await nativeState()).toEqual({ source: 'dark', windows: ['#181818'] });
  });
});

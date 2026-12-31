// The look of the app's own windows: the pieces of renderer/shell.css work by keyboard without scripts, text and control
// edges have the contrast they need in light, dark and increased contrast, and the six windows fit a small screen with
// Arabic names and very long paths. The main process's answers to the pages are replaced here, so every window can be
// shown with the same awkward data. Screenshots go to $OPENDOC_H1_SHOTS when it is set.
import { expect, test } from '@playwright/test';
import { readFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchApp, newProfile, newWorkspace, stubNative } from './support/app.mjs';
import { isWorkspaceUrl, libraryReady, waitFor, waitForOpen } from './support/helpers.mjs';

const shots = process.env.OPENDOC_H1_SHOTS;
const shoot = async (page, name, options = {}) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), ...options }); };
const specimen = fileURLToPath(new URL('./support/specimen.html', import.meta.url));

const arabic = 'مستندات مركز زراعة الأعضاء';
const long = `/home/someone/Documents/Shared with the whole department/2026/Quarter four/${arabic}/a-very-long-folder-name-with-no-spaces-anywhere-in-it-to-force-wrapping-0123456789`;

const claude = {
  id: 'claude', name: 'Claude Code', installed: true, executable: `${long}/bin/claude`, canConnect: true,
  targets: [{ id: 'claude', label: '~/.claude', state: 'available', note: 'The claude command in a terminal uses this folder.' }, { id: 'claude@w', label: `~/.claude-${arabic}`, state: 'connected', managed: true, stale: true, note: 'OpenDoc is set up here.' }],
  badges: [{ kind: 'installed', text: 'Installed' }, { kind: 'connected', text: 'Connected in 1 of 2 folders' }],
};

const fake = {
  recent: [{ name: arabic, path: long, exists: true }, { name: 'Reports', path: '/home/someone/Reports', exists: true }, { name: 'تقارير 2026 Annual', path: `/media/disk/${arabic}/تقارير 2026 Annual`, exists: false }],
  'pending-pack': null,
  'crash-info': { workspace: long, reason: '' },
  'status-info': { title: `Upgrading ${arabic}`, lede: 'Please wait. Your documents are backed up first, then checked with the new version.', text: 'Copying the workspace to a backup (1,240 of 3,900 files)…' },
  'result-info': { failures: [{ label: `Document ${arabic}`, message: 'تعذر عرض الصفحة 3: the table does not fit on one page.' }, { label: 'Document quarterly-review', message: `Could not read ${long}/documents/quarterly-review/index.tsx` }], to: '0.7.0', backup: { directory: `${long}/.local/share/opendoc-desktop/backups/upgrade-${arabic}-2026-12-24` }, canOpen: true },
  backups: { notices: [`${arabic}: a restore that was interrupted was undone.`], rows: [
    { name: `upgrade-${arabic}-20261224-101500`, source: long, time: '2026-12-24T07:15:00Z', dateText: '24 December at 10:15', kind: 'upgrade', title: 'Before an upgrade to OpenDoc 0.7', versionText: 'OpenDoc 0.6', sizeText: '12.4 MB, 310 files', folder: 'gone', problem: null },
    { name: 'before-restore-reports-20261201-090000', source: '/home/someone/Reports', time: '2026-12-01T06:00:00Z', dateText: '1 December at 09:00', kind: 'before-restore', title: 'Before restoring the backup of 30 November at 18:20', versionText: 'OpenDoc 0.7', sizeText: '1.1 MB, 42 files', folder: 'workspace', problem: null },
    { name: 'reports-20261102-080000', source: '/home/someone/Reports', time: '2026-11-02T05:00:00Z', dateText: '2 November at 08:00', kind: 'upgrade', title: 'Before an upgrade to OpenDoc 0.6', versionText: 'OpenDoc 0.5', sizeText: '900 KB, 40 files', folder: 'workspace', problem: 'It is incomplete: some of its files are missing or cut short.' },
    { name: 'broken-20261001-080000', source: null, time: null, dateText: null, kind: null, title: 'broken-20261001-080000', versionText: null, sizeText: null, folder: null, problem: 'It is damaged: its description cannot be read.' },
  ] },
  'ai-apps-overview': { apps: [claude, { id: 'codex', name: 'Codex', badges: [{ kind: 'broken', text: 'Needs attention' }] }, { id: 'cursor', name: 'Cursor', badges: [{ kind: 'absent', text: 'Not installed' }] }], tryPrompt: 'Make a one-page PDF with OpenDoc: a short memo titled Test.', other: { skillFolder: `${long}/integrations/skills/opendoc`, skillFolderExists: true, command: '/usr/bin/opendoc' } },
};
const ready = async page => { await page.evaluate(() => document.fonts.ready); };
/** The one shell window of this launch loads `name`; resolves its page once the script has filled it. */
async function show(app, page, name, filled) {
  await app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows()[0].loadURL(url), `app://shell/${name}.html`);
  await page.waitForURL(`app://shell/${name}.html`);
  await expect(page.locator(filled).first()).toBeVisible();
  await ready(page);
}
const resize = (app, width, height) => app.evaluate(({ BrowserWindow }, size) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(320, 240); window.setContentSize(...size); }, [width, height]);
const theme = async (app, page, value) => {
  await app.evaluate(({ nativeTheme }, next) => { nativeTheme.themeSource = next; }, value);
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(value === 'dark');
};
/** Nothing is wider than the window, and nothing scrolls sideways. */
const sideways = page => page.evaluate(() => {
  const wide = [...document.querySelectorAll('main *')].filter(node => { const box = node.getBoundingClientRect(); return box.width && !node.closest('.sr-only') && (box.right > innerWidth + 1 || box.left < -1); });
  return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, elements: wide.map(node => `${node.tagName}.${node.className}`).slice(0, 5) };
});

/** Contrast of every visible piece of text against what is behind it, and of the edges that show a control or its state. */
const contrast = page => page.evaluate(() => {
  const parse = value => { const n = value.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0]; return { rgb: n.slice(0, 3), alpha: n[3] ?? 1 }; };
  const light = rgb => { const [r, g, b] = rgb.map(v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [high, low] = [light(a), light(b)].sort((x, y) => y - x); return (high + 0.05) / (low + 0.05); };
  const behind = node => { for (let at = node; at; at = at.parentElement) { const { rgb, alpha } = parse(getComputedStyle(at).backgroundColor); if (alpha) return rgb; } return parse(getComputedStyle(document.documentElement).backgroundColor).rgb; };
  const text = []; const controls = [];
  for (const node of document.querySelectorAll('body *')) {
    const style = getComputedStyle(node);
    if (!node.checkVisibility() || node.closest('.sr-only, :disabled')) continue;
    if (![...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim()) && node.tagName !== 'SELECT') continue;
    text.push({ what: `${node.tagName}.${node.className} ${node.textContent.trim().slice(0, 30)}`, ratio: ratio(parse(style.color).rgb, behind(node)) });
  }
  const edge = (node, value, against, what) => controls.push({ what, ratio: ratio(parse(value).rgb, against) });
  for (const node of document.querySelectorAll('input.switch:not(:disabled)')) {
    const style = getComputedStyle(node); const thumb = getComputedStyle(node, '::before').backgroundColor;
    edge(node, style.borderTopColor, behind(node.parentElement), `switch edge ${node.checked}`);
    edge(node, thumb, parse(style.backgroundColor).rgb, `switch thumb ${node.checked}`);
  }
  for (const node of document.querySelectorAll('fieldset.segmented, select, input[type=text]')) edge(node, getComputedStyle(node).borderTopColor, behind(node.parentElement), `${node.tagName} edge`);
  for (const node of document.querySelectorAll('.segmented input:checked + span')) edge(node, getComputedStyle(node).borderTopColor, behind(node), 'chosen segment edge');
  const root = getComputedStyle(document.documentElement);
  const probe = document.body.appendChild(document.createElement('i'));
  for (const surface of ['--background', '--surface-raised']) {
    probe.style.background = root.getPropertyValue(surface); probe.style.color = root.getPropertyValue('--focus-ring');
    edge(probe, getComputedStyle(probe).color, parse(getComputedStyle(probe).backgroundColor).rgb, `focus ring on ${surface}`);
  }
  probe.remove();
  return { text, controls };
});
async function expectContrast(page, where) {
  const found = await contrast(page);
  expect(found.text.length, where).toBeGreaterThanOrEqual(3);
  expect(found.text.filter(item => item.ratio < 4.5), `${where}: text under 4.5:1`).toEqual([]);
  expect(found.controls.filter(item => item.ratio < 3), `${where}: control edges under 3:1`).toEqual([]);
  return { text: Math.min(...found.text.map(item => item.ratio)), controls: Math.min(...found.controls.map(item => item.ratio)) };
}

test.describe.serial('the app\'s own windows', () => {
  let app; let page;

  test.beforeAll(async () => {
    app = await launchApp({ profile: await newProfile('look'), colorScheme: null });
    await stubNative(app, {});
    page = await app.firstWindow();
    await app.evaluate(({ ipcMain }, { answers, one }) => {
      const set = (name, run) => { ipcMain.removeHandler(`shell:${name}`); ipcMain.handle(`shell:${name}`, run); };
      for (const [name, value] of Object.entries(answers)) set(name, () => value);
      set('ai-apps-app', () => ({ ok: true, app: one }));
    }, { answers: fake, one: claude });
  });

  test.afterAll(async () => { await app?.close().catch(() => {}); });

  test('the pieces work by keyboard without scripts, in the workspace\'s faces', async () => {
    await resize(app, 700, 900);
    await theme(app, page, 'light');
    await show(app, page, 'picker', 'ul.recent li');
    const html = await readFile(specimen, 'utf8');
    await page.evaluate(body => { document.querySelector('main').innerHTML = body; }, html);
    await ready(page);
    const toggle = page.getByRole('switch', { name: 'Notifications' });
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect(toggle).not.toBeChecked();
    await page.keyboard.press('Space');
    await expect(toggle).toBeChecked();
    await page.getByRole('radio', { name: 'System' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('radio', { name: 'Light' })).toBeChecked();
    await expect(page.getByRole('radio', { name: 'Light' })).toBeFocused();
    await page.getByRole('combobox', { name: 'Workspace for agents' }).focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('combobox', { name: 'Workspace for agents' })).toHaveValue('Reports');
    expect(await page.evaluate(() => [...document.fonts].filter(face => face.status === 'loaded').map(face => face.family.replaceAll('"', '')))).toEqual(expect.arrayContaining(['OpenDoc UI', 'OpenDoc UI Arabic']));
    expect(await page.evaluate(() => getComputedStyle(document.body).fontSize)).toBe('13px');
  });

  test('text and control edges have their contrast in light, dark and increased contrast', async () => {
    // No transitions, so a colour is never measured half way from one theme to the other.
    await page.emulateMedia({ colorScheme: null, reducedMotion: 'reduce' });
    for (const scheme of ['light', 'dark']) {
      await theme(app, page, scheme);
      await page.evaluate(() => document.activeElement?.blur());
      await shoot(page, `pieces-${scheme}`, { fullPage: true, animations: 'disabled' });
      console.log(`contrast ${scheme}, lowest:`, JSON.stringify(await expectContrast(page, `pieces ${scheme}`)));
      await page.emulateMedia({ contrast: 'more' });
      console.log(`contrast ${scheme} more, lowest:`, JSON.stringify(await expectContrast(page, `pieces ${scheme}, more contrast`)));
      await shoot(page, `pieces-${scheme}-more-contrast`, { fullPage: true });
      await page.emulateMedia({ contrast: null });
    }
    await page.emulateMedia({ reducedMotion: null });
  });

  test('reduced motion stops every transition, and forced colours keep the switch and the choice visible', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('button')).transitionDuration)).toBe('0s');
    await page.emulateMedia({ reducedMotion: null, forcedColors: 'active' });
    const seen = await page.evaluate(() => {
      const chosen = document.querySelector('.segmented input:checked + span'); const other = document.querySelector('.segmented input:not(:checked) + span');
      return { chosen: getComputedStyle(chosen).backgroundColor, other: getComputedStyle(other).backgroundColor };
    });
    expect(seen.chosen).not.toBe(seen.other);
    await shoot(page, 'pieces-forced-colors');
    await page.emulateMedia({ forcedColors: null });
  });

  const windows = [
    ['picker', 'ul.recent li', [760, 660]],
    ['crash', '#workspace bdi', [1100, 760]],
    ['status', '#text', [520, 300]],
    ['result', '#failures li', [720, 700]],
    ['backups', 'li[data-backup]', [960, 560]],
    ['ai-apps', 'li.app', [800, 760]],
  ];
  for (const [name, filled, normal] of windows) {
    test(`${name}: light and dark, at its own size and small, fits and keeps its contrast`, async () => {
      for (const scheme of ['light', 'dark']) {
        await theme(app, page, scheme);
        for (const [label, size] of [['normal', normal], ['small', name === 'status' ? [420, 300] : [640, 480]]]) {
          await resize(app, ...size);
          await show(app, page, name, filled);
          await expect.poll(() => page.evaluate(() => innerWidth)).toBe(size[0]);
          expect(await sideways(page), `${name} ${scheme} ${label}`).toEqual({ page: 0, elements: [] });
          await shoot(page, `${name}-${scheme}-${label}`);
          await expectContrast(page, `${name} ${scheme}`);
        }
      }
      if (name !== 'ai-apps') return;
      // An app's page and the "Other app" page, small.
      await page.locator('li.app[data-app="claude"] button').click();
      await expect(page.locator('li.target')).toHaveCount(2);
      expect(await sideways(page)).toEqual({ page: 0, elements: [] });
      await shoot(page, 'ai-apps-claude-dark-small');
      await theme(app, page, 'light');
      await resize(app, 800, 760);
      await shoot(page, 'ai-apps-claude-light-normal');
      await page.getByRole('button', { name: /all AI apps/i }).click();
      await page.locator('li.app[data-app="other"] button').click();
      await expect(page.locator('#other-skill')).toBeVisible();
      expect(await sideways(page)).toEqual({ page: 0, elements: [] });
      await shoot(page, 'ai-apps-other-light-normal');
    });
  }

  test('the window that waits for an installer: its words stay where they are, whatever it says', async () => {
    const answer = info => app.evaluate(({ ipcMain }, value) => { ipcMain.removeHandler('shell:status-info'); ipcMain.handle('shell:status-info', () => value); }, info);
    const places = () => Promise.all(['#title', '#text'].map(async words => (await page.locator(words).boundingBox()).y));
    const asks = { title: 'Installing the update', lede: 'OpenDoc Desktop restarts by itself when it is done.', text: 'Enter your password when your system asks for it.', cancel: true };
    await resize(app, 520, 300);
    await answer(asks);
    await show(app, page, 'status', '#cancel');
    const before = await places();
    for (const next of [
      { text: 'This can take a minute.' }, { text: 'Still installing. It may be waiting for another installation.' },
      { lede: null, text: 'Cancelling…' }, { title: 'The update was not installed', lede: null, text: 'Opening the workspace…' },
    ]) {
      await answer({ ...asks, cancel: false, ...next });
      await expect(page.locator('#text')).toHaveText(next.text);
      await expect(page.locator('#lede')).toBeVisible({ visible: !('lede' in next) });
      expect(await places(), next.text).toEqual(before);
    }
    await answer(fake['status-info']);
  });

  test('Arabic names and paths take their own direction, and a path reads left to right', async () => {
    await show(app, page, 'picker', 'ul.recent li');
    const first = page.locator('ul.recent li').first();
    await expect(first.locator('.name bdi')).toHaveAttribute('dir', 'auto');
    await expect(first.locator('.name bdi')).toHaveAttribute('lang', 'ar');
    // The name reads right to left and still starts where the English ones do.
    const [name, path] = await Promise.all([first.locator('.name bdi').boundingBox(), first.locator('.path').boundingBox()]);
    expect(Math.abs(name.x - path.x)).toBeLessThan(2);
    await expect(first.locator('.path')).toHaveAttribute('dir', 'ltr');
    await expect(first.locator('.path')).toHaveText(long);
    expect(await first.locator('.path bdi').allTextContents()).toContain(arabic);
  });
  test('Restore… shows its progress, waits, and says what became of it; an empty list and a failed one say so', async () => {
    await theme(app, page, 'light');
    await resize(app, 960, 640);
    const set = (name, body) => app.evaluate(({ ipcMain }, next) => { ipcMain.removeHandler(`shell:${next.name}`); ipcMain.handle(`shell:${next.name}`, eval(next.body)); }, { name, body });
    // A restore that is half done until the test lets it finish.
    await set('backup-restore', '() => new Promise(resolve => { globalThis.__finish = resolve; })');
    await set('backup-restore-state', "() => ({ text: 'Putting the files back…', done: 3, total: 8 })");
    await show(app, page, 'backups', 'li[data-backup]');
    const restore = page.getByRole('button', { name: 'Restore the backup of Reports from 1 December at 09:00' });
    await restore.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'Putting the files back…' })).toBeVisible();
    await expect(page.getByRole('progressbar', { name: 'Restore progress' })).toHaveAttribute('value', '0.375');
    for (const button of await page.locator('li button').all()) await expect(button).toBeDisabled();
    // The keyboard is not dropped while every button is off.
    await expect(page.getByRole('group', { name: 'Putting the files back…' })).toBeFocused();
    await page.keyboard.press('Escape'); // not while files are being put back
    await expect(page.locator('li[data-backup]')).toHaveCount(4);
    await shoot(page, 'backups-restoring');
    await app.evaluate((_electron, path) => globalThis.__finish({ ok: true, copy: 'before-restore-reports-20261201-090000', path, message: '"Reports" is restored. It was not opened. The files from just before are in this folder:' }), `${long}/backups/before-restore`);
    await expect(page.locator('#message')).toContainText('is restored');
    await expect(page.locator('#message .mono')).toHaveAttribute('dir', 'ltr');
    await expect(page.locator('#message .mono')).toHaveText(`${long}/backups/before-restore`);
    await expect(page.getByRole('button', { name: 'Show the files from just before the restore' })).toBeVisible();
    await expect(restore).toBeFocused();
    await expect(page.locator('#working')).toBeHidden();
    await shoot(page, 'backups-restored');
    await set('backup-restore', "() => ({ ok: false, message: 'Another OpenDoc command is working in this workspace. Wait for it to finish, then try again.' })");
    await restore.click();
    await expect(page.locator('#message.error')).toContainText('Another OpenDoc command');
    await resize(app, 640, 480);
    await page.emulateMedia({ colorScheme: null, reducedMotion: 'reduce' }); // no colour half way between two themes
    await theme(app, page, 'dark');
    await shoot(page, 'backups-refused-dark-small');
    expect(await sideways(page)).toEqual({ page: 0, elements: [] });
    await expectContrast(page, 'backups with a refusal');
    await page.emulateMedia({ reducedMotion: null });
    await set('backups', '() => ({ rows: [], notices: [] })');
    await show(app, page, 'backups', '.empty');
    await expect(page.locator('.empty')).toContainText('No backups yet.');
    await set('backups', "() => { throw new Error('the folder cannot be read'); }");
    await show(app, page, 'backups', '.empty');
    await expect(page.getByRole('alert')).toHaveText('The backups could not be read: the folder cannot be read');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    // A workspace whose folder is gone and whose only backup cannot be restored is not told that Restore… helps.
    const stuck = { notices: [], rows: [{ ...fake.backups.rows[2], folder: 'gone' }] };
    await set('backups', `() => (${JSON.stringify(stuck)})`);
    await show(app, page, 'backups', 'li[data-backup]');
    await expect(page.locator('.folder-note')).toHaveText('The folder is not there any more.');
    await set('backups', `() => (${JSON.stringify(fake.backups)})`);
    await set('backup-restore-state', '() => null');
    await theme(app, page, 'light');
  });

  test('the keyboard is never dropped, and Escape goes one step back', async () => {
    await theme(app, page, 'light');
    await resize(app, 800, 600);
    const answer = (name, value) => app.evaluate(({ ipcMain }, next) => { ipcMain.removeHandler(`shell:${next.name}`); ipcMain.handle(`shell:${next.name}`, () => next.value); }, { name, value });
    // A workspace that did not open: the keyboard is on what the message offers.
    await answer('open', { ok: false, code: 'stale-lock', message: 'The workspace has a stale lock.' });
    await show(app, page, 'picker', 'ul.recent li');
    await page.locator('ul.recent .open').first().focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Clear stale lock' })).toBeFocused();

    // A slow answer on the crash page: its buttons were disabled, and the one that was used has the keyboard again.
    await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('shell:retry'); ipcMain.handle('shell:retry', () => new Promise(resolve => setTimeout(resolve, 500, { ok: false, message: 'It stopped again.' }))); });
    await show(app, page, 'crash', '#workspace bdi');
    const retry = page.getByRole('button', { name: 'Try again' });
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status')).toHaveText('It stopped again.');
    await expect(retry).toBeFocused();

    // Connecting and disconnecting: the keyboard goes to the result.
    const outcome = { results: [{ app: 'claude', target: 'claude', name: 'Claude Code', ok: true, code: 'connected', summary: 'Done.', steps: [] }] };
    await answer('ai-apps-disconnect', outcome);
    await show(app, page, 'ai-apps', 'li.app');
    await page.locator('li.app[data-app="claude"] button').focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: /^Disconnect Claude Code/ }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Result' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('li.app[data-app="claude"] button')).toBeFocused();

    // Nothing left to connect: there is no dead Connect button.
    await answer('ai-apps-app', { ok: true, app: { ...claude, targets: claude.targets.filter(target => target.state === 'connected') } });
    await page.keyboard.press('Enter');
    await expect(page.locator('li.target')).toHaveCount(1);
    await expect(page.locator('#connect')).toBeHidden();
    await answer('ai-apps-app', { ok: true, app: claude });

    // The backups are grouped by workspace, each button says which backup, a damaged one has no Restore, and Escape closes the window.
    await show(app, page, 'backups', 'li[data-backup]');
    await expect(page.getByRole('region', { name: 'Reports' }).locator('li[data-backup]')).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Restore the backup of Reports from 1 December at 09:00' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show files of the backup of Reports from 2 November at 08:00' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Restore the backup of Reports from 2 November/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Restore/ })).toHaveCount(2);
    const closed = page.waitForEvent('close');
    // The window can be gone before the key is let go, which the driver reports as an error.
    await page.keyboard.press('Escape').catch(() => {});
    await closed;
  });
});

test('a long Arabic name of the library begins with its first words in the sidebar, and a short one stays at the left', async () => {
  const workspace = await newWorkspace('look-name');
  const named = join(dirname(workspace), 'مستندات الإدارة العامة لشؤون التبرع بالأعضاء وزراعتها والمتابعة السريرية للمرضى 2026');
  await rename(workspace, named);
  const app = await launchApp({ profile: await newProfile('look-name-profile', { defaultWorkspace: named }) });
  await stubNative(app, {});
  await waitFor(() => app.windows().find(item => isWorkspaceUrl(item.url())), { timeout: 120_000, what: 'the workspace page' });
  const page = app.windows().find(item => isWorkspaceUrl(item.url()));
  await libraryReady(page);
  let name = page.locator('.workspace-name bdi').first();
  /** Where the line of the name ends and where its first word stands. */
  const edges = () => name.evaluate(element => {
    const line = element.parentElement.getBoundingClientRect(), range = document.createRange();
    range.setStart(element.firstChild, 0);
    range.setEnd(element.firstChild, element.textContent.indexOf(' ') > 0 ? element.textContent.indexOf(' ') : element.textContent.length);
    const word = range.getBoundingClientRect();
    return { left: line.left + 12, right: line.right - 12, wordLeft: word.left, wordRight: word.right };
  });
  const firstWordShows = async () => {
    const at = await edges();
    expect(at.wordLeft).toBeGreaterThanOrEqual(at.left - 1);
    expect(at.wordRight).toBeLessThanOrEqual(at.right + 1);
  };
  await firstWordShows();
  await shoot(page, 'name-long-arabic');
  // The other names, put in the page's own element: only the style is under test here.
  for (const [label, text] of [['short-arabic', 'مستنداتي'], ['short-latin', 'My OpenDoc'], ['long-latin', 'Quarterly reports of the whole transplant department 2026'], ['mixed', 'تقارير 2026 Annual reports of the whole department in the central region']]) {
    await name.evaluate((element, value) => { element.textContent = value; }, text);
    if (label.startsWith('short')) {
      const at = await edges();
      expect(Math.abs(Math.min(at.wordLeft, await name.evaluate(element => { const range = document.createRange(); range.selectNodeContents(element); return range.getBoundingClientRect().left; })) - at.left), label).toBeLessThan(2);
    } else await firstWordShows();
    await shoot(page, `name-${label}`);
  }
  await resize(app, 640, 480);
  await page.getByRole('button', { name: 'Open sidebar' }).click();
  name = page.getByRole('dialog').locator('.workspace-name bdi');
  await expect(name).toBeVisible();
  await name.evaluate(element => { element.textContent = 'مستندات الإدارة العامة لشؤون التبرع بالأعضاء وزراعتها 2026'; });
  await firstWordShows();
  await shoot(page, 'name-small');
  await app.close();
});

test.describe('the workspace page beside them', () => {
  test.skip(!shots, 'screenshots only');
  test('light and dark', async () => {
    const workspace = await newWorkspace('look-workspace');
    const app = await launchApp({ profile: await newProfile('look-beside', { defaultWorkspace: workspace }), colorScheme: null });
    await stubNative(app, {});
    await waitFor(() => app.windows().find(item => isWorkspaceUrl(item.url())), { timeout: 120_000, what: 'the workspace page' });
    const page = app.windows().find(item => isWorkspaceUrl(item.url()));
    await waitForOpen(workspace);
    await libraryReady(page);
    for (const scheme of ['light', 'dark']) {
      await app.evaluate(({ nativeTheme }, next) => { nativeTheme.themeSource = next; }, scheme);
      for (const [label, size] of [['normal', [1100, 760]], ['small', [640, 480]]]) {
        await resize(app, ...size);
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(size[0]);
        await page.waitForTimeout(400);
        await shoot(page, `workspace-${scheme}-${label}`);
      }
    }
    await app.close();
  });
});

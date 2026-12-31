// Another `opendoc` before the app's on the user's PATH: the app says so once, in its window, and leaves the file alone. At the first
// start after an update it says that first.
// The app is started as an AppImage (the APPIMAGE variable), with a scratch HOME and a stand-in shell whose PATH has an
// npm package's command first.
import { expect, test } from '@playwright/test';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchApp, nativeCalls, newHome, newProfile, newWorkspace, readConfig, stubNative } from './support/app.mjs';
import { libraryReady, waitFor, waitForOpen } from './support/helpers.mjs';

test('an older opendoc first on the PATH is reported once, after the news of an update, and not run or changed', async () => {
  // Started as an AppImage, the app copies its runtime before the first window: slow on a busy machine.
  test.setTimeout(300_000);
  const workspace = await newWorkspace('hidden');
  const home = newHome('hidden-home');
  const npm = join(home, 'npm');
  const cli = join(npm, 'lib', 'node_modules', 'opendoc', 'bin', 'opendoc.mjs');
  const found = join(npm, 'bin', 'opendoc');
  await mkdir(join(cli, '..'), { recursive: true });
  await mkdir(join(npm, 'bin'), { recursive: true });
  const content = `#!/bin/sh\ntouch '${join(home, 'RAN')}'\n`;
  await writeFile(cli, content, { mode: 0o755 });
  await writeFile(join(cli, '..', '..', 'package.json'), JSON.stringify({ name: 'opendoc', version: '0.5.2' }));
  await symlink(cli, found);
  const appImage = join(home, 'opendoc-desktop.AppImage');
  await writeFile(appImage, '#!/bin/sh\n', { mode: 0o755 });
  // The shell takes a moment, so the window and the recorder of its dialogs are up before the app has its answer.
  const shell = join(home, 'shell');
  await writeFile(shell, `#!/bin/sh\nsleep 3\nPATH='${join(npm, 'bin')}:${join(home, '.local', 'bin')}:/usr/bin:/bin'\nshift 2\neval "$1"\n`, { mode: 0o755 });
  const profile = await newProfile('hidden-profile', { defaultWorkspace: workspace, lastRun: { version: '0.6.1', build: 3 } }); // the tests' runtime is build 7
  const launch = () => launchApp({ profile, env: { HOME: home, SHELL: shell, APPIMAGE: appImage } });
  const about = async app => (await nativeCalls(app)).messages.filter(options => options.title === 'The opendoc command');

  let app = await launch();
  try {
    await stubNative(app);
    // Somebody reads what was updated for a while.
    await app.evaluate(({ dialog }) => {
      const answer = dialog.showMessageBox;
      dialog.showMessageBox = async (...args) => { const given = await answer(...args); if (/was updated/.test(args.at(-1).message)) await new Promise(accept => { globalThis.__read = accept; }); return given; };
    });
    await libraryReady(await app.firstWindow({ timeout: 90_000 }));
    await waitFor(() => app.evaluate(() => Boolean(globalThis.__read)), { timeout: 60_000, what: 'the news of the update' });
    await new Promise(accept => setTimeout(accept, 5000)); // longer than the shell takes
    expect((await nativeCalls(app)).messages.map(options => options.message)).toEqual(['OpenDoc Desktop was updated to 0.6.1, build 7']);
    await app.evaluate(() => globalThis.__read());
    await waitFor(async () => (await about(app)).length === 1, { timeout: 60_000, what: 'the notice' });
    const [notice] = await about(app);
    expect(notice.message).toBe('Agents on this computer run another opendoc.');
    expect(notice.detail).toContain('~/npm/bin/opendoc');
    expect(notice.detail).toContain('the npm package opendoc 0.5.2');
    expect((await readConfig(profile)).commandLineNotices).toMatchObject({ [found]: true });
  } finally { await app.close(); }

  app = await launch();
  try {
    await stubNative(app);
    await libraryReady(await app.firstWindow({ timeout: 90_000 }));
    await waitForOpen(workspace);
    await waitFor(() => app.output.join('').includes('another opendoc comes first'), { timeout: 60_000, what: 'the check' });
    expect(await about(app)).toEqual([]);
  } finally { await app.close(); }
  expect(await readFile(cli, 'utf8')).toBe(content);
  await expect(readFile(join(home, 'RAN'))).rejects.toThrow();
});

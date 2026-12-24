// A question the updater asks by itself does not come up over a presentation, and Enter, meant for the next slide, does not
// accept it afterwards. The check here is a background one: turning automatic checks on runs one.
import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { newWorkspace } from '../support/app.mjs';
import { libraryReady, waitFor } from '../support/helpers.mjs';
import { workDir } from '../support/paths.mjs';
import { fakePackage, publish, startFeed } from './support/feed.mjs';
import { clickItem, updaterApp } from './support/launch.mjs';

test('a background check waits for the presentation to end, and then Later is the default', async () => {
  const feed = await startFeed(join(workDir, 'feed-presenting'));
  await publish(feed, { version: '0.6.1', build: 8, files: [{ name: 'opendoc-desktop_0.6.1-8_amd64.deb', bytes: fakePackage(50_000) }] });
  const workspace = await newWorkspace('updater-presenting');
  const run = await updaterApp({ config: { checkForUpdates: false, updateFeed: feed.url, defaultWorkspace: workspace }, resources: { 'package-type': 'deb' }, answers: [['A new version is ready', 'Later']] });
  try {
    const page = await run.app.firstWindow();
    await libraryReady(page);
    await page.evaluate(() => { location.hash = 'document/welcome-presentation'; });
    await page.waitForSelector('[data-sheet="1"] [data-pdf-text]', { state: 'attached', timeout: 120_000 });
    await page.getByRole('button', { name: 'Present', exact: true }).click();
    await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);

    await clickItem(run.app, ['Help', 'Check for Updates Automatically']);
    await waitFor(async () => (await run.updaterLog()).includes('downloaded 0.6.1, build 8'), { what: 'the download', timeout: 60_000 });
    await new Promise(accept => setTimeout(accept, 1500));
    expect(await run.dialogs()).toEqual([]);

    await page.keyboard.press('Escape');
    const asked = await run.waitForDialog('A new version is ready');
    expect(asked.buttons[asked.defaultId]).toBe('Later');
  } finally {
    await run.app.close();
    await feed.stop();
  }
});

// Help > Report a Problem…: the question in the app, and the address that opens, which holds nothing of the user's.
import { expect, test } from '@playwright/test';
import { access } from 'node:fs/promises';
import { hostname, userInfo } from 'node:os';
import { launchApp, nativeCalls, newProfile, newWorkspace, setNative, stubNative } from './support/app.mjs';
import { libraryReady, waitFor } from './support/helpers.mjs';

const click = (app, label) => app.evaluate(({ Menu }, name) => { Menu.getApplicationMenu().items.find(item => item.role === 'help').submenu.items.find(item => item.label === name).click(); }, label);

test('Report a Problem asks first, then opens the report, the log or nothing', async () => {
  const workspace = await newWorkspace('report-private-name');
  const profile = await newProfile('report-profile', { defaultWorkspace: workspace });
  const app = await launchApp({ profile });
  try {
    await libraryReady(await app.firstWindow());
    await stubNative(app, { messageChoice: 'Cancel' });
    const asked = () => nativeCalls(app).then(calls => calls.messages.filter(options => options.title === 'Report a Problem'));

    await click(app, 'Report a Problem…');
    await waitFor(async () => (await asked()).length === 1, { what: 'the question' });
    const [question] = await asked();
    expect(question.buttons).toEqual(['Open Report', 'Show Log', 'Cancel']);
    // The details are in the address that the browser opens, so this must not say that nothing is sent before.
    expect(question.detail).toContain('GitHub receives these when the page opens, but nothing is published until you submit the report.');
    expect(await nativeCalls(app)).toMatchObject({ external: [], folders: [] });

    await setNative(app, { messageChoice: 'Show Log' });
    await click(app, 'Report a Problem…');
    await waitFor(async () => (await nativeCalls(app)).folders.length === 1, { what: 'the log' });
    expect((await nativeCalls(app)).external).toEqual([]);

    await setNative(app, { messageChoice: 'Open Report' });
    await click(app, 'Report a Problem…');
    await waitFor(async () => (await nativeCalls(app)).external.length === 1, { what: 'the report' });
    const [address] = (await nativeCalls(app)).external;
    const report = new URL(address);
    expect(report.origin + report.pathname).toBe('https://github.com/Raed-Alghamdi/OpenDoc-Desktop/issues/new');
    const body = report.searchParams.get('body');
    expect(body).toContain('- App: 0.6.1, build 7');
    expect(body).toContain('- Installed as: development run');
    const all = `${report.searchParams.get('title')}\n${body}`;
    for (const part of [workspace, 'report-private-name', profile, app.home, hostname(), userInfo().username]) expect(all.toLowerCase().split(/[^\w./-]+/)).not.toContain(part.toLowerCase());
    expect(all).not.toContain('/home');
    expect(address.length).toBeLessThan(6000);
  } finally { await app.close(); }
});

test('before any workspace was opened, Show Log still shows the folder where logs go', async () => {
  const app = await launchApp({ profile: await newProfile('report-no-log') });
  try {
    await app.firstWindow();
    await stubNative(app);
    await click(app, 'Show Log');
    await waitFor(async () => (await nativeCalls(app)).folders.length === 1, { what: 'the log folder' });
    await access((await nativeCalls(app)).folders[0]);
  } finally { await app.close(); }
});

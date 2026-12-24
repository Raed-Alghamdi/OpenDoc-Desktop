// Help > Report a Problem…: what the new issue says, and what it must never say.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crashCategory, installKind, linuxName, offerReport, reportFacts, reportIssue, reportQuestion } from '../../../src/main/report-problem.mjs';

const ubuntu = 'PRETTY_NAME="Ubuntu 24.04 LTS"\nNAME="Ubuntu"\nVERSION_ID="24.04"\n';
const given = {
  version: '0.6.1', build: { build: 7, commit: '0123456789abcdef0123456789abcdef01234567' }, packaged: true, resourcesDir: '/opt/app/resources', platform: 'linux', arch: 'x64',
  env: { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', XDG_SESSION_TYPE: 'wayland' }, versions: { electron: '38.1.0', chrome: '140.0.7339.80' }, release: async () => ubuntu, exists: () => false, read: () => 'deb\n',
};

test('the report names the versions, the install and the system, at the fork', async () => {
  const { title, body, url } = reportIssue(await reportFacts(given));
  const address = new URL(url);
  assert.equal(address.origin + address.pathname, 'https://github.com/Raed-Alghamdi/OpenDoc-Desktop/issues/new');
  assert.deepEqual([address.searchParams.get('title'), address.searchParams.get('body')], [title, body]);
  assert.equal(title, 'Problem in version 0.6.1');
  for (const line of ['## What happened', '## What did you expect', '## Steps', '<details>', '- App: 0.6.1, build 7 (commit 0123456789ab)', '- Installed as: deb package', '- System: Ubuntu 24.04', '- Desktop: GNOME, Wayland', '- Electron 38.1.0, Chrome 140.0.7339.80', '- Architecture: x64']) assert.ok(body.includes(line), line);
  assert.ok(!body.includes('Stopped:'));
});

test('hostile values put no path, name or long text in the report, and the address stays short', async () => {
  const secret = '/home/someone/Documents/Secret plan';
  const long = 'x'.repeat(100_000);
  for (const value of [secret, long, `someone@laptop\n${secret}`, 'C:\\Users\\someone']) {
    const facts = await reportFacts({
      ...given,
      env: { XDG_CURRENT_DESKTOP: value, XDG_SESSION_TYPE: value, HOME: secret, HOSTNAME: 'someones-laptop', USER: 'someone' },
      release: async () => `NAME="${value}"\nVERSION_ID=${value}\n`,
      version: value, build: { build: value, commit: value }, versions: { electron: value, chrome: value }, arch: value,
    });
    const { url, body, title } = reportIssue(facts, `The service did not start: ENOENT ${secret} ${long}`);
    const all = `${title}\n${body}\n${decodeURIComponent(url.replaceAll('+', ' '))}`;
    for (const part of ['someone', 'Secret', '/home', 'laptop', 'Users', 'xxxxxxxx', 'ENOENT']) assert.ok(!all.includes(part), `${part} in ${all.slice(0, 2000)}`);
    // GitHub refuses a very long address.
    assert.ok(url.length < 2000, `${url.length}`);
  }
});

test('the install is the updater\'s answer, whatever the update switch says', () => {
  const kind = (over, files = {}) => installKind({ packaged: true, resourcesDir: '/r', platform: 'linux', env: {}, exists: path => path.endsWith('update-disabled') && files.disabled === true, read: () => { if (!files.type) throw new Error('none'); return files.type; }, ...over });
  assert.equal(kind({ env: { APPIMAGE: '/x.AppImage' } }), 'AppImage');
  for (const type of ['deb', 'rpm', 'pacman']) assert.equal(kind({}, { type }), `${type} package`);
  assert.equal(kind({}, { disabled: true }), 'package manager (AUR)');
  assert.equal(kind({ platform: 'darwin' }), 'Mac app');
  assert.equal(kind({ packaged: false, resourcesDir: null }), 'development run');
  assert.equal(kind({}), 'other');
});

test('the system is named from os-release, and a Mac by its version with no desktop line', async () => {
  assert.equal(linuxName('NAME="Arch Linux"\nBUILD_ID=rolling\n'), 'Arch Linux');
  assert.equal(linuxName(ubuntu), 'Ubuntu 24.04');
  assert.equal(linuxName(''), 'Linux');
  const facts = await reportFacts({ ...given, platform: 'darwin', systemVersion: '15.1' });
  assert.deepEqual([facts.system, facts.desktop], ['macOS 15.1', null]);
  assert.ok(!reportIssue(facts).body.includes('Desktop:'));
});

test('a crash is one of three sentences, never its text', () => {
  assert.equal(crashCategory('The OpenDoc service stopped 4 times in a row (it exited).'), 'the service kept exiting');
  assert.equal(crashCategory('The OpenDoc service stopped 4 times in a row (it stopped answering).'), 'the service stopped answering');
  assert.equal(crashCategory('spawn /home/someone/x ENOENT'), 'the service did not start again');
  assert.equal(crashCategory(null), null);
});

test('the question offers the report, the log or nothing, and Escape is nothing', async () => {
  assert.deepEqual(reportQuestion.buttons, ['Open Report', 'Show Log', 'Cancel']);
  assert.equal(reportQuestion.cancelId, 2);
  for (const [response, expected] of [[0, ['open']], [1, ['log']], [2, []]]) {
    const done = [];
    await offerReport({ show: async () => ({ response }), openExternal: () => done.push('open'), showLog: () => done.push('log'), facts: () => reportFacts(given) });
    assert.deepEqual(done, expected);
  }
});

test('a browser that cannot be opened is said, with where to go instead', async () => {
  const shown = [];
  await offerReport({ show: async options => { shown.push(options); return { response: 0 }; }, openExternal: async () => false, showLog: () => {}, facts: () => reportFacts(given) });
  assert.equal(shown.length, 2);
  assert.equal(shown[1].message, 'Your browser could not be opened.');
  assert.match(shown[1].detail, /go to https:\/\/github\.com\/Raed-Alghamdi\/OpenDoc-Desktop\/issues\/new in any browser/);
});

// The installers' second names, without a version (desktop/release/fixed-names.mjs): every link the front page needs, made
// before signing, and nothing the updater or the AUR package reads changes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { generate } from '../../release/aur-package.mjs';
import { addFixedNames, fixedNames } from '../../release/fixed-names.mjs';
import { installNotes } from '../../release/notes.mjs';
import { signFiles } from '../../release/sign.mjs';
import { releaseFileFor } from '../../src/main/updater/release-files.mjs';
import { desktop } from './builder-support.mjs';

const script = fileURLToPath(new URL('../../release/fixed-names.mjs', import.meta.url));
const versioned = {
  linux: ['opendoc-desktop-x86_64.AppImage', 'opendoc-desktop_0.7.0-3_amd64.deb', 'opendoc-desktop-0.7.0-3.x86_64.rpm', 'opendoc-desktop-0.7.0-3-x64.pacman', 'latest-linux.yml'],
  mac: ['opendoc-desktop-0.7.0-3-arm64.dmg', 'opendoc-desktop-0.7.0-3-arm64.zip', 'opendoc-desktop-0.7.0-3-arm64.dmg.blockmap'],
};

/** The two folders the release job downloads, each file holding its own name. */
function release(files = versioned) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'opendoc-names-'));
  const folders = ['desktop-linux', 'desktop-mac-arm64'].map(name => path.join(root, name));
  folders.forEach((folder, index) => {
    mkdirSync(folder);
    for (const name of [files.linux, files.mac][index]) writeFileSync(path.join(folder, name), `bytes of ${name}`);
  });
  return { root, folders, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('each installer with a version gets a copy of the same bytes under its fixed name, beside it', () => {
  const { folders, done } = release();
  try {
    const run = spawnSync(process.execPath, [script, ...folders], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const [linux, mac] = folders;
    for (const [folder, fixed, from] of [
      [linux, 'opendoc-desktop-amd64.deb', 'opendoc-desktop_0.7.0-3_amd64.deb'],
      [linux, 'opendoc-desktop-x86_64.rpm', 'opendoc-desktop-0.7.0-3.x86_64.rpm'],
      [linux, 'opendoc-desktop-x64.pacman', 'opendoc-desktop-0.7.0-3-x64.pacman'],
      [mac, 'opendoc-desktop-arm64.dmg', 'opendoc-desktop-0.7.0-3-arm64.dmg'],
    ]) assert.equal(readFileSync(path.join(folder, fixed), 'utf8'), `bytes of ${from}`, fixed);
    // The originals stay, and nothing else is added: not for the zip, the block map, the metadata or the AppImage.
    assert.equal(readdirSync(linux).length, versioned.linux.length + 3);
    assert.equal(readdirSync(mac).length, versioned.mac.length + 1);
  } finally { done(); }
});

test('a missing or doubled installer stops the release, and nothing is copied', () => {
  for (const linux of [versioned.linux.filter(name => !name.endsWith('.rpm')), [...versioned.linux, 'opendoc-desktop-0.7.0-2.x86_64.rpm']]) {
    const { folders, done } = release({ ...versioned, linux });
    try {
      assert.throws(() => addFixedNames(folders), /opendoc-desktop-x86_64\.rpm needs exactly one file/);
      assert.ok(!existsSync(path.join(folders[0], 'opendoc-desktop-amd64.deb')));
      assert.equal(spawnSync(process.execPath, [script, ...folders]).status, 1);
    } finally { done(); }
  }
  assert.equal(spawnSync(process.execPath, [script]).status, 2);
});

test('the patterns are the names electron-builder.yml gives, and no fixed name matches one', () => {
  const config = readFileSync(path.join(desktop, 'electron-builder.yml'), 'utf8');
  for (const line of ['artifactName: ${name}_${version}-${buildNumber}_${arch}.${ext}', 'artifactName: ${name}-${version}-${buildNumber}-${arch}.${ext}',
    'artifactName: ${name}-${version}-${buildNumber}.${arch}.${ext}', 'artifactName: opendoc-desktop-${version}-${buildNumber}-${arch}.${ext}']) assert.ok(config.includes(line), line);
  // A second run over a folder that has the copies finds the same originals.
  for (const { fixed } of fixedNames) assert.ok(fixedNames.every(({ from }) => !from.test(fixed)), fixed);
  const notes = installNotes({ version: '0.7.0', build: 3 });
  for (const { fixed } of fixedNames) assert.ok(notes.includes(`\`${fixed}\``), `the release notes explain ${fixed}`);
});

test('the copies are signed like the rest, and the updater and the AUR package still take the versioned files', () => {
  const { folders, done } = release();
  try {
    addFixedNames(folders);
    const [linux] = folders;
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const copies = fixedNames.filter(name => !name.fixed.endsWith('.dmg')).map(name => path.join(linux, name.fixed));
    assert.equal(signFiles(copies, { privateKey, publicKey }).length, 3);
    // The metadata is electron-builder's, written before the copies exist, so it can only name versioned files.
    const entry = name => ({ url: name, sha512: createHash('sha512').update(`bytes of ${name}`).digest('base64') });
    const metadata = { version: '0.7.0', files: versioned.linux.slice(0, 4).map(entry) };
    for (const type of ['deb', 'rpm', 'pacman']) assert.match(releaseFileFor(type, metadata).file.url, /0\.7\.0-3/);
    // aur-bump.yml downloads every *.pacman file, both of them.
    const pacman = 'opendoc-desktop-0.7.0-3-x64.pacman';
    const bytes = readFileSync(path.join(linux, pacman));
    writeFileSync(path.join(linux, 'latest-linux.yml'), ['version: 0.7.0', 'files:', `  - url: ${pacman}`, `    sha512: ${entry(pacman).sha512}`, `    size: ${bytes.length}`, 'build: 3', ''].join('\n'));
    const made = generate({ tag: 'desktop-v0.7.0-3', assets: linux, template: path.join(desktop, 'aur') });
    assert.equal(made.asset, pacman);
  } finally { done(); }
});

test('desktop.yml makes the copies after the test build check and before it signs', () => {
  const workflow = readFileSync(path.join(desktop, '..', '.github', 'workflows', 'desktop.yml'), 'utf8');
  const release = workflow.slice(workflow.indexOf('\n  release:\n'));
  assert.match(release, /run: node desktop\/release\/fixed-names\.mjs release\/desktop-linux release\/desktop-mac-\*\n/);
  const order = ['Check that no release file is a test build', 'Add the download names without a version', 'Sign the installers'].map(name => release.indexOf(`- name: ${name}\n`));
  assert.ok(order.every(position => position > 0));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});

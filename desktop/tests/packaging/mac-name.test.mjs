// A Mac build is named "OpenDoc Desktop" (runtime/mac-name.mjs). These tests cannot build for a Mac: they read the config and check
// the rule check-packaged.mjs applies to a built .app, on folders made to look like one. CI's mac job runs it on the real app.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { displayName } from '../../src/main/identity.mjs';
import { macNameArguments, macProductName, outputFolder } from '../../runtime/mac-name.mjs';
import { builderConfig, bundleNameProblems, desktop, helperSuffixes } from './builder-support.mjs';
import { findMacApp, locateApp } from '../smoke/support/app.mjs';

const config = builderConfig();

test('only a Mac build is named OpenDoc Desktop; an explicit product name wins', () => {
  assert.equal(macProductName, displayName);
  assert.deepEqual(macNameArguments('darwin', ['--mac', 'zip']), ['-c.productName=OpenDoc Desktop']);
  assert.deepEqual(macNameArguments('linux', ['--linux']), []);
  assert.deepEqual(macNameArguments('darwin', ['--mac', '-c.productName=opendoc-desktop']), []);
  assert.deepEqual(macNameArguments('darwin', ['--config.productName=x']), []);
  assert.equal(config.productName, 'opendoc-desktop', 'Linux keeps the product name its folders and files have');
  assert.equal(config.mac.extendInfo.CFBundleName, undefined, 'the name must come from the product name, with the helpers');
  assert.match(readFileSync(path.join(desktop, 'runtime', 'dist.mjs'), 'utf8'), /forwarded\.push\(\.\.\.macNameArguments\(process\.platform, forwarded\)\)/);
});

test('the Mac files keep their names, which the updater and the release notes know', () => {
  assert.equal(config.mac.artifactName, 'opendoc-desktop-${version}-${buildNumber}-${arch}.${ext}');
  assert.equal(config.executableName, 'opendoc-desktop', 'the .app folder and the executable follow it, so an installed opendoc command keeps working');
  assert.equal(config.dmg.title, '${productName} ${version}');
});

test('dist.mjs stamps the metadata in the folder the build wrote to', () => {
  assert.equal(outputFolder(['--mac']), 'dist');
  assert.equal(outputFolder(['--mac', '-c.directories.output=build/x']), 'build/x');
  assert.equal(outputFolder(['--config.directories.output=a', '-c.directories.output=b']), 'b');
});

/** A folder with what bundleNameProblems reads: Info.plist, the executable, and one folder and executable per helper. */
function fakeContents(scratch, { name = 'OpenDoc Desktop', display = name, helpers = name, suffixes = helperSuffixes } = {}) {
  const contents = mkdtempSync(path.join(scratch, 'Contents-'));
  const entries = { CFBundleName: name, CFBundleDisplayName: display, CFBundleExecutable: 'opendoc-desktop', CFBundleIdentifier: config.appId };
  writeFileSync(path.join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${Object.entries(entries).map(([key, value]) => `<key>${key}</key><string>${value}</string>`).join('')}</dict></plist>`);
  mkdirSync(path.join(contents, 'MacOS'));
  writeFileSync(path.join(contents, 'MacOS', 'opendoc-desktop'), '');
  for (const suffix of suffixes) {
    const helper = `${helpers} Helper${suffix}`;
    mkdirSync(path.join(contents, 'Frameworks', `${helper}.app`, 'Contents', 'MacOS'), { recursive: true });
    writeFileSync(path.join(contents, 'Frameworks', `${helper}.app`, 'Contents', 'MacOS', helper), '');
  }
  return contents;
}

test('a bundle whose helpers do not carry its CFBundleName is refused, as is the old name', (t) => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'opendoc-mac-name-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const problems = (options) => bundleNameProblems(fakeContents(scratch, options), config.appId).join('\n');
  assert.equal(problems(), '');
  // CFBundleName alone changed (extendInfo): Electron would not find a helper.
  assert.match(problems({ helpers: 'opendoc-desktop' }), /no helper OpenDoc Desktop Helper\.app, which Electron looks for[\s\S]*opendoc-desktop Helper\.app is not named after CFBundleName/);
  assert.match(problems({ suffixes: ['', ' (GPU)', ' (Plugin)'] }), /no helper OpenDoc Desktop Helper \(Renderer\)\.app/);
  assert.match(problems({ name: 'opendoc-desktop' }), /CFBundleName is "opendoc-desktop", not "OpenDoc Desktop"/);
  assert.match(problems({ display: 'opendoc-desktop' }), /CFBundleDisplayName is "opendoc-desktop"/);
});

test('the smoke test finds the Mac app under whatever name the build gave it, and runs the executable its Info.plist names', (t) => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'opendoc-mac-find-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  assert.equal(findMacApp(path.join(scratch, 'dist')), undefined);
  const root = path.join(scratch, 'dist', 'mac-arm64', 'OpenDoc Desktop.app');
  mkdirSync(path.join(root, 'Contents'), { recursive: true });
  writeFileSync(path.join(root, 'Contents', 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>OpenDoc Desktop</string></dict></plist>');
  assert.equal(findMacApp(path.join(scratch, 'dist')), root);
  assert.equal(locateApp({ OPENDOC_E10_APP: root }, true).executable, path.join(root, 'Contents', 'MacOS', 'OpenDoc Desktop'));
});

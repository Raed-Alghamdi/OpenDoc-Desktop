#!/usr/bin/env node
// Checks the unpacked apps in desktop/dist (the folders electron-builder builds the installers from): the agent integrations
// with their dot folders, through the source check script, on Linux the update helper and the release public key beside it (the
// repository's own files), and on macOS the bundle's names (the helpers Electron looks for), the design pack document type in Info.plist and a read-only
// runtime.
//
// With --release it also reads package.json from inside each app.asar and fails when the app is a test build (the field
// opendocTestBuild, runtime/test-build.mjs): a release must never carry it. On a Mac, --release also checks each app's code signature
// with codesign.
//
// Usage: node desktop/tests/packaging/check-packaged.mjs [--dist <folder>] [--require <linux|mac>...] [--release]
// Looks for dist/linux-unpacked and for every .app folder under dist/mac*. Without --require it checks what it finds and fails when
// it finds nothing; with --require each named platform must be there.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readAsarFile, testBuildMark } from './app-archive.mjs';
import { builderConfig, bundleNameProblems, desktop, documentTypeProblems, readPlist } from './builder-support.mjs';
import { writableEntries } from '../../runtime/permissions.mjs';
import { testBuildField } from '../../runtime/test-build.mjs';

const { values } = parseArgs({ options: { dist: { type: 'string' }, require: { type: 'string', multiple: true, default: [] }, release: { type: 'boolean', default: false } }, strict: true });
const dist = path.resolve(values.dist ?? path.join(desktop, 'dist'));
const appId = builderConfig().appId;

// The same script CI runs on the source folder, pointed at the packaged copy. A bad file filter shows up as a missing file here.
const dotFiles = ['claude/.claude-plugin/marketplace.json', 'codex/.agents/plugins/marketplace.json'];
function checkIntegrations(resources) {
  const folder = path.join(resources, 'integrations');
  for (const file of dotFiles) assert.ok(existsSync(path.join(folder, file)), `missing ${path.join(folder, file)}`);
  const run = spawnSync(process.execPath, [path.join(desktop, 'integrations', 'check.mjs'), folder], { encoding: 'utf8' });
  assert.equal(run.status, 0, `integrations/check.mjs failed on ${folder}:\n${run.stdout}${run.stderr}`);
  return run.stdout.trim();
}

// The helper the Linux packages' polkit action names (resources/updater/install-update): there, and the repository's own file. A Mac
// app has no use for it (no pkexec), so it must not be there.
const helperFile = path.join('updater', 'install-update');
function checkHelper(resources) {
  const file = path.join(resources, helperFile);
  assert.ok(existsSync(file), `missing ${file}`);
  assert.ok((statSync(file).mode & 0o111) === 0o111, `${file} is not executable`);
  assert.equal(readFileSync(file, 'utf8'), readFileSync(path.join(desktop, 'resources', helperFile), 'utf8'), `${file} differs from the repository's helper`);
  return 'present, executable, the repository\'s text';
}

// The release public key beside the helper (resources/updater/release-key.pem): the helper checks every update's signature with it
// and the app reads the same file for its fallback. It must be the repository's file, byte for byte; a Mac app has none (see below).
const keyFile = path.join('updater', 'release-key.pem');
function checkReleaseKey(resources) {
  const file = path.join(resources, keyFile);
  assert.ok(existsSync(file), `missing ${file}`);
  assert.ok(readFileSync(file).equals(readFileSync(path.join(desktop, 'resources', keyFile))), `${file} differs from the repository's release key`);
  return 'present, the repository\'s key';
}

// A release app is not a test build. app.asar is read in place; package.json is the file the running app reads its own mark from.
function checkNotTestBuild(resources) {
  const file = path.join(resources, 'app.asar');
  assert.ok(existsSync(file), `missing ${file}`);
  const packageJson = readAsarFile(readFileSync(file), 'package.json');
  assert.ok(packageJson, 'app.asar has no package.json');
  assert.ok(!testBuildMark(packageJson.toString('utf8')).present, `this is a test build (${testBuildField} is in the app's package.json); a release must not carry it`);
  return `no ${testBuildField}`;
}

// The runtime inside a Mac app stays read-only like the one it was copied from: the signing hooks (runtime/mac-signing.mjs) open it
// for codesign and must close it again before the zip and the dmg are made.
function checkReadOnlyRuntime(resources) {
  const runtime = path.join(resources, 'runtime');
  assert.ok(existsSync(runtime), `missing ${runtime}`);
  const writable = writableEntries(runtime);
  assert.deepEqual(writable.slice(0, 5), [], `${writable.length} writable entries in ${runtime}, first: ${writable.slice(0, 5).join(', ')}`);
  return 'nothing writable';
}

// The app's ad-hoc signature covers every file, so a file changed after signing (or a signing step that was skipped) fails here.
function checkSignature(app) {
  const run = spawnSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { encoding: 'utf8' });
  assert.equal(run.status, 0, `codesign --verify failed on ${app}:\n${run.stdout}${run.stderr}`);
  return 'codesign --verify --deep --strict passes';
}

// NSFileManager's display name: what Finder shows for the bundle, whatever Info.plist says.
function finderName(app) {
  const script = 'function run(argv) { ObjC.import("Foundation"); return ObjC.unwrap($.NSFileManager.defaultManager.displayNameAtPath(argv[0])); }';
  const run = spawnSync('osascript', ['-l', 'JavaScript', '-e', script, app], { encoding: 'utf8' });
  return run.status === 0 ? JSON.stringify(run.stdout.trim()) : `unknown (${run.stderr.trim()})`;
}

const results = [];
const check = (label, run) => {
  try { results.push(`ok    ${label}: ${run()}`); } catch (error) { results.push(`FAIL  ${label}: ${error.message}`); process.exitCode = 1; }
};

const found = new Set();
const entries = existsSync(dist) ? readdirSync(dist) : [];
if (entries.includes('linux-unpacked')) {
  found.add('linux');
  check('linux-unpacked integrations', () => checkIntegrations(path.join(dist, 'linux-unpacked', 'resources')));
  check('linux-unpacked update helper', () => checkHelper(path.join(dist, 'linux-unpacked', 'resources')));
  check('linux-unpacked release key', () => checkReleaseKey(path.join(dist, 'linux-unpacked', 'resources')));
  if (values.release) check('linux-unpacked is not a test build', () => checkNotTestBuild(path.join(dist, 'linux-unpacked', 'resources')));
}
for (const folder of entries.filter((name) => /^mac/.test(name))) {
  for (const app of readdirSync(path.join(dist, folder)).filter((name) => name.endsWith('.app'))) {
    found.add('mac');
    const contents = path.join(dist, folder, app, 'Contents');
    check(`${folder}/${app} integrations`, () => checkIntegrations(path.join(contents, 'Resources')));
    if (values.release) check(`${folder}/${app} is not a test build`, () => checkNotTestBuild(path.join(contents, 'Resources')));
    check(`${folder}/${app} runtime is read-only`, () => checkReadOnlyRuntime(path.join(contents, 'Resources')));
    if (values.release && process.platform === 'darwin') check(`${folder}/${app} signature`, () => checkSignature(path.join(dist, folder, app)));
    check(`${folder}/${app} has no update helper`, () => {
      assert.ok(!existsSync(path.join(contents, 'Resources', 'updater')), 'a Mac app must not carry the Linux update helper');
      return 'none';
    });
    check(`${folder}/${app} names`, () => {
      assert.deepEqual(bundleNameProblems(contents, appId), []);
      const info = readPlist(path.join(contents, 'Info.plist'));
      // The name Finder gives the file is for the log only: it is what macOS's own messages about the app should say.
      const finder = process.platform === 'darwin' ? `; Finder shows ${finderName(path.join(dist, folder, app))}` : '';
      return `CFBundleName and CFBundleDisplayName "${info.CFBundleName}", executable ${info.CFBundleExecutable}, ${info.CFBundleIdentifier}; helpers match${finder}`;
    });
    check(`${folder}/${app} document type`, () => {
      const problems = documentTypeProblems(readPlist(path.join(contents, 'Info.plist')), appId);
      assert.deepEqual(problems, []);
      return 'design packs only, plain ZIP files not claimed';
    });
  }
}
for (const platform of values.require) if (!found.has(platform)) { results.push(`FAIL  ${platform}: no unpacked app found in ${dist}`); process.exitCode = 1; }
if (found.size === 0 && values.require.length === 0) { results.push(`FAIL  no unpacked app found in ${dist}`); process.exitCode = 1; }
console.log(results.join('\n'));

#!/usr/bin/env node
// The real macOS update, from one build to the next, on a Mac. CI's mac job runs it; it is not part of `pnpm verify`.
//
//   node desktop/tests/shell/updater/mac-run.mjs [--work <folder, emptied first>]
//
// It makes two test builds of the app from the runtime that is already built, installs the first into a scratch Applications
// folder, offers it the second from a feed on 127.0.0.1, and waits for the app to replace itself and start again:
//   first   the runtime's build number, with the name Mac builds had before ("opendoc-desktop"), so this is also the update an
//           installed copy takes to reach the new name
//   second  one build later, named as dist.mjs names a Mac build now; only its zip is made
// The app's own "Restart to Update" question is answered by OPENDOC_DESKTOP_UPDATE_RESTART (build-mode.mjs). Everything else is
// what a user's Mac does: the download, the SHA-512 check, the unzip, codesign, the swap helper and `open`.
//
// `open` starts the new app without our arguments or environment, so it uses the account's real settings folder. That is why this
// runs only on a throwaway machine: it needs CI=true or --real-profile, and it refuses to touch settings that are already there.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { bundleNameProblems, builderConfig, readPlist } from '../../packaging/builder-support.mjs';
import { appProcesses, desktop, waitUntil } from '../../smoke/support/app.mjs';
import { startFeed } from './support/feed.mjs';

const { values } = parseArgs({ options: { work: { type: 'string' }, 'real-profile': { type: 'boolean', default: false } } });
const userData = path.join(os.homedir(), 'Library', 'Application Support', 'opendoc-desktop');
const refuse = (why) => { console.error(why); process.exit(2); };
if (process.platform !== 'darwin') refuse('mac-run.mjs runs on a Mac only.');
if (!process.env.CI && !values['real-profile']) refuse('This test uses the real settings folder of this account. It runs in CI, or with --real-profile on a Mac you can throw away.');
if (existsSync(path.join(userData, 'config.json'))) refuse(`${userData} already holds settings, so nothing was touched.`);

const work = path.resolve(values.work ?? path.join(desktop, 'build', 'mac-update'));
const appId = builderConfig().appId;
const logFile = path.join(userData, 'logs', 'updater.log');
const log = () => { try { return readFileSync(logFile, 'utf8'); } catch { return ''; } };
const problems = [];
const check = (condition, what, detail = '') => {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${what}${detail ? `  (${detail})` : ''}`);
  if (!condition) problems.push(what);
};
const plist = (app) => readPlist(path.join(app, 'Contents', 'Info.plist'));
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 << 20, ...options });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${result.status ?? result.signal}): ${result.stderr ?? ''}${result.error?.message ?? ''}`);
  return result.stdout;
};

/** One test build into work/<folder>. Returns the folder. */
function build(folder, args) {
  const output = path.join(work, folder);
  const started = Date.now();
  run(process.execPath, [path.join(desktop, 'runtime', 'dist.mjs'), '--mac', ...args, '--arm64', `-c.directories.output=${path.relative(desktop, output)}`], {
    cwd: desktop, stdio: 'inherit', env: { ...process.env, OPENDOC_DESKTOP_TEST_BUILD: '1' },
  });
  console.log(`   built ${folder} in ${Math.round((Date.now() - started) / 1000)} s`);
  return output;
}

/** Run `make` while the runtime says it is build number `number`, then put the runtime back as it was. */
function asBuild(number, make) {
  const file = path.join(desktop, 'build', 'runtime', `${process.platform}-${process.arch}`, 'build-info.json');
  const original = readFileSync(file, 'utf8');
  const mode = statSync(file).mode & 0o777;
  const put = (text) => { chmodSync(file, mode | 0o200); writeFileSync(file, text); chmodSync(file, mode); };
  put(JSON.stringify({ ...JSON.parse(original), build: number }));
  try { return make(); } finally { put(original); }
}

let feed;
let child;
let installed;
try {
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const info = JSON.parse(await readFile(path.join(desktop, 'build', 'runtime', `${process.platform}-${process.arch}`, 'build-info.json'), 'utf8'));
  const first = Number(info.build);
  const second = first + 1;

  console.log(`Build ${first}, named as before, and build ${second}, named as now`);
  const firstOutput = build('first', ['--dir', '-c.productName=opendoc-desktop']);
  const secondOutput = asBuild(second, () => build('second', ['zip']));
  const firstApp = path.join(firstOutput, 'mac-arm64', 'opendoc-desktop.app');
  check(plist(firstApp).CFBundleName === 'opendoc-desktop' && Number(plist(firstApp).CFBundleVersion) === first, `the first build is build ${first}, called opendoc-desktop`);

  const applications = path.join(work, 'Applications');
  await mkdir(applications);
  run('ditto', [firstApp, path.join(applications, 'opendoc-desktop.app')]);
  installed = realpathSync(path.join(applications, 'opendoc-desktop.app'));
  // What an update by a version up to 0.6.1 leaves: a read-only runtime. No process has this number (macOS stops at 99998).
  const leftover = path.join(applications, 'opendoc-desktop.app.old-99999', 'Contents', 'Resources', 'runtime');
  mkdirSync(path.join(leftover, 'node_modules'), { recursive: true });
  writeFileSync(path.join(leftover, 'node_modules', 'package.json'), '{}');
  for (const folder of [path.join(leftover, 'node_modules'), leftover]) chmodSync(folder, 0o555);

  feed = await startFeed(path.join(work, 'feed'));
  const release = (await readdir(secondOutput)).filter((name) => name === 'latest-mac.yml' || /\.(zip|blockmap)$/.test(name));
  for (const name of release) await copyFile(path.join(secondOutput, name), path.join(feed.root, 'generic', name));
  console.log(`   the feed serves ${release.join(', ')}`);
  await mkdir(userData, { recursive: true });
  await writeFile(path.join(userData, 'config.json'), JSON.stringify({ updateFeed: feed.url, aiAppsOffered: true }));

  console.log('\nThe installed app updates itself');
  const env = { ...process.env, OPENDOC_DESKTOP_UPDATE_RESTART: '1' };
  for (const name of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) delete env[name];
  child = spawn(path.join(installed, 'Contents', 'MacOS', 'opendoc-desktop'), [], { env, stdio: 'inherit' });
  let exit = null;
  child.once('exit', (code, signal) => { exit = { code, signal }; });
  await waitUntil(() => exit || /Z (install: (?!installed)|the check failed)/.test(log()), { timeout: 300_000, interval: 500, what: 'the app to download the update and quit' });
  check(/Z install: installed/.test(log()), 'the app downloaded the update, checked it and started the swap', exit ? `it exited with ${JSON.stringify(exit)}` : 'still running');
  if (!/Z install: installed/.test(log())) throw new Error('The first app did not install the update.');

  const updated = new RegExp(`updated from [\\d.]+, build ${first} to [\\d.]+, build ${second}`);
  await waitUntil(() => updated.test(log()), { timeout: 180_000, interval: 500, what: 'the new build to start' });
  check(true, `the app started again by itself as build ${second}`, log().match(updated)[0]);
  await waitUntil(() => /removed what earlier updates left: .*old-99999/.test(log()), { timeout: 60_000, what: 'the new app to remove what an earlier update left' })
    .then(() => check(true, 'the new app removed what an earlier update had left'), (error) => check(false, 'the new app removed what an earlier update had left', error.message));
  await waitUntil(async () => (await readdir(applications)).length === 1, { timeout: 60_000, what: 'the old app and the staging folder to be removed' })
    .catch(() => {});
  const left = await readdir(applications);
  check(left.join() === 'opendoc-desktop.app', 'the Applications folder holds the app under its old file name, and nothing else', left.join(', '));
  for (const name of left.filter((entry) => entry !== 'opendoc-desktop.app')) {
    console.log(spawnSync('find', [path.join(applications, name), '-maxdepth', '6', '-ls'], { encoding: 'utf8' }).stdout.split('\n').slice(0, 25).join('\n'));
  }
  check(Number(plist(installed).CFBundleVersion) === second, `the installed bundle is build ${second}`, `CFBundleVersion ${plist(installed).CFBundleVersion}`);
  const names = bundleNameProblems(path.join(installed, 'Contents'), appId);
  check(names.length === 0, 'the installed bundle is now called OpenDoc Desktop, with matching helpers', names.join('; '));
  check(spawnSync('codesign', ['--verify', '--deep', '--strict', installed]).status === 0, 'its signature verifies');
  const attributes = spawnSync('xattr', [installed], { encoding: 'utf8' }).stdout;
  check(!attributes.includes('com.apple.quarantine'), 'it carries no quarantine mark, so macOS does not ask to open it again', attributes.trim().replaceAll('\n', ', ') || 'no attributes');
  check(appProcesses(installed).some((item) => item.command.startsWith(path.join(installed, 'Contents', 'MacOS'))), 'the new app is running from the installed place');
} catch (error) {
  check(false, 'the update run finished', error.message);
} finally {
  // Only what was started from the scratch Applications folder: our launch, and the app its update opened.
  if (installed) for (const { pid } of appProcesses(installed)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  try { child?.kill('SIGKILL'); } catch { /* gone */ }
  await feed?.stop();
}
console.log(`\n--- updater.log\n${log() || '(none)'}`);
for (const name of readdirSync(os.tmpdir()).filter((entry) => /^opendoc-update-helper-\d+\.log$/.test(entry))) {
  console.log(`--- ${name}\n${readFileSync(path.join(os.tmpdir(), name), 'utf8')}`);
}
console.log(problems.length ? `\n${problems.length} problem(s): ${problems.join('; ')}` : '\nThe macOS update works.');
process.exit(problems.length ? 1 : 0);

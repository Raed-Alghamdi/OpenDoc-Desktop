import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, cp, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectRoot, until } from './helpers';
import { comparePin } from '../src/cli/workspace';

const run = promisify(execFile);
const pkg = JSON.parse(await readFile(resolve(projectRoot, 'package.json'), 'utf8')) as { version: string };
const [major, minor, patch] = pkg.version.split('.').map(Number);
const pinFor = (version: string) => `npm:@ryanyahya/opendoc@${version}`;

/**
 * A stand-in for the desktop app's runtime: `<runtime>/node_modules/opendoc` holds this checkout's code as a real copy
 * (a link would resolve back to the checkout), the dependencies are links to the checkout's, `build-info.json` sits
 * beside `node_modules`, and everything is made read-only like the real one.
 */
let runtimePromise: Promise<{ directory: string; opendoc: string; cli: string }> | undefined;
function managedRuntime() {
  runtimePromise ??= (async () => {
    // Real paths: on macOS the temporary folder is under /var, a link to /private/var, and the CLI resolves links.
    const directory = await realpath(await mkdtemp(resolve(tmpdir(), 'opendoc-runtime-')));
    const nodeModules = resolve(directory, 'node_modules'), opendoc = resolve(nodeModules, 'opendoc');
    await mkdir(opendoc, { recursive: true });
    for (const entry of ['src', 'bin', '.agents', 'docs', 'vendor', 'AGENTS.md', 'CLAUDE.md', 'package.json', 'tsconfig.workspace.json']) await cp(resolve(projectRoot, entry), resolve(opendoc, entry), { recursive: true });
    await symlink(resolve(projectRoot, 'dist'), resolve(opendoc, 'dist'));
    for (const entry of await readdir(resolve(projectRoot, 'node_modules'))) if (entry !== '.bin' && entry !== 'opendoc') await symlink(resolve(projectRoot, 'node_modules', entry), resolve(nodeModules, entry));
    // The workspace tsconfig resolves types from the package's own folder, where the real package bundles them.
    await mkdir(resolve(opendoc, 'node_modules'), { recursive: true });
    for (const entry of ['@types', '@formepdf']) await symlink(resolve(projectRoot, 'node_modules', entry), resolve(opendoc, 'node_modules', entry));
    // The starter library, as scripts/pack.mjs assembles it.
    const starter = resolve(opendoc, 'starter');
    for (const id of ['welcome', 'welcome-presentation']) await cp(resolve(projectRoot, 'documents', id), resolve(starter, 'documents', id), { recursive: true });
    for (const folder of ['templates', 'themes', 'assets']) await cp(resolve(projectRoot, folder), resolve(starter, folder), { recursive: true });
    await writeFile(resolve(starter, 'projects.json'), JSON.stringify({ version: 1, projects: [{ id: 'getting-started', name: 'Getting started', defaultTheme: null }], assignments: { welcome: 'getting-started', 'welcome-presentation': 'getting-started' }, formats: { 'welcome-presentation': 'presentation' } }));
    await writeFile(resolve(directory, 'build-info.json'), JSON.stringify({ build: 1, commit: 'abc1234', builtAt: '2026-11-19T00:00:00.000Z' }));
    // Read-only, as the app ships it: files lose their write bit, folders keep theirs until the end.
    const lock = async (path: string): Promise<void> => {
      const info = await lstat(path);
      if (info.isSymbolicLink()) return;
      if (info.isDirectory()) { for (const entry of await readdir(path)) await lock(resolve(path, entry)); await chmod(path, 0o555); }
      else await chmod(path, info.mode & ~0o222);
    };
    await lock(opendoc); await lock(resolve(directory, 'build-info.json'));
    return { directory, opendoc, cli: resolve(opendoc, 'bin/opendoc.mjs') };
  })();
  return runtimePromise;
}

test.after(async () => {
  if (!runtimePromise) return;
  const { opendoc, directory } = await runtimePromise;
  await run('chmod', ['-R', 'u+w', opendoc]);
  await rm(directory, { recursive: true, force: true });
});

/** Run the app's `opendoc` the way its shim does: the runtime's own bin, with no npm or PATH help. */
async function opendoc(cwd: string, ...args: string[]) {
  const { cli } = await managedRuntime();
  try {
    const result = await run(process.execPath, [cli, ...args], { cwd, env: { ...process.env, PATH: '/nonexistent' }, timeout: 120_000 });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failure = error as { code: number; stdout: string; stderr: string };
    return { code: failure.code, stdout: failure.stdout, stderr: failure.stderr };
  }
}

async function scratch(t: TestContext) {
  const folder = await realpath(await mkdtemp(resolve(tmpdir(), 'opendoc-managed-')));
  t.after(async () => { await run('chmod', ['-R', 'u+w', folder]).catch(() => {}); await rm(folder, { recursive: true, force: true }); });
  return folder;
}

/** A workspace made by the app's runtime without npm. */
async function created(t: TestContext) {
  const folder = await scratch(t);
  const destination = resolve(folder, 'ws');
  const result = await opendoc(folder, 'init', destination, '--no-start', '--json');
  assert.equal(result.code, 0, result.stderr);
  return destination;
}

test('the version table', () => {
  assert.equal(comparePin('0.6.1', '0.6.1'), 'current');
  assert.equal(comparePin('0.6.0', '0.6.1'), 'current', 'an older patch opens normally');
  assert.equal(comparePin('0.6.2', '0.6.1'), 'newer-patch');
  assert.equal(comparePin('0.5.9', '0.6.1'), 'older-minor');
  assert.equal(comparePin('0.7.0', '0.6.1'), 'newer-minor');
  assert.equal(comparePin('0.10.0', '0.9.9'), 'newer-minor');
  assert.equal(comparePin('1.0.0', '0.9.9'), 'newer-minor');
  assert.equal(comparePin('0.9.9', '1.0.0'), 'older-minor');
  assert.throws(() => comparePin('^0.6.1', '0.6.1'), /exact stable/);
});

test('init in the app\'s runtime makes a managed workspace without npm, and its files are editable', { timeout: 240_000 }, async t => {
  const workspace = await created(t);
  const { directory } = await managedRuntime();
  const marker = JSON.parse(await readFile(resolve(workspace, '.opendoc/workspace.json'), 'utf8'));
  assert.deepEqual(marker, { formatVersion: 1, createdWith: pkg.version, edition: 'normal', managed: true });
  assert.equal(resolve(workspace, await readlink(resolve(workspace, 'node_modules'))), resolve(directory, 'node_modules'));
  await assert.rejects(stat(resolve(workspace, 'package-lock.json')), { code: 'ENOENT' }, 'No npm lockfile.');
  assert.equal(JSON.parse(await readFile(resolve(workspace, 'package.json'), 'utf8')).dependencies.opendoc, pinFor(pkg.version));
  // Copies out of a read-only runtime stay writable (the starter files, folders and the agent files).
  for (const path of ['documents', 'documents/welcome', 'documents/welcome/index.tsx', 'projects.json', 'themes', 'assets', 'AGENTS.md']) {
    const mode = (await stat(resolve(workspace, path))).mode;
    assert.ok(mode & 0o200, `${path} is writable`);
  }
  const agents = await readFile(resolve(workspace, 'AGENTS.md'), 'utf8');
  assert.match(agents, /update the app, not this workspace/);
  assert.doesNotMatch(agents, /npx opendoc update|opendoc start/);
  await writeFile(resolve(workspace, 'documents/welcome/index.tsx'), (await readFile(resolve(workspace, 'documents/welcome/index.tsx'), 'utf8')) + '\n');
  assert.equal((await opendoc(workspace, '--version', '--json')).code, 0);
});

test('an update that replaces the runtime\'s files draws nothing: the service in the app watches the workspace alone', { timeout: 240_000 }, async t => {
  const workspace = await created(t);
  const { opendoc: installed } = await managedRuntime();
  const { createOpenDocService } = await import(pathToFileURL(resolve(installed, 'src/server/service.ts')).href) as typeof import('../src/server/service');
  const service = await createOpenDocService({ root: workspace, production: false, client: (_req, res) => { res.end(); } });
  const server = createServer((req, res) => { void service.handle(req, res); });
  await new Promise<void>(accept => server.listen(0, '127.0.0.1', accept));
  // The revision goes up whenever the document has to be drawn again.
  const welcome = async () => {
    const { status, revision } = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/documents/welcome`).then(response => response.json()) as { status: string; revision: number };
    return { status, revision };
  };
  try {
    await until(async () => (await welcome()).status === 'ready', 90_000);
    const before = await welcome();
    for (let round = 0; round < 15; round++) { // for as long as a watcher may need to begin
      for (const file of ['src/document/index.tsx', 'src/server/worker.ts', 'package.json']) await utimes(resolve(installed, file), new Date(), new Date());
      await new Promise(accept => setTimeout(accept, 200));
    }
    assert.deepEqual(await welcome(), before);
    const file = resolve(workspace, 'documents/welcome/index.tsx');
    await writeFile(file, `${await readFile(file, 'utf8')}\n`);
    await until(async () => (await welcome()).revision > before.revision, 30_000);
  } finally {
    await service.close();
    server.close();
    server.closeAllConnections();
  }
});

test('a managed workspace repairs its runtime link, so no node_modules, a dangling link and a foreign link all work, even --version', { timeout: 300_000 }, async t => {
  const workspace = await created(t);
  const { directory } = await managedRuntime();
  const link = resolve(workspace, 'node_modules');
  const works = async () => {
    for (const args of [['--version'], ['projects', 'list'], ['documents', 'trash']]) {
      const result = await opendoc(workspace, ...args);
      assert.equal(result.code, 0, `${args.join(' ')}: ${result.stderr}`);
    }
    assert.equal(await realpath(link), await realpath(resolve(directory, 'node_modules')), 'The link points at the app\'s runtime again.');
  };
  await rm(link);
  await works(); // A: no node_modules
  await rm(link); await symlink(resolve(workspace, 'missing-target'), link, 'dir');
  await works(); // B: dangling link
  const foreign = resolve(await scratch(t), 'node_modules');
  await mkdir(resolve(foreign, 'opendoc'), { recursive: true });
  await writeFile(resolve(foreign, 'opendoc/package.json'), '{"name":"x","version":"0.0.1"}');
  await rm(link); await symlink(foreign, link, 'dir');
  await works(); // D: a link to another folder
  // A real folder is left alone: its owner is npm, not the app.
  await rm(link);
  await mkdir(resolve(link, 'opendoc'), { recursive: true });
  await writeFile(resolve(link, 'opendoc/package.json'), '{"name":"@ryanyahya/opendoc","version":"9.9.9"}');
  assert.equal((await lstat(link)).isSymbolicLink(), false);
  const result = await opendoc(workspace, 'projects', 'list');
  assert.equal((await lstat(link)).isSymbolicLink(), false, 'The real folder stays.');
  assert.notEqual(result.code, 0);
});

test('the version table in a managed workspace: older patch opens, newer patch and minor are read-only, older minor is the app\'s to upgrade', { timeout: 300_000 }, async t => {
  const workspace = await created(t);
  const setPin = async (version: string) => {
    const manifest = JSON.parse(await readFile(resolve(workspace, 'package.json'), 'utf8'));
    manifest.dependencies.opendoc = pinFor(version);
    await writeFile(resolve(workspace, 'package.json'), JSON.stringify(manifest));
  };
  const json = (text: string) => JSON.parse(text.trim().split('\n').at(-1)!);
  // Same minor, older patch (when there is one): opens and writes.
  if (patch > 0) { await setPin(`${major}.${minor}.${patch - 1}`); assert.equal((await opendoc(workspace, 'documents', 'rename', 'welcome', 'Renamed')).code, 0); }
  // Same minor, newer patch.
  const tree = async (): Promise<string[]> => (await readdir(resolve(workspace, 'documents'), { recursive: true })).sort();
  const before = await tree();
  await setPin(`${major}.${minor}.${patch + 1}`);
  let result = await opendoc(workspace, 'documents', 'rename', 'welcome', 'Again', '--json');
  assert.equal(result.code, 1);
  assert.deepEqual(json(result.stdout), { ok: false, error: `This workspace is on OpenDoc ${major}.${minor}.${patch + 1}, newer than the ${pkg.version} in this app. Update the app to edit it.`, code: 'workspace-read-only' });
  assert.equal((await opendoc(workspace, 'documents', 'trash')).code, 0, 'reading still works');
  assert.equal((await opendoc(workspace, 'review', 'welcome', '--json')).code, 0, 'review still works');
  assert.deepEqual(await tree(), before, 'and nothing under documents/ changes');
  // Newer minor.
  await setPin(`${major}.${minor + 1}.0`);
  result = await opendoc(workspace, 'comments', 'add', 'welcome', 'x', 'No', '--json');
  assert.equal(json(result.stdout).code, 'workspace-read-only');
  assert.match(json(result.stdout).error, new RegExp(`upgraded by OpenDoc ${major}\\.${minor + 1}\\. Update the app to edit it\\.`));
  // Older minor: only the app upgrades. Every command says so; --version still answers.
  await setPin(minor > 0 ? `${major}.${minor - 1}.0` : '0.0.1');
  if (minor > 0) {
    result = await opendoc(workspace, 'projects', 'list', '--json');
    assert.equal(result.code, 1);
    assert.match(json(result.stdout).error, /Open this workspace in OpenDoc Desktop to upgrade it\./);
    assert.doesNotMatch(json(result.stdout).error, /npm install/);
    assert.equal((await opendoc(workspace, '--version')).code, 0);
  }
});

test('update in a managed workspace says to update the app, before it asks any registry', { timeout: 120_000 }, async t => {
  const workspace = await created(t);
  // Installing is refused, with an error exit, whatever the options. (There is no npm on this PATH, so a registry call would fail differently.)
  for (const args of [['update'], ['update', '--version', '9.9.9']]) {
    const result = await opendoc(workspace, ...args, '--json');
    assert.equal(result.code, 1, args.join(' '));
    const body = JSON.parse(result.stdout.trim().split('\n').at(-1)!);
    assert.match(body.error, /managed by the OpenDoc desktop app\. Update the app instead\./);
    assert.deepEqual([body.ok, body.status], [false, 'error']);
    const plain = await opendoc(workspace, ...args);
    assert.equal(plain.code, 1, args.join(' '));
    assert.match(plain.stderr, /managed by the OpenDoc desktop app\. Update the app instead\./);
  }
});

test('update --check in a managed workspace answers without an error and without the registry', { timeout: 120_000 }, async t => {
  const workspace = await created(t);
  const message = "The OpenDoc desktop app manages this workspace's OpenDoc and updates it with the app: use Help > Check for Updates... (or your package manager for the AUR build).";
  for (const args of [['update', '--check'], ['update', '--check', '--version', '9.9.9']]) {
    const result = await opendoc(workspace, ...args, '--json');
    assert.equal(result.code, 0, args.join(' '));
    assert.deepEqual(JSON.parse(result.stdout), { status: 'managed', managed: true, currentVersion: pkg.version, check: true, explicit: args.includes('--version'), message });
    const plain = await opendoc(workspace, ...args);
    assert.equal(plain.code, 0, args.join(' '));
    assert.equal(plain.stdout, `OpenDoc ${pkg.version}. ${message}\n`);
    assert.equal(plain.stderr, '');
  }
  // Nothing was installed or written by asking.
  const result = await opendoc(workspace, 'update', '--help');
  assert.match(result.stdout, /In a workspace the desktop app manages, --check says that the app updates it and installing is refused/);
});

test('the flag counts only where the app\'s runtime is found: an npm checkout treats a managed marker as an npm workspace', { timeout: 120_000 }, async t => {
  const folder = await scratch(t);
  const root = resolve(folder, 'ws');
  await mkdir(resolve(root, '.opendoc'), { recursive: true });
  await writeFile(resolve(root, '.opendoc/workspace.json'), JSON.stringify({ formatVersion: 1, edition: 'normal', managed: true }));
  await writeFile(resolve(root, 'package.json'), JSON.stringify({ name: 'ws', private: true, dependencies: { opendoc: pinFor(pkg.version) } }));
  // This checkout is not the app's runtime, so with no node_modules the old npm message stays, and nothing is linked.
  const result = await run(process.execPath, ['--import', 'tsx', '-e', `const { installedApplication } = await import(${JSON.stringify(resolve(projectRoot, 'src/cli/workspace.ts'))}); await installedApplication(${JSON.stringify(root)}).catch(error => console.log(error.message));`], { cwd: projectRoot });
  assert.match(result.stdout, /Run npm install in/);
  await assert.rejects(lstat(resolve(root, 'node_modules')), { code: 'ENOENT' });
  const update = await run(process.execPath, ['--import', 'tsx', '-e', `const { updateWorkspace } = await import(${JSON.stringify(resolve(projectRoot, 'src/cli/update.ts'))}); await updateWorkspace(${JSON.stringify(root)}, { check: true }, { npm: async () => { throw new Error('registry reached'); } }).catch(error => console.log(error.message));`], { cwd: projectRoot });
  assert.match(update.stdout, /registry reached/, 'update goes on to npm instead of refusing');
});

test('a marker whose managed value is not true or false is refused', async t => {
  const folder = await scratch(t);
  await mkdir(resolve(folder, '.opendoc'), { recursive: true });
  await writeFile(resolve(folder, '.opendoc/workspace.json'), JSON.stringify({ formatVersion: 1, managed: 'yes' }));
  const { readWorkspaceMarker } = await import('../src/cli/workspace');
  await assert.rejects(readWorkspaceMarker(folder), /managed must be true or false/);
  await writeFile(resolve(folder, '.opendoc/workspace.json'), JSON.stringify({ formatVersion: 1, managed: true, extra: 1 }));
  assert.equal((await readWorkspaceMarker(folder)).managed, true);
  void join;
});

test('--version still answers in an unmanaged workspace whose install is missing, while other commands explain', { timeout: 120_000 }, async t => {
  const folder = await scratch(t);
  await mkdir(resolve(folder, '.opendoc'), { recursive: true });
  await writeFile(resolve(folder, '.opendoc/workspace.json'), JSON.stringify({ formatVersion: 1, edition: 'normal' }));
  await writeFile(resolve(folder, 'package.json'), JSON.stringify({ name: 'ws', private: true, dependencies: { opendoc: pinFor(pkg.version) } }));
  const version = await opendoc(folder, '--version');
  assert.equal(version.code, 0, version.stderr);
  assert.match(version.stdout, new RegExp(pkg.version.replaceAll('.', '\\.')));
  const other = await opendoc(folder, 'projects', 'list');
  assert.notEqual(other.code, 0);
  assert.match(other.stderr, /npm install/);
});

test('opendoc start never serves a writable UI on a workspace whose pin is newer than the app (app closed)', { timeout: 180_000 }, async t => {
  const workspace = await created(t);
  const manifest = JSON.parse(await readFile(resolve(workspace, 'package.json'), 'utf8'));
  manifest.dependencies.opendoc = pinFor(`${major}.${minor}.${patch + 1}`);
  await writeFile(resolve(workspace, 'package.json'), JSON.stringify(manifest));
  const { cli } = await managedRuntime();
  const child = spawn(process.execPath, [cli, 'start', '--no-open', '--json'], { cwd: workspace, env: { ...process.env, PATH: '/nonexistent', OPENDOC_PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', value => { logs += value; }); child.stderr.on('data', value => { logs += value; });
  const exited = new Promise(accept => child.once('exit', accept));
  try {
    const deadline = Date.now() + 120_000;
    let origin: string | undefined;
    while (!origin && Date.now() < deadline) {
      origin = logs.split('\n').map(line => { try { return JSON.parse(line).origin as string | undefined; } catch { return undefined; } }).find(Boolean);
      if (!origin) { if (child.exitCode !== null) throw new Error(logs); await new Promise(accept => setTimeout(accept, 200)); }
    }
    assert.ok(origin, logs);
    const session = await fetch(`${origin}/api/session`).then(response => response.json()) as { token: string; readOnly?: { reason: string; message: string } };
    assert.equal(session.readOnly?.reason, 'newer-patch');
    assert.match(session.readOnly!.message, /Update the app to edit it\./);
    const write = await fetch(`${origin}/api/projects`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-OpenDoc-Token': session.token, Origin: origin }, body: '{"name":"Nope"}' });
    assert.equal(write.status, 403);
    assert.equal(((await write.json()) as { code: string }).code, 'workspace-read-only');
  } finally {
    // Before the folder is deleted, and so not in t.after: the service still writes into it, the deletion then fails, and a
    // step registered later is skipped. The service would live on and hold up the whole run.
    const stuck = setTimeout(() => child.kill('SIGKILL'), 15_000);
    child.kill('SIGINT');
    await exited;
    clearTimeout(stuck);
  }
});

/**
 * An ordinary process that the CLI's name check accepts as the app. On Linux the check reads /proc/<pid>/comm, so the
 * stand-in is Node renaming itself (process.title sets comm), and the test waits until the name shows there. A renamed
 * copy of `sleep` does not do on Linux: on Ubuntu 26.04 sleep is the Rust coreutils, and a copy under another name exits
 * at once. On macOS the check asks ps, and the stand-in is a copy of `sleep` named opendoc-desktop.
 */
async function standInForApp(t: TestContext) {
  const linux = process.platform === 'linux';
  let child: ReturnType<typeof spawn>;
  if (linux) child = spawn(process.execPath, ['-e', "process.title = 'opendoc-desktop'; setInterval(() => {}, 60_000);"], { stdio: 'ignore' });
  else {
    const program = resolve(await scratch(t), 'opendoc-desktop');
    await cp((await run('which', ['sleep'])).stdout.trim(), program);
    child = spawn(program, ['600'], { stdio: 'ignore' });
  }
  t.after(() => { child.kill('SIGKILL'); });
  const deadline = Date.now() + 15_000;
  const named = async () => !linux || (await readFile(`/proc/${child.pid}/comm`, 'utf8').catch(() => '')).trim() === 'opendoc-desktop';
  do {
    await new Promise(accept => setTimeout(accept, 100));
    assert.equal(child.exitCode, null, 'the stand-in for the app is still running');
  } while (!await named() && Date.now() < deadline);
  assert.ok(await named(), 'the stand-in for the app is named opendoc-desktop');
  return child.pid!;
}

for (const reason of ['declined-upgrade', 'restored-backup'] as const) {
  test(`an older-minor pin the app holds read-only (${reason}) reads and checks, and writes get the app's own message; without the app it is the upgrade message`, { timeout: 300_000, skip: minor === 0 }, async t => {
    const workspace = await created(t);
    const manifest = JSON.parse(await readFile(resolve(workspace, 'package.json'), 'utf8'));
    manifest.dependencies.opendoc = pinFor(`${major}.${minor - 1}.0`);
    await writeFile(resolve(workspace, 'package.json'), JSON.stringify(manifest));
    const message = `Your choice is kept (${reason}): this workspace stays read-only until you upgrade it in the app.`;
    const record = resolve(workspace, '.opendoc/desktop.json');
    await writeFile(record, JSON.stringify({ pid: await standInForApp(t), startedAt: '2026-01-01T00:00:00.000Z', version: pkg.version, build: 1, readOnly: { reason, message } }));
    const json = (text: string) => JSON.parse(text.trim().split('\n').at(-1)!);
    for (const args of [['projects', 'list'], ['documents', 'trash'], ['check']]) {
      const result = await opendoc(workspace, ...args);
      assert.equal(result.code, 0, `${args.join(' ')}: ${result.stdout}${result.stderr}`);
    }
    const write = await opendoc(workspace, 'documents', 'rename', 'welcome', 'Renamed', '--json');
    assert.equal(write.code, 1);
    assert.deepEqual(json(write.stdout), { ok: false, error: message, code: 'workspace-read-only' });
    // The app has gone: only the app can upgrade, and the message says so.
    await rm(record);
    const gone = await opendoc(workspace, 'projects', 'list', '--json');
    assert.equal(gone.code, 1);
    assert.match(json(gone.stdout).error, /Open this workspace in OpenDoc Desktop to upgrade it\./);
    // A record whose app has stopped does not count either.
    await writeFile(record, JSON.stringify({ pid: 2 ** 22 - 3, startedAt: '2026-01-01T00:00:00.000Z', version: pkg.version, build: 1, readOnly: { reason, message } }));
    assert.match(json((await opendoc(workspace, 'projects', 'list', '--json')).stdout).error, /to upgrade it\./);
  });
}

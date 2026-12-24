// The first workspace: the folder offered for it, and a creation that leaves nothing behind when it fails or is given up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lstat, mkdir, mkdtemp, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createFolderWorkspace, freeFolder, proposeFolder } from '../../../src/main/first-run.mjs';

const scratch = () => mkdtemp(join(tmpdir(), 'opendoc-first-'));
const workspaceAt = async path => { await mkdir(join(path, '.opendoc'), { recursive: true }); await writeFile(join(path, '.opendoc', 'workspace.json'), '{}'); };
const exists = path => lstat(path).then(() => true, () => false);
/** `opendoc init`, as far as the folders go: the target gets a file and a link. */
const init = async (folder, { code = 0 } = {}) => {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'package.json'), '{}');
  await mkdir(join(folder, '.claude'));
  await symlink('../.agents/skills', join(folder, '.claude', 'skills'));
  return { code, stdout: '', stderr: code ? `Could not write ${folder}` : '' };
};

test('the offered folder is "My OpenDoc", then the next free name; an empty one is free; a workspace there is named', async () => {
  const parent = await scratch();
  const path = name => join(parent, name);
  assert.deepEqual(await freeFolder(parent), { path: path('My OpenDoc') });
  await mkdir(path('My OpenDoc'));
  assert.deepEqual(await freeFolder(parent), { path: path('My OpenDoc') });
  await workspaceAt(path('My OpenDoc'));
  assert.deepEqual(await freeFolder(parent), { path: path('My OpenDoc 2'), existing: path('My OpenDoc') });
  await writeFile(path('My OpenDoc 2'), 'a file');
  await symlink(await scratch(), path('My OpenDoc 3'));
  assert.equal((await freeFolder(parent)).path, path('My OpenDoc 4'));
});

test('a folder the user picks is used when it is empty, gets a new folder inside when it is not, and is opened when it is a workspace', async () => {
  const parent = await scratch();
  assert.deepEqual(await proposeFolder(parent), { path: parent });
  await writeFile(join(parent, 'letter.txt'), 'x');
  assert.deepEqual(await proposeFolder(parent), { path: join(parent, 'My OpenDoc') });
  await workspaceAt(parent);
  assert.deepEqual(await proposeFolder(parent), { existing: parent });
});

test('a creation ends with the workspace in place and nothing else beside it, folders above it included', async () => {
  const parent = await scratch();
  const target = join(parent, 'Documents', 'My OpenDoc');
  let built;
  const result = await createFolderWorkspace({ target, run: folder => { built = folder; return init(folder); } });
  assert.equal(result.code, 0);
  assert.notEqual(built, target);
  assert.ok(built.startsWith(`${target}/`), 'it is built inside the folder it is for, on the same disk');
  assert.deepEqual((await readdir(target)).sort(), ['.claude', 'package.json']);
  assert.deepEqual(await readdir(dirname(target)), ['My OpenDoc']);
});

test('giving up or failing leaves the computer as it was: no folder, and an empty folder of the user\'s stays empty', async () => {
  for (const way of ['cancel', 'fail', 'throw']) {
    for (const there of [false, true]) {
      const parent = await scratch();
      const target = join(parent, 'Documents', 'My OpenDoc');
      if (there) await mkdir(target, { recursive: true });
      const abort = new AbortController();
      const run = async folder => {
        const result = await init(folder, { code: way === 'fail' ? 1 : 0 });
        await writeFile(join(dirname(folder), 'staged'), 'x'); // init builds beside its destination
        if (way === 'cancel') abort.abort();
        if (way === 'throw') throw new Error('broke');
        return result;
      };
      const outcome = await createFolderWorkspace({ target, run, signal: abort.signal }).catch(error => ({ threw: error.message }));
      if (way === 'cancel') assert.deepEqual(outcome, { canceled: true });
      if (way === 'fail') assert.equal(outcome.stderr, `Could not write ${target}`, 'the private folder is not named to the user');
      if (way === 'throw') assert.deepEqual(outcome, { threw: 'broke' });
      assert.equal(await exists(join(parent, 'Documents')), there, `${way}, ${there}`);
      if (there) assert.deepEqual(await readdir(target), []);
    }
  }
});

test('a folder that is not empty is left to init, which says why; what an interrupted creation left does not count', async () => {
  const parent = await scratch();
  await writeFile(join(parent, 'mine.txt'), 'x');
  const given = [];
  await createFolderWorkspace({ target: parent, run: async folder => { given.push(folder); return { code: 1, stdout: '', stderr: 'Refusing' }; } });
  assert.deepEqual(given, [parent]);
  assert.equal(await readFile(join(parent, 'mine.txt'), 'utf8'), 'x');
  const left = join(await scratch(), 'My OpenDoc');
  await mkdir(join(left, '.opendoc-new-abc123'), { recursive: true });
  assert.equal((await freeFolder(dirname(left))).path, left);
  await createFolderWorkspace({ target: left, run: init });
  assert.deepEqual((await readdir(left)).sort(), ['.claude', 'package.json']);
});

test('a workspace that came from another device, without its marker yet, is offered to be opened, not built beside or inside', async () => {
  const parent = await scratch();
  const synced = join(parent, 'My OpenDoc');
  await mkdir(synced);
  await writeFile(join(synced, 'package.json'), JSON.stringify({ dependencies: { opendoc: 'npm:@ryanyahya/opendoc@0.4.0' } }));
  assert.deepEqual(await freeFolder(parent), { path: join(parent, 'My OpenDoc 2'), existing: synced });
  assert.deepEqual(await proposeFolder(synced), { existing: synced });
});

test('the workspace OpenDoc’s own setup made under Documents is found when the system names that folder otherwise', async () => {
  const home = await scratch();
  const made = join(home, 'Documents', 'My OpenDoc');
  await workspaceAt(made);
  assert.deepEqual(await freeFolder(join(home, 'Dokumente'), { alsoIn: join(home, 'Documents') }), { path: join(home, 'Dokumente', 'My OpenDoc'), existing: made });
});

test('what appears in the folder while the workspace is being made is not overwritten', async () => {
  const target = join(await scratch(), 'My OpenDoc');
  const result = await createFolderWorkspace({ target, run: async folder => {
    const done = await init(folder);
    await writeFile(join(target, 'package.json'), 'mine'); // the folder can be seen while init runs: a sync, or the user
    return done;
  } });
  assert.notEqual(result.code, 0);
  assert.match(result.problem, /was put into .* while the workspace was being made/);
  assert.equal(await readFile(join(target, 'package.json'), 'utf8'), 'mine');
  assert.deepEqual(await readdir(target), ['package.json']);
});

test('what the `init` of a killed app goes on writing is gone once the next creation is done', async () => {
  const target = join(await scratch(), 'My OpenDoc');
  await createFolderWorkspace({ target, run: async folder => {
    await mkdir(join(target, '.opendoc-new-orphan', 'My OpenDoc'), { recursive: true }); // it outlived the app, and the first sweep
    return init(folder);
  } });
  assert.deepEqual((await readdir(target)).sort(), ['.claude', 'package.json']);
});

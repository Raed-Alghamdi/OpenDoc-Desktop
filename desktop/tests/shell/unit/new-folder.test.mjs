import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFolderWorkspace } from '../../../src/main/first-run.mjs';
import { initFailure, newFolderProblem } from '../../../src/main/workspace/new-folder.mjs';

test('a folder that cannot take a workspace is said in words for a person, before anything is written', async t => {
  const base = await mkdtemp(join(tmpdir(), 'new-folder-'));
  const locked = join(base, 'locked');
  await mkdir(join(locked, 'empty'), { recursive: true });
  await mkdir(join(base, 'full'));
  await writeFile(join(base, 'full', '.hidden'), '');
  await chmod(join(locked, 'empty'), 0o555);
  await chmod(locked, 0o555);
  t.after(async () => { await chmod(locked, 0o755); await chmod(join(locked, 'empty'), 0o755); await rm(base, { recursive: true }); });

  assert.equal(await newFolderProblem(join(base, 'not', 'there', 'yet')), null);
  assert.equal(await newFolderProblem(join(base, 'full')), 'That folder already has files. Choose a new or empty folder.');
  assert.match(await newFolderProblem(join(locked, 'empty')), /^OpenDoc cannot write to that folder/);
  assert.match(await newFolderProblem(join(locked, 'new')), /cannot write to the folder that holds that one/);
  assert.match(await newFolderProblem(join(base, 'full', '.hidden')), /^That is a file/);
});

test('an empty folder takes a workspace whatever the folder above allows, and so does one with the leftover of an interrupted creation', async t => {
  const above = await mkdtemp(join(tmpdir(), 'new-folder-'));
  const drive = join(above, 'drive'); // as the top of a disk: the user's own, in a folder that is not
  await mkdir(join(drive, '.opendoc-new-abc123'), { recursive: true });
  await chmod(above, 0o555);
  t.after(async () => { await chmod(above, 0o755); await rm(above, { recursive: true }); });

  assert.equal(await newFolderProblem(drive), null);
  const result = await createFolderWorkspace({ target: drive, run: async folder => { await mkdir(folder); await writeFile(join(folder, 'package.json'), '{}'); return { code: 0, stdout: '', stderr: '' }; } });
  assert.equal(result.code, 0);
  assert.deepEqual(await readdir(drive), ['package.json']);
});

test('a failed init loses its terminal advice and the copy it had prepared, and no other folder', async t => {
  const base = await mkdtemp(join(tmpdir(), 'init-failure-'));
  t.after(() => rm(base, { recursive: true }));
  const stage = join(base, '.opendoc-init-abc123');
  const other = join(base, 'kept');
  await mkdir(stage);
  await mkdir(other);
  const output = folder => `Installing OpenDoc 1.0.0…\nENOSPC: no space left on device, copyfile\nThe destination was not overwritten. Prepared files remain at ${folder}.\nTo recover, inspect that folder, run opendoc check.`;
  const said = await initFailure(join(base, 'work'), output(stage));
  assert.match(said, /^There is not enough free space/);
  await initFailure(join(base, 'work'), output(other));
  assert.deepEqual(await readdir(base), ['kept']);
  assert.equal(await initFailure(join(base, 'work'), 'Something odd'), 'Creating the workspace failed: Something odd. Try again in another new or empty folder.');
});

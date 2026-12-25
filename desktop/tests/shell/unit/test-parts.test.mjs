// How a run of the window tests is split into parts that run at the same time (tests/shell/run.mjs --parts).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readParts, specFiles, splitSpecs } from '../support/parts.mjs';

const shell = join(dirname(fileURLToPath(import.meta.url)), '..');

test('the list of spec files is the one git has, subfolders included', () => {
  const tracked = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', '*.spec.mjs'], { cwd: shell, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  assert.ok(tracked.some(name => name.includes('/')) && tracked.length > 5);
  assert.deepEqual(specFiles(shell).map(file => file.name), tracked.sort());
});

test('every spec file is in exactly one part, whatever the number of parts', () => {
  const files = specFiles(shell);
  for (const count of [1, 2, 4, 8]) {
    const groups = splitSpecs(files, count);
    assert.equal(groups.length, count);
    assert.ok(groups.every(names => names.length > 0));
    assert.deepEqual(groups.flat().sort(), files.map(file => file.name).sort());
  }
});

test('the longest files are spread out, and there are never more parts than files', () => {
  const files = [{ name: 'a', size: 10 }, { name: 'b', size: 9 }, { name: 'c', size: 2 }, { name: 'd', size: 1 }];
  assert.deepEqual(splitSpecs(files, 2), [['a', 'd'], ['b', 'c']]);
  assert.equal(splitSpecs(files, 8).length, 4);
  assert.deepEqual(splitSpecs([], 4), []);
});

test('the arguments: a number of parts, spec files that narrow the run, and Playwright options', () => {
  assert.deepEqual(readParts(['--grep', 'menu']), { parts: 0, files: [], rest: ['--grep', 'menu'] });
  assert.deepEqual(readParts(['--parts', '4']), { parts: 4, files: [], rest: [] });
  assert.deepEqual(readParts(['menu.spec.mjs', '--parts', '2', 'startup.spec.mjs', '--grep', 'menu']), { parts: 2, files: ['menu.spec.mjs', 'startup.spec.mjs'], rest: ['--grep', 'menu'] });
  for (const value of ['0', '9', '-1', 'x', '1.5', undefined]) assert.throws(() => readParts(['--parts', ...(value === undefined ? [] : [value])]), /whole number from 1 to 8/);
});

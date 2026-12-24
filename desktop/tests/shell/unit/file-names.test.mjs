// A Mac's file system takes `FirstDocument` and `firstDocument` for one name. Such a pair builds and passes everything on Linux,
// and on a Mac an import finds the wrong one of the two.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));

/** The groups of names that are different here and the same on a Mac. */
function alike(paths, name = path => path) {
  const groups = Map.groupBy(new Set(paths.map(name)), path => path.toLowerCase());
  return [...groups.values()].filter(group => group.length > 1);
}

test('no two files, and no two modules, have names that differ only in capital letters', () => {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
  assert.ok(files.length > 100);
  assert.deepEqual(alike(files), []);
  // An import names a module without its ending: `./FirstDocument` finds `firstDocument.ts` before `FirstDocument.tsx`.
  assert.deepEqual(alike(files.filter(file => /\.[cm]?[jt]sx?$/.test(file)), file => file.replace(/\.[^./]+$/, '')), []);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { whenWorkspaceFile, workspaceFile } from '../../../src/main/workspace/presence.mjs';

const failing = code => Object.assign(new Error(code), { code });
const soon = () => new Promise(done => setTimeout(done, 60));

/** A file whose looks answer in turn: true is there, a code is that failure; the last one repeats. */
function looks(...answers) {
  let count = 0;
  return { check: async () => { const next = answers[Math.min(count++, answers.length - 1)]; if (next !== true) throw failing(next); }, get count() { return count; } };
}
async function told(state, check) {
  let calls = 0;
  const stop = whenWorkspaceFile('x', state, () => calls++, { interval: 2, check });
  await soon();
  stop();
  return calls;
}

test('a folder that goes is told of once, and not for one missed look', async () => {
  assert.equal(await told('gone', looks(true, 'ENOENT').check), 1);
  assert.equal(await told('gone', looks(true, 'ENOENT', true).check), 0);
  assert.equal(await told('gone', looks('ENOTCONN').check), 1);
});

test('a failure that says nothing about where the folder is does not count', async () => {
  assert.equal(await told('gone', looks('EACCES').check), 0);
  assert.equal(await told('there', looks('EACCES').check), 0);
});

test('a folder that comes back is told of, and nothing is after stop', async () => {
  assert.equal(await told('there', looks('ENOENT', 'ENOENT', true).check), 1);
  const never = looks('ENOENT');
  const stop = whenWorkspaceFile('x', 'gone', () => assert.fail('stopped'), { interval: 20, check: never.check });
  stop();
  await soon();
  assert.equal(never.count, 0);
});

test('a folder without a marker is watched by its package.json', async () => {
  assert.match(await workspaceFile('/no/such/folder'), /package\.json$/);
});

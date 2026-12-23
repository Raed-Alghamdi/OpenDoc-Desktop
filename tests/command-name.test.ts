import assert from 'node:assert/strict';
import { test } from 'node:test';
import { opendocCommand } from '../src/shared/command';

test('messages name the command the reader has: opendoc under the desktop app, npx opendoc otherwise', () => {
  assert.equal(opendocCommand({ electron: '45.8.2' }), 'opendoc');
  assert.equal(opendocCommand({}), 'npx opendoc');
  assert.equal(opendocCommand(undefined), process.versions.electron ? 'opendoc' : 'npx opendoc');
});

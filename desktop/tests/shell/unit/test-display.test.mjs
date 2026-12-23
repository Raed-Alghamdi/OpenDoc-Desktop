// The virtual display a test run uses (support/environment.mjs): a free one, or the number OPENDOC_TEST_DISPLAY names.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayArguments } from '../support/environment.mjs';

test('without a number, xvfb-run looks for a free display', () => {
  assert.deepEqual(displayArguments({}), ['-a']);
  assert.deepEqual(displayArguments({ OPENDOC_TEST_DISPLAY: '' }), ['-a']);
});

test('OPENDOC_TEST_DISPLAY names the display', () => {
  assert.deepEqual(displayArguments({ OPENDOC_TEST_DISPLAY: '120' }), ['-n', '120']);
});

test('anything that is not a display number is refused', () => {
  for (const value of ['0', '-1', ':99', '12a', '1.5', ' 120', '-a']) assert.throws(() => displayArguments({ OPENDOC_TEST_DISPLAY: value }), /display number/, value);
});

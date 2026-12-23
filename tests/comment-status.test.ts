import assert from 'node:assert/strict';
import test from 'node:test';
import { nextOpen } from '../src/app/commentStatus';

test('after Resolve, focus goes to the open comment below, else the one above, else none', () => {
  assert.equal(nextOpen(['a', 'b', 'c'], 'a'), 'b');
  assert.equal(nextOpen(['a', 'b', 'c'], 'c'), 'b');
  assert.equal(nextOpen(['a'], 'a'), undefined);
  assert.equal(nextOpen([], 'a'), undefined);
});

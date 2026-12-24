import assert from 'node:assert/strict';
import test from 'node:test';
import { fitSlide, presentKey, sameSlide, stepSlide } from '../src/app/presentSlides';
import type { RenderArtifact } from '../src/shared/types';

test('the keys of presentation programs and clickers step, and Right goes on', () => {
  for (const key of ['ArrowRight', 'ArrowDown', ' ', 'Enter', 'PageDown']) assert.equal(presentKey(key), 'next', key);
  for (const key of ['ArrowLeft', 'ArrowUp', 'Backspace', 'PageUp']) assert.equal(presentKey(key), 'previous', key);
  assert.equal(presentKey('Home'), 'first');
  assert.equal(presentKey('End'), 'last');
  assert.equal(presentKey('a'), undefined);
});

test('after the last slide comes a black screen, and one more step leaves', () => {
  assert.deepEqual(stepSlide({ page: 1, ended: false }, 'previous', 3), { page: 1, ended: false });
  assert.deepEqual(stepSlide({ page: 3, ended: false }, 'next', 3), { page: 3, ended: true });
  assert.equal(stepSlide({ page: 3, ended: true }, 'next', 3), null);
  assert.deepEqual(stepSlide({ page: 3, ended: true }, 'previous', 3), { page: 3, ended: false });
  assert.deepEqual(stepSlide({ page: 3, ended: true }, 'first', 3), { page: 1, ended: false });
  assert.deepEqual(stepSlide({ page: 1, ended: false }, 'last', 3), { page: 3, ended: false });
});

test('a changed presentation stays on the same slide, or the same position where it is gone', () => {
  const deck = (...ids: string[]) => ({ slides: ids.map(id => ({ id })), pages: ids.map(() => ({})) }) as unknown as RenderArtifact;
  assert.equal(sameSlide(deck('a', 'b', 'c'), deck('a', 'new', 'b', 'c'), 2), 3);
  assert.equal(sameSlide(deck('a', 'b', 'c'), deck('a', 'x', 'c'), 2), 2);
  assert.equal(sameSlide(deck('a', 'b', 'c'), deck('a'), 3), 1);
});

test('a slide fills the screen in whole device pixels, centered, whatever the shapes', () => {
  assert.deepEqual(fitSlide({ width: 960, height: 540 }, { width: 1920, height: 1080 }, 1), { width: 1920, height: 1080, left: 0, top: 0 });
  assert.deepEqual(fitSlide({ width: 960, height: 540 }, { width: 1000, height: 1000 }, 1), { width: 1000, height: 563, left: 0, top: 219 });
  const narrow = fitSlide({ width: 720, height: 540 }, { width: 1367, height: 768 }, 1.5);
  assert.equal(narrow.height, 768);
  for (const value of Object.values(narrow)) assert.ok(Math.abs(value * 1.5 - Math.round(value * 1.5)) < 1e-9, String(value));
});

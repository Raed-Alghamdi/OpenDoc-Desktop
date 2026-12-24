import test from 'node:test';
import assert from 'node:assert/strict';
import { zoomItems, zoomStep } from '../src/app/readerZoom';

test('the zoom list reaches past fit width, and a turn of the wheel steps through it', () => {
  assert.deepEqual(zoomItems.map(item => item.label), ['Fit width', '75%', '100%', '125%', '150%', '200%', '300%']);
  assert.equal(zoomStep('1', 1, 1), '1.25');
  assert.equal(zoomStep('1.5', 1.5, 1), '2');
  assert.equal(zoomStep('3', 3, 1), '3');
  assert.equal(zoomStep('0.75', 0.75, -1), '0.75');
  assert.equal(zoomStep('fit', 1.55, 1), '2', 'from the size on screen');
  assert.equal(zoomStep('fit', 1.55, -1), '1.5');
  assert.equal(zoomStep('fit', 0.4, -1), 'fit', 'nothing smaller to go to');
});

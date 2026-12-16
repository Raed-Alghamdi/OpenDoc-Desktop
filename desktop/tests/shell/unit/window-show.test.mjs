import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { showGraceMs, showWhenReady } from '../../../src/main/window-show.mjs';

// A stand-in for a hidden BrowserWindow: the events and the four calls showWhenReady uses.
function hiddenWindow() {
  const window = new EventEmitter();
  window.webContents = new EventEmitter();
  window.shown = 0;
  window.visible = false;
  window.destroyed = false;
  window.isVisible = () => window.visible;
  window.isDestroyed = () => window.destroyed;
  window.show = () => { window.shown += 1; window.visible = true; };
  window.close = () => { window.destroyed = true; window.emit('closed'); };
  return window;
}

const listeners = window => window.listenerCount('ready-to-show') + window.listenerCount('closed')
  + window.webContents.listenerCount('did-finish-load') + window.webContents.listenerCount('did-stop-loading');

// True once `promise` has resolved (after the microtasks that are already due).
async function settled(promise) {
  let done = false;
  void promise.then(() => { done = true; });
  await Promise.resolve();
  await Promise.resolve();
  return done;
}

test('ready-to-show shows the window, once, and nothing is left listening', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const window = hiddenWindow();
  const lines = [];
  showWhenReady(window, { log: line => lines.push(line) });
  assert.equal(window.shown, 0, 'nothing is shown before a signal');
  window.emit('ready-to-show');
  assert.equal(window.shown, 1);
  window.webContents.emit('did-stop-loading');
  t.mock.timers.tick(showGraceMs * 10);
  assert.equal(window.shown, 1, 'the end of the load does not show it a second time');
  assert.deepEqual(lines, [], 'the normal way is not reported');
  assert.equal(listeners(window), 0);
});

test('without ready-to-show, the window is shown a moment after its page stopped loading', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const window = hiddenWindow();
  const lines = [];
  showWhenReady(window, { log: line => lines.push(line) });
  window.webContents.emit('did-stop-loading');
  t.mock.timers.tick(showGraceMs - 1);
  assert.equal(window.shown, 0, 'ready-to-show still has its time');
  t.mock.timers.tick(1);
  assert.equal(window.shown, 1);
  assert.equal(lines.length, 1, 'the late way is reported once');
  assert.match(lines[0], /ready-to-show did not come/);
  window.emit('ready-to-show');
  assert.equal(window.shown, 1, 'a ready-to-show that comes after all changes nothing');
  assert.equal(listeners(window), 0);
});

test('ready-to-show inside the wait wins, and the wait is called off', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const window = hiddenWindow();
  const lines = [];
  showWhenReady(window, { graceMs: 500, log: line => lines.push(line) });
  window.webContents.emit('did-stop-loading');
  t.mock.timers.tick(200);
  window.emit('ready-to-show');
  assert.equal(window.shown, 1);
  t.mock.timers.tick(5000);
  assert.equal(window.shown, 1);
  assert.deepEqual(lines, []);
});

test('a second end of loading does not start the wait again', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const window = hiddenWindow();
  showWhenReady(window, { graceMs: 300 });
  window.webContents.emit('did-stop-loading');
  t.mock.timers.tick(200);
  window.webContents.emit('did-stop-loading');
  t.mock.timers.tick(100);
  assert.equal(window.shown, 1, 'the wait runs from the first end of loading');
});

test('a window that is already visible is not shown again', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const window = hiddenWindow();
  const lines = [];
  showWhenReady(window, { log: line => lines.push(line) });
  window.webContents.emit('did-stop-loading');
  window.show(); // Something else showed it first, for example a second launch that focuses the app.
  t.mock.timers.tick(showGraceMs);
  assert.equal(window.shown, 1);
  assert.deepEqual(lines, []);
});

test('a window closed while it waits is left alone', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const window = hiddenWindow();
  // A destroyed window's web contents throw when touched.
  const contents = window.webContents;
  const remove = contents.removeListener.bind(contents);
  contents.removeListener = (...args) => { assert.equal(window.destroyed, false, 'the web contents of a closed window were touched'); return remove(...args); };
  showWhenReady(window);
  contents.emit('did-stop-loading');
  window.close();
  t.mock.timers.tick(showGraceMs * 10);
  assert.equal(window.shown, 0);
  assert.equal(window.listenerCount('ready-to-show') + window.listenerCount('closed'), 0);
});

test('cancel() calls the fallback off', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const window = hiddenWindow();
  const { shown, cancel } = showWhenReady(window);
  window.webContents.emit('did-stop-loading');
  cancel();
  t.mock.timers.tick(showGraceMs * 10);
  window.emit('ready-to-show');
  assert.equal(window.shown, 0);
  assert.equal(listeners(window), 0);
  assert.equal(await settled(shown), true, 'nobody is left waiting for a window that will not be shown');
});

test('`shown` resolves when the window is on screen, by either way, and not before', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const normal = hiddenWindow();
  const first = showWhenReady(normal).shown;
  assert.equal(await settled(first), false);
  normal.emit('ready-to-show');
  assert.equal(await settled(first), true);

  const late = hiddenWindow();
  const second = showWhenReady(late).shown;
  late.webContents.emit('did-finish-load');
  assert.equal(await settled(second), false, 'the page has loaded, the window is not shown yet');
  t.mock.timers.tick(showGraceMs);
  assert.equal(late.shown, 1);
  assert.equal(await settled(second), true);
});

test('`shown` resolves when the window is closed before it was ever shown', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const window = hiddenWindow();
  const { shown } = showWhenReady(window);
  window.close();
  assert.equal(await settled(shown), true);
  assert.equal(window.shown, 0);
});

test('a load that worked starts the wait at did-finish-load; did-stop-loading right after does not restart it', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const window = hiddenWindow();
  showWhenReady(window, { graceMs: 300 });
  window.webContents.emit('did-finish-load');
  t.mock.timers.tick(250);
  window.webContents.emit('did-stop-loading');
  t.mock.timers.tick(50);
  assert.equal(window.shown, 1);
  assert.equal(listeners(window), 0);
});
